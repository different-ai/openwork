import { rememberGatewayEffort } from "../surface/gateway-effort"
import type { PersistentTurn } from "@/app/types"
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions"
import { useQueryClient } from "@tanstack/react-query"

import { readDenSettings, type DenClient } from "@/app/lib/den"
import { parseRecord } from "@/lib/capability-call"
import { remoteActionError } from "@/lib/remote-session-thread"
import { cloudChatTitle as chatTitle } from "@/react-app/kernel/cloud-chat-send"
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { rememberRemoteHelperOrigin } from "../remote-threads/remote-helper-navigation"
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { cloudSessionDraftScope } from "../sync/draft-store"
import { bindFirstTurn } from "./cloud-draft-computer"
import { rememberCloudComputer, resolveNewChatComputer } from "./cloud-computer-preference"

type CloudRunInput = CloudChatTurn & { persistent?: PersistentTurn; computerId: string | null; noComputer?: boolean; registered?: boolean }
type CloudRunClient = Pick<DenClient, "createCloudChat" | "getCloudChatBinding" | "setCloudChatBinding" | "remoteSessionAction">
type CloudRunScope = { organizationId: string; scope: string; server?: string; draftKey?: string | null }
type RunIntent = {
  sessionId: string
  messageId: string
  created: boolean
  bindingAttempted: boolean
  automaticId?: string | null
  revision: string | null
  expiresAt: number
}

const RETRY_WINDOW_MS = 30 * 60 * 1000
const REGISTERED_RETRY_WINDOW_MS = 10 * 60 * 1000
const accountChanged = () => new Error("Your OpenWork account changed. Return to the original account to retry.")
const compactId = () => crypto.randomUUID().replaceAll("-", "")

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function cloudTurnDigest({ prompt, files, agent, model, promptContext }: CloudChatTurn) {
  if (!files && !agent && !model && !promptContext) return digest(prompt)
  const attachments: [name: string, mime: string, contentDigest: string][] = []
  for (const { name, mime, data } of files ?? []) {
    attachments.push([name, mime, await digest(data)])
  }
  const hash = await digest(JSON.stringify([prompt, attachments, agent, model?.providerId, model?.modelId, promptContext, ...(model?.variant ? [model.variant] : [])]))
  return `turn:${hash}`
}

export function createCloudRunStarter() {
  const retries = new Map<string, RunIntent>()
  const activeDrafts = new Set<string>()

  return async ({ client, organizationId, scope, server, draftKey, isCurrent, defaultComputer }: CloudRunScope & {
    client: CloudRunClient
    defaultComputer?: () => Promise<{ id: string } | undefined>
    isCurrent: () => boolean
  }, { prompt, computerId, noComputer, files, agent, model, promptContext }: CloudRunInput) => {
    const assertCurrent = () => { if (!isCurrent()) throw accountChanged() }
    assertCurrent()
    if (!prompt.trim()) throw new Error("Enter a message to run in Cloud.")
    const draft = JSON.stringify([server, scope, organizationId, draftKey ?? null])
    if (activeDrafts.has(draft)) throw new Error("This message is already being sent. Wait for it to finish.")
    activeDrafts.add(draft)
    try {
      const turn = {
        prompt,
        ...(promptContext ? { promptContext } : {}),
        ...(files?.length ? { files: files.map(({ name, mime, data }) => ({ name, mime, data })) } : {}),
        ...(agent ? { agent } : {}),
        ...(model ? { model: { providerId: model.providerId, modelId: model.modelId, ...(model.variant ? { variant: model.variant } : {}) } } : {}),
      }
      const key = JSON.stringify([draft, computerId, Boolean(noComputer), await cloudTurnDigest(turn)])
      assertCurrent()
      const now = Date.now()
      for (const [id, retry] of retries) {
        if (retry.expiresAt <= now) retries.delete(id)
      }
      const intent: RunIntent = retries.get(key) ?? {
        sessionId: `ses_${compactId()}`, messageId: `msg_${compactId()}`,
        created: false, bindingAttempted: false, revision: null, expiresAt: now + RETRY_WINDOW_MS,
      }
      retries.set(key, intent)
      const { sessionId, messageId } = intent
      const title = chatTitle(prompt)
      try {
        if (!intent.created) {
          const chat = await client.createCloudChat(organizationId, { sessionId, title, ...(model ? { modelId: model.modelId } : {}) })
          if (chat.sessionId !== sessionId) throw new Error("Couldn’t confirm the Cloud chat. Try again.")
          intent.created = true
        }
        assertCurrent()
        const explicit = computerId !== null || noComputer
        if (!explicit && intent.automaticId === undefined) {
          intent.automaticId = (await defaultComputer?.())?.id ?? null
          assertCurrent()
        }
        if ((explicit || intent.automaticId) && intent.revision === null) {
          const reconcile = intent.bindingAttempted
          intent.bindingAttempted = true
          const saved = await bindFirstTurn(client, organizationId, sessionId, explicit ? computerId : intent.automaticId ?? null, reconcile, assertCurrent)
          intent.revision = saved.revision
          if (explicit) rememberCloudComputer(scope, saved.computerId)
        }
        assertCurrent()
        const payload = await client.remoteSessionAction(organizationId, "send", {
          sessionId, cloudChat: true, messageId, ...turn, expectedBindingRevision: intent.revision,
        })
        const error = remoteActionError(payload)
        if (error) throw new Error(error.message)
        const receipt = parseRecord(payload)
        if (receipt?.state !== "accepted" || receipt.sessionId !== sessionId || receipt.messageId !== messageId) {
          throw new Error("Couldn’t confirm your message. Try again.")
        }
        assertCurrent()
        retries.delete(key)
        return { sessionId, title }
      } finally {
        intent.expiresAt = Date.now() + RETRY_WINDOW_MS
      }
    } finally {
      activeDrafts.delete(draft)
    }
  }
}

export function createRegisteredRunStarter() {
  const retries = new Map<string, { idempotencyKey: string; expiresAt: number }>()
  const activeDrafts = new Set<string>()

  return async ({ client, organizationId, scope, server, draftKey, isCurrent, onOpen }: CloudRunScope & {
    client: Pick<DenClient, "startRegisteredSession">
    isCurrent: () => boolean
    onOpen: (threadKey: string) => void
  }, { prompt, computerId, files, agent, promptContext }: CloudRunInput) => {
    if (!isCurrent()) throw accountChanged()
    if (!computerId || computerId !== computerId.trim()) throw new Error("Choose a computer to run this task.")
    if (!prompt.trim()) throw new Error("Enter a message to run on the selected computer.")
    if (files?.length || promptContext !== undefined || agent === "plan") {
      throw new Error("This computer only supports text messages in Build mode.")
    }
    const draft = JSON.stringify([server, scope, organizationId, draftKey ?? null])
    if (activeDrafts.has(draft)) throw new Error("This message is already being sent. Wait for it to finish.")
    activeDrafts.add(draft)
    try {
      const key = JSON.stringify([draft, computerId, await digest(prompt)])
      if (!isCurrent()) throw accountChanged()
      const now = Date.now()
      for (const [id, retry] of retries) {
        if (retry.expiresAt <= now) retries.delete(id)
      }
      const intent = retries.get(key) ?? { idempotencyKey: `run_${compactId()}`, expiresAt: now + REGISTERED_RETRY_WINDOW_MS }
      retries.set(key, intent)
      const { commandId, workspaceId } = await client.startRegisteredSession(organizationId, { computerId, prompt, idempotencyKey: intent.idempotencyKey })
      if (!isCurrent()) throw accountChanged()
      const threadKey = `command:${commandId}`
      rememberRemoteHelperOrigin({
        start: { key: threadKey, target: "desktop", sessionId: null, title: chatTitle(prompt), ref: { commandId },
          toolCallId: threadKey, prompt, computerId, workspaceId },
        owner: { sessionId: "", workspaceId: "" }, parentTitle: null,
      }, scope)
      onOpen(threadKey)
      retries.delete(key)
    } finally {
      activeDrafts.delete(draft)
    }
  }
}

const startCloudRun = createCloudRunStarter()
const startRegisteredRun = createRegisteredRunStarter()

export function useStartCloudRun({ onOpen, draftKey }: { onOpen?: (threadKey: string) => void; draftKey?: string | null }) {
  const scope = useRemoteHelperScope()
  const { enabled, client, organizationId } = useCloudChatAccess(scope)
  const queryClient = useQueryClient()
  const settings = readDenSettings()

  return {
    start: async (input: CloudRunInput, computersEnabled: boolean) => {
      if (!onOpen || !scope || !enabled || !client || !organizationId) throw new Error("Cloud chats aren’t available for this account.")
      let changed = false
      const isCurrent = () => {
        const current = readDenSettings()
        return !changed && cloudSessionDraftScope(getVerifiedDenIdentity()) === scope
          && current.baseUrl === settings.baseUrl && current.activeOrgId?.trim() === organizationId
          && current.authToken === settings.authToken
      }
      const unsubscribe = subscribeVerifiedDenIdentity(() => { if (!isCurrent()) changed = true })
      try {
        const context = { client, organizationId, scope, draftKey, server: settings.baseUrl, isCurrent }
        if (input.registered) {
          await startRegisteredRun({ ...context, onOpen }, input)
          return
        }
        const { sessionId, title } = await startCloudRun({ ...context, defaultComputer: computersEnabled
          ? () => resolveNewChatComputer(queryClient, client, organizationId, scope) : undefined }, input)
        if (!isCurrent()) throw accountChanged()
        if (input.persistent) rememberGatewayEffort(sessionId, input.persistent)
        const key = `cloud:${sessionId}`
        rememberRemoteHelperOrigin({
          start: { cloudChat: true, key, target: "cloud", sessionId, title, ref: { sessionId },
            toolCallId: key, prompt: null, computerId: null, workspaceId: null },
          owner: { sessionId: "", workspaceId: "" }, parentTitle: null,
        }, scope)
        void queryClient.invalidateQueries({ queryKey: ["den", "cloud-chats", organizationId, scope] })
        onOpen(key)
      } finally {
        unsubscribe()
      }
    },
  }
}
