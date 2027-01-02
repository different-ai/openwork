import { cloudChatCommands } from "./cloud-chat-commands"
import { cloudChatSessionIdSchema, type CloudChatFile, type CloudChatTurn } from "@openwork/types/den/remote-sessions"

import { DenApiError, type DenClient } from "@/app/lib/den"
import { createPromptMessageID } from "@/app/lib/opencode"
import type { V2ExternalEngineOperations, V2ExternalPromptFile } from "@/app/lib/opencode-v2-adapter"
import {
  assertCloudFileLimits,
  assertCloudFilePaths,
  cloudChatDeliveryAccepted,
  cloudChatSendFailure,
  cloudChatSendInput,
  cloudChatTitle,
  cloudFileInfo,
  cloudSendError,
  cloudTurnAgent,
  cloudTurnContext,
  cloudTurnModel,
  cloudTurnPrompt,
  denRequestFailure,
} from "./cloud-chat-send"

export type CloudEngineDen = Pick<DenClient, "createCloudChat" | "getCloudChatBinding" | "remoteSessionAction">

const DATA_URL = /^data:[^,]*;base64,([A-Za-z0-9+/]*={0,2})$/
const DEFAULT_CHAT_TITLE = "New chat"

function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
  return Math.floor((data.length / 4) * 3) - padding
}

export function cloudFilesFromParts(parts: readonly V2ExternalPromptFile[]): CloudChatFile[] {
  const sources = parts.filter((part) => !part.url.startsWith("file:")).map((part) => ({ part, data: part.url.match(DATA_URL)?.[1] }))
  assertCloudFileLimits(sources.map(({ data }) => data === undefined ? 0 : base64Bytes(data)))
  const files = sources.map(({ part, data }) => {
    if (data === undefined) throw new Error("Attach these files from your device before sending to Cloud.")
    return { ...cloudFileInfo(part.filename, part.mime, part.path), data }
  })
  assertCloudFilePaths(files)
  return files
}

export function createCloudEngineOperations(input: {
  client: CloudEngineDen
  orgId: string
  assertActive: () => void
  baseUrl: string
  cloudFetch: typeof fetch
}): V2ExternalEngineOperations {
  const { client, orgId, assertActive } = input

  async function bindingRevision(sessionId: string, signal?: AbortSignal): Promise<string | null> {
    try {
      return (await client.getCloudChatBinding(orgId, sessionId, signal)).revision
    } catch (error) {
      if (error instanceof DenApiError && error.code === "feature_disabled") return null
      throw new Error("Couldn’t verify the computer selection. Check it before sending again.")
    }
  }

  return {
    sideChats: true,
    durableInbox: true,
    archivedSessions: "separate",
    async remove(sessionId, signal) {
      assertActive()
      signal?.throwIfAborted()
      if (!cloudChatSessionIdSchema.safeParse(sessionId).success) throw new Error("Refresh and select the chat again.")
      const unconfirmed = "Could not confirm deletion. Refresh your chats and try again."
      const response = await input.cloudFetch(`${input.baseUrl}/api/session/${sessionId}`, { method: "DELETE", signal }).catch((error: unknown) => {
        signal?.throwIfAborted()
        if (error instanceof DenApiError) throw error
        throw new Error(unconfirmed)
      })
      await response.body?.cancel()
      if (response.status !== 204) throw new Error(unconfirmed)
    },

    commands: cloudChatCommands.map(({ name, description }) => ({ name, description, source: "command" as const })),
    librarySkillContext: names => [
      "The user selected the following skills by name. Use cloud_skill_list to find each exact match in their Library.",
      "For a unique match use cloud_skill_get with its capability ID. Follow the normal approval rules.",
      "If a skill is missing, ambiguous or unavailable, explain this and ask the user to choose a Library skill. Do not read local paths or substitute a different skill.",
      JSON.stringify(names),
    ].join("\n"),
    async create({ title, model, signal }) {
      assertActive()
      const sessionId = `ses_${crypto.randomUUID().replaceAll("-", "")}`
      const picked = cloudTurnModel(model)
      const chat = await client.createCloudChat(orgId, {
        sessionId, title: cloudChatTitle(title ?? "") || DEFAULT_CHAT_TITLE, ...(picked ? { modelId: picked.modelId } : {}),
      }, signal)
      assertActive()
      if (chat.sessionId !== sessionId) throw new Error("Couldn’t confirm the Cloud chat. Try again.")
      const created = Date.now()
      return { id: chat.sessionId, title: chat.title, time: { created, updated: created } }
    },

    async prompt({ sessionID: sessionId, messageID, text, context, files: parts, agent, model, variant, expectedBindingRevision, continueAfterMessageId, delivery, signal }) {
      assertActive()
      const files = cloudFilesFromParts(parts)
      const pickedAgent = cloudTurnAgent(agent)
      const pickedModel = cloudTurnModel(model, variant)
      const promptContext = cloudTurnContext(context)
      const turn: CloudChatTurn = {
        prompt: cloudTurnPrompt(text, files.length),
        ...(files.length ? { files } : {}),
        ...(pickedAgent ? { agent: pickedAgent } : {}),
        ...(pickedModel ? { model: pickedModel } : {}),
        ...(promptContext ? { promptContext } : {}),
      }
      const messageId = messageID ?? createPromptMessageID()
      const revision = expectedBindingRevision === undefined ? await bindingRevision(sessionId, signal) : expectedBindingRevision
      assertActive()
      signal?.throwIfAborted()
      let payload: unknown
      try {
        payload = await client.remoteSessionAction(orgId, "send",
          cloudChatSendInput({ sessionId, messageId, expectedBindingRevision: revision, continueAfterMessageId, turn, delivery }), signal)
      } catch (error) {
        throw cloudSendError(denRequestFailure(error), messageId, error instanceof DenApiError ? error.status : undefined)
      }
      const failure = cloudChatSendFailure(payload, { sessionId, messageId })
      if (failure) throw cloudSendError(failure, messageId)
      if (cloudChatDeliveryAccepted(payload, { sessionId, messageId })) return { status: 202 }
    },
  }
}
