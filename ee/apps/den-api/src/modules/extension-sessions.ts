import { REMOTE_SESSION_STATUS_WAIT_MAX_MS, remoteSessionThreadStateSchema } from "@openwork/types/automations"
import { cloudChatBindingSchema, cloudChatComputersSchema, cloudChatDeliveryReceiptSchema } from "@openwork/types/den/remote-sessions"
import { sha256, type ExtensionSessionRequest, type ExtensionSessionResult, type ExtensionSessionStatus } from "@openwork/types/extensions"
import { z } from "zod"
import { organizationFeatureEnabled } from "../features.js"
import { DEFAULT_REMOTE_SESSION_DEPS, executeRemoteSessionCapability } from "../mcp/remote-session-capabilities.js"
import { chatCellDeps, chatCellEngineRequest, chatCellRequest } from "../remote-sessions/chat-cell.js"
import { cloudChatOperation } from "../remote-sessions/cloud-chats.js"
import { signalCloudChatChanged } from "../remote-sessions/work-signal.js"
import { askExtensionAgent, listExtensionAgents } from "./extension-agents.js"
import { extensionChannel, sendExtensionChannel } from "./extension-channels.js"
import { InstallationError, readInstallation, type Principal, type Reference } from "./extension-registry.js"
import { normalizeActor } from "./registry.js"

const cloud = chatCellDeps(DEFAULT_REMOTE_SESSION_DEPS)
const identity = z.object({ data: z.object({ id: z.string(), title: z.string(), parentID: z.null().optional() }) })

const statusThread = z.object({
  state: remoteSessionThreadStateSchema.optional(),
  title: z.string().nullish(),
  waitingFor: z.string().nullish(),
  latestStep: z.string().nullish(),
  version: z.string(),
  changed: z.boolean().optional(),
  stale: z.boolean().optional(),
  pending: z.object({ kind: z.string(), questionCount: z.number().int().positive().optional() }).nullish(),
  error: z.object({ code: z.string() }).nullish(),
})
const statusPayload = z.object({ threads: z.array(z.unknown()) })
const extensionSessionStatusMap = {
  starting: "working", running: "working", waiting: "needs_input", idle: "idle", error: "error",
} satisfies Record<z.infer<typeof remoteSessionThreadStateSchema>, ExtensionSessionStatus>

export async function extensionSession(
  principal: Principal, pin: Reference, input: ExtensionSessionRequest, signal: AbortSignal,
): Promise<ExtensionSessionResult> {
  const { organizationId, userId, memberId } = normalizeActor(principal.actor)
  const scope = { organizationId, userId, signal }

  async function check() {
    signal.throwIfAborted()
    if (input.memberId !== memberId) throw new InstallationError(403, "forbidden")
    const { release } = await readInstallation(principal, pin, signal)
    if (!release.client || !release.sessions || !await cloud.cloudChatsEnabled?.(scope)) throw new InstallationError(403, "forbidden")
    signal.throwIfAborted()
  }

  async function requireWebAccess() {
    if (!(await cloud.getOpenWorkWebAccess(organizationId, { userId })).hasAccess) throw new InstallationError(403, "forbidden")
    signal.throwIfAborted()
  }

  async function readSession(sessionId: string, allowMissing = false) {
    const response = await chatCellEngineRequest(scope, { method: "GET", path: `/api/session/${sessionId}`, signal })
    if (response.status === 404 && allowMissing) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new InstallationError(response.status === 404 ? 409 : 503, "chat_unavailable")
    }
    const { data } = identity.parse(await response.json())
    if (data.id !== sessionId) throw new InstallationError(503, "chat_unavailable")
    return data
  }

  async function readBinding(sessionId: string, required = false) {
    const response = await chatCellRequest(scope, `/binding/${sessionId}`, { signal })
    if (response.status === 404) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (required) throw new InstallationError(503, "chat_unavailable")
      return null
    }
    const parsed = cloudChatBindingSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      if (required) throw new InstallationError(503, "chat_unavailable")
      return null
    }
    return parsed.data
  }

  await check()

  if (input.op === "computers") {
    await requireWebAccess()
    if (!await organizationFeatureEnabled(organizationId, "computers")) {
      await check()
      return { op: "computers", computers: [] }
    }
    const response = await chatCellRequest(scope, "/computers", { signal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new InstallationError(response.status === 403 ? 403 : 503, "computers_unavailable")
    }
    const parsed = cloudChatComputersSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new InstallationError(503, "computers_unavailable")
    await check()
    return {
      op: "computers",
      computers: parsed.data.computers.map(({ id, label, online, kind, startsWhenNeeded }) => ({
        id, label, online,
        ...(kind ? { kind } : {}),
        ...(startsWhenNeeded === true ? { startsWhenNeeded } : {}),
      })),
    }
  }

  const derive = (kind: string, value: string) => sha256(JSON.stringify(["extension-chat-v1", organizationId, memberId, pin.id, kind, value]))
  async function resolveThread(ref: string) {
    const key = await derive("thread", ref)
    return { key, sessionId: `ses_${key.slice(0, 32)}` }
  }
  const grant = { memberId, pin: { id: pin.id, revision: pin.revision, digest: pin.digest } }
  async function checkChannel() {
    await check()
    await requireWebAccess()
  }

  if (input.op === "channelOpen" || input.op === "channelRead" || input.op === "channelStop") {
    await requireWebAccess()
    return extensionChannel(input, { scope, grant, derive, resolveThread, readSession, check: checkChannel })
  }

  if (input.op === "agents") {
    await requireWebAccess()
    if (!await organizationFeatureEnabled(organizationId, "personalAgents")) {
      await check()
      return { op: "agents", agents: [] }
    }
    const agents = await listExtensionAgents({ organizationId, memberId, userId }, signal)
    await check()
    return { op: "agents", agents }
  }

  if (input.op === "ask") {
    await requireWebAccess()
    if (!await organizationFeatureEnabled(organizationId, "personalAgents")) throw new InstallationError(403, "forbidden")
    const askKey = await derive("ask", `${input.agentId}:${input.requestId}`)
    const outcome = await askExtensionAgent({
      actor: { organizationId, memberId, userId },
      agentId: input.agentId,
      message: input.message,
      clientMessageId: `ext_ask_${askKey.slice(0, 32)}`,
      signal,
    })
    await check()
    return outcome
  }

  const ref = input.op === "create" || input.op === "find" ? await derive("assignment", input.requestId) : input.ref
  const { key, sessionId } = await resolveThread(ref)

  if (input.op === "find") {
    await requireWebAccess()
    const data = await readSession(sessionId, true)
    await check()
    return { op: "find", ref: data ? ref : null }
  }

  if (input.op === "open") {
    await requireWebAccess()
    const data = await readSession(sessionId)
    if (!data) throw new InstallationError(409, "chat_unavailable")
    await check()
    return { op: "open", sessionId, title: data.title }
  }

  if (input.op === "create") {
    if (input.computerId !== undefined && !await organizationFeatureEnabled(organizationId, "computers")) {
      throw new InstallationError(403, "forbidden")
    }
    const created = await cloudChatOperation(scope, { kind: "create", chat: { sessionId, title: input.title } }, cloud)
    if (created.status !== 200) throw new InstallationError(created.status, created.payload.error)
    let expectedBindingRevision: string | null = null
    if (input.computerId !== undefined) {
      const existing = await readBinding(sessionId, true)
      if (existing?.computerId === input.computerId) {
        expectedBindingRevision = existing.revision
      } else if (existing?.computerId) {
        throw new InstallationError(409, "computer_conflict")
      } else {
        const bound = await chatCellRequest(scope, `/binding/${sessionId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ computerId: input.computerId, revision: existing?.revision ?? null }),
          signal,
        })
        if (!bound.ok) {
          await bound.body?.cancel()
          if (bound.status === 403) throw new InstallationError(403, "computer_not_allowed")
          if (bound.status === 409) throw new InstallationError(409, "computer_unavailable")
          throw new InstallationError(503, "chat_unavailable")
        }
        const parsed = cloudChatBindingSchema.safeParse(await bound.json().catch(() => null))
        if (!parsed.success || parsed.data.computerId !== input.computerId) throw new InstallationError(503, "chat_unavailable")
        expectedBindingRevision = parsed.data.revision
      }
    }
    if (input.prompt !== undefined) {
      await check()
      const messageId = `msg_${key.slice(32)}`
      const { structuredContent: receipt } = await executeRemoteSessionCapability({
        ...scope, action: "send", cloudOnly: true, hasWriteScope: true,
        body: { sessionId, messageId, prompt: input.prompt, expectedBindingRevision },
      }, cloud)
      if (receipt?.state !== "accepted" || receipt.sessionId !== sessionId || receipt.messageId !== messageId) {
        throw new InstallationError(409, "chat_not_confirmed")
      }
    }
    signalCloudChatChanged(scope, sessionId)
    return { op: "create", ref }
  }

  if (input.op === "send") {
    await requireWebAccess()
    await readSession(sessionId)
    if (input.channelId !== undefined) {
      if (input.delivery === "steer") throw new InstallationError(400, "invalid_session_channel_request")
      const hash = await derive("session-channel-send", JSON.stringify([input.channelId, ref, input.requestId]))
      await checkChannel()
      const result = await sendExtensionChannel(scope, ref, {
        op: "send", id: input.channelId, grant, sessionId, messageId: `msg_${hash.slice(0, 32)}`, text: input.prompt,
      })
      signalCloudChatChanged(scope, sessionId)
      return result
    }
    const computersOn = await organizationFeatureEnabled(organizationId, "computers")
    const binding = computersOn ? await readBinding(sessionId, true) : null
    const followUpKey = await derive("followup", `${ref}:${input.requestId}`)
    const messageId = `msg_${followUpKey.slice(0, 32)}`
    const { structuredContent: receipt } = await executeRemoteSessionCapability({
      ...scope, action: "send", cloudOnly: true, hasWriteScope: true,
      body: {
        sessionId, messageId, prompt: input.prompt,
        expectedBindingRevision: binding?.revision ?? null,
        ...(input.delivery ? { delivery: input.delivery } : {}),
      },
    }, cloud)
    const delivery = input.delivery ? cloudChatDeliveryReceiptSchema.safeParse(receipt) : null
    if (delivery?.success && delivery.data.messageId === messageId) {
      signalCloudChatChanged(scope, sessionId)
      return "queued" in delivery.data
        ? { op: "send", ref, queued: true, position: delivery.data.position }
        : { op: "send", ref, steered: true }
    }
    if (receipt?.state !== "accepted" || receipt.sessionId !== sessionId || receipt.messageId !== messageId) {
      throw new InstallationError(409, "chat_not_confirmed")
    }
    signalCloudChatChanged(scope, sessionId)
    return { op: "send", ref, alreadyPresent: receipt.alreadyPresent === true }
  }

  if (input.op === "stop") {
    await requireWebAccess()
    await readSession(sessionId)
    const result = await executeRemoteSessionCapability({
      ...scope, action: "stop", cloudOnly: true, hasWriteScope: true,
      body: { sessionId },
    }, cloud)
    if (result.isError || result.structuredContent?.sessionId !== sessionId) {
      throw new InstallationError(503, "chat_unavailable")
    }
    signalCloudChatChanged(scope, sessionId)
    return { op: "stop", ref, stopped: result.structuredContent.accepted === true || result.structuredContent.stopped === true }
  }

  await requireWebAccess()
  const waitMs = Math.min(input.waitMs ?? 0, REMOTE_SESSION_STATUS_WAIT_MAX_MS)
  const result = await executeRemoteSessionCapability({
    ...scope, action: "status", cloudOnly: true, hasWriteScope: false,
    body: {
      threads: [{ sessionId, ...(input.afterVersion ? { version: input.afterVersion } : {}) }],
      waitMs,
    },
  }, cloud)
  if (result.isError) throw new InstallationError(503, "chat_unavailable")
  const payload = statusPayload.safeParse(result.structuredContent)
  const parsed = payload.success ? statusThread.safeParse(payload.data.threads[0]) : null
  if (!parsed?.success) throw new InstallationError(503, "chat_unavailable")
  const thread = parsed.data
  if (thread.error?.code === "unknown_session") throw new InstallationError(409, "chat_unavailable")
  if (thread.error?.code === "openwork_web_access_required") throw new InstallationError(403, "forbidden")
  if (thread.error?.code === "cloud_not_available" || thread.stale) throw new InstallationError(503, "chat_unavailable")
  if (thread.changed === false && !thread.state) {
    await check()
    return { op: "get", unchanged: true, version: thread.version }
  }
  if (!thread.state) throw new InstallationError(503, "chat_unavailable")
  const status = extensionSessionStatusMap[thread.state]
  const waitingFor = status === "needs_input" && (thread.waitingFor === "permission" || thread.waitingFor === "question")
    ? thread.waitingFor
    : null
  const questionCount = waitingFor === "question" ? (thread.pending?.questionCount ?? null) : null
  const errorCode = status === "error" && thread.error?.code ? thread.error.code.slice(0, 64) : null
  let finalText: string | null = null
  if (input.includeFinalText && status === "idle") {
    const answer = await executeRemoteSessionCapability({
      ...scope, action: "read", cloudOnly: true, hasWriteScope: false,
      body: { sessionId, limit: 1 },
    }, cloud)
    const reply = z.object({ sessionId: z.literal(sessionId), status: z.literal("idle"), finalAssistantText: z.string() }).safeParse(answer.structuredContent)
    if (answer.isError || !reply.success) throw new InstallationError(503, "chat_unavailable")
    finalText = reply.data.finalAssistantText || null
  }
  const computersOn = await organizationFeatureEnabled(organizationId, "computers")
  const binding = computersOn ? await readBinding(sessionId) : null
  await check()
  return {
    op: "get",
    state: {
      ref,
      title: thread.title ?? "",
      status,
      waitingFor,
      latestStep: typeof thread.latestStep === "string" ? thread.latestStep : null,
      ...(input.includeFinalText && status === "idle" ? { finalText } : {}),
      computerId: binding?.computerId ?? null,
      version: thread.version,
      ...(typeof thread.changed === "boolean" ? { changed: thread.changed } : {}),
      ...(questionCount !== null ? { questionCount } : {}),
      ...(errorCode !== null ? { errorCode } : {}),
    },
  }
}
