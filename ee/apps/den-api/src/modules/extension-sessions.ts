import { extensionSessionRequest, sha256 } from "@openwork/types/extensions"
import { z } from "zod"
import { DEFAULT_REMOTE_SESSION_DEPS, executeRemoteSessionCapability } from "../mcp/remote-session-capabilities.js"
import { chatCellDeps, chatCellEngineRequest } from "../remote-sessions/chat-cell.js"
import { cloudChatOperation } from "../remote-sessions/cloud-chats.js"
import { signalCloudChatChanged } from "../remote-sessions/work-signal.js"
import { InstallationError, readInstallation, type Principal, type Reference } from "./extension-registry.js"
import { normalizeActor } from "./registry.js"

const cloud = chatCellDeps(DEFAULT_REMOTE_SESSION_DEPS)
const identity = z.object({ data: z.object({ id: z.string(), title: z.string(), parentID: z.null().optional() }) })

export async function assignmentSession(principal: Principal, pin: Reference, input: z.infer<typeof extensionSessionRequest>, signal: AbortSignal) {
  const { organizationId, userId, memberId } = normalizeActor(principal.actor)
  const scope = { organizationId, userId, signal }
  async function check() {
    signal.throwIfAborted()
    if (input.memberId !== memberId) throw new InstallationError(403, "forbidden")
    const { release } = await readInstallation(principal, pin, signal)
    if (!release.client || !release.sessions || !await cloud.cloudChatsEnabled?.(scope)) throw new InstallationError(403, "forbidden")
    signal.throwIfAborted()
  }
  await check()
  const derive = (kind: string, value: string) => sha256(JSON.stringify(["extension-chat-v1", organizationId, memberId, pin.id, kind, value]))
  const ref = input.op === "create" ? await derive("assignment", input.requestId) : input.ref
  const key = await derive("thread", ref)
  const sessionId = `ses_${key.slice(0, 32)}`
  if (input.op === "open") {
    if (!(await cloud.getOpenWorkWebAccess(organizationId, { userId })).hasAccess) throw new InstallationError(403, "forbidden")
    const response = await chatCellEngineRequest(scope, { method: "GET", path: `/api/session/${sessionId}`, signal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new InstallationError(response.status === 404 ? 409 : 503, "chat_unavailable")
    }
    const { data } = identity.parse(await response.json())
    if (data.id !== sessionId) throw new InstallationError(503, "chat_unavailable")
    await check()
    return { op: input.op, sessionId, title: data.title }
  }
  const created = await cloudChatOperation(scope, { kind: "create", chat: { sessionId, title: input.title } }, cloud)
  if (created.status !== 200) throw new InstallationError(created.status, created.payload.error)
  await check()
  const messageId = `msg_${key.slice(32)}`
  const { structuredContent: receipt } = await executeRemoteSessionCapability({
    ...scope, action: "send", cloudOnly: true, hasWriteScope: true,
    body: { sessionId, messageId, prompt: input.prompt, expectedBindingRevision: null },
  }, cloud)
  if (receipt?.state !== "accepted" || receipt.sessionId !== sessionId || receipt.messageId !== messageId) {
    throw new InstallationError(409, "chat_not_confirmed")
  }
  signalCloudChatChanged(scope, sessionId)
  await check()
  return { op: input.op, ref }
}
