import {
  MAX_CHAT_JOBS, MAX_CHAT_RETIRED_GRANTS,
  type ChatJob, type ChatRequest, type ChatResult, type HostChat, type StoredChat,
} from "./terminal-schema.js"

export class RelayError extends Error {
  constructor(readonly status: 403 | 409 | 410 | 429, message: string) {
    super(message)
    this.name = "RelayError"
  }
}

export type ChatResponse = { state: "running" | "cancelled" } | ({ state: "done" } & Omit<ChatResult, "id">)

type ChatTransition = {
  chat: StoredChat
  response: ChatResponse
  activity?: "chat_run" | "chat_cancel"
}

function inactiveGrant() {
  return new RelayError(410, "This chat terminal grant is no longer active.")
}

function cancelJob(chat: StoredChat, id: string): StoredChat {
  const sourceDeadlines = { ...chat.sourceDeadlines }
  delete sourceDeadlines[id]
  return {
    ...chat,
    ...(chat.sourceDeadlines && { sourceDeadlines }),
    job: chat.job?.id === id ? undefined : chat.job,
    ...(chat.parallel && { parallel: chat.parallel.filter(item => item.id !== id) }),
    cancelledIds: [...(chat.cancelledIds ?? []), id],
  }
}

function expire(chat: StoredChat, now: number): StoredChat {
  for (const [id, deadline] of Object.entries(chat.sourceDeadlines ?? {})) {
    if (deadline <= now) chat = cancelJob(chat, id)
  }
  for (const item of chat.parallel ?? []) if (item.expiresAt <= now) chat = cancelJob(chat, item.id)
  return chat.job && chat.job.expiresAt <= now ? cancelJob(chat, chat.job.id) : chat
}

function requireJobCapacity(chat: StoredChat) {
  if (chat.extended) return
  const count = (chat.usedIds?.length ?? 0) + (chat.cancelledIds?.length ?? 0) + Number(Boolean(chat.job)) + Number(Boolean(chat.result))
  if (count >= MAX_CHAT_JOBS) throw new RelayError(429, "Grant chat terminal access again to run more jobs.")
}

export function hostChatExchange(previous: StoredChat | undefined, request: HostChat | undefined, now: number): {
  chat?: StoredChat
  chatJob?: ChatJob | null
  chatJobs?: ChatJob[]
} {
  if (!request) {
    if (!previous) return {}
    if (previous.revoked) return { chat: previous }
    const { sourceId, grantId, retiredGrants } = previous
    return { chat: { sourceId, grantId, retiredGrants, revoked: true } }
  }

  const { sourceId, grantId, result } = request
  if (!previous || grantId !== previous.grantId) {
    if (previous?.retiredGrants?.includes(grantId)) throw inactiveGrant()
    if (result) throw new RelayError(409, "A result cannot establish a chat terminal grant.")
    const retiredGrants = previous ? [...(previous.retiredGrants ?? []), previous.grantId] : []
    if (retiredGrants.length > MAX_CHAT_RETIRED_GRANTS) throw new RelayError(429, "Start a new terminal share to grant chat access again.")
    return { chat: { sourceId, grantId, retiredGrants, ...(request.extended && { extended: true }) }, chatJob: null }
  }
  if (sourceId !== previous.sourceId) throw new RelayError(403, "This chat terminal grant belongs to another computer.")
  if (previous.revoked) throw inactiveGrant()
  if (previous.extended && !request.extended) throw inactiveGrant()

  let chat = expire(previous, now)
  if (result) {
    if (chat.extended && [chat.job, ...(chat.parallel ?? [])].some(item => item?.id === result.id && item.delivered)) {
      const completed = [...(chat.completed ?? []), result]
      const usedIds = [...(chat.usedIds ?? [])]
      const oldest = completed.length > 16 ? completed.shift() : undefined
      if (oldest) usedIds.push(oldest.id)
      const sourceDeadlines = { ...chat.sourceDeadlines }
      delete sourceDeadlines[result.id]
      chat = { ...chat, completed, usedIds, sourceDeadlines,
        job: chat.job?.id === result.id ? undefined : chat.job,
        parallel: chat.parallel?.filter(item => item.id !== result.id) }
    } else if (chat.job?.id === result.id && chat.job.delivered) {
      const usedIds = chat.result ? [...(chat.usedIds ?? []), chat.result.id] : chat.usedIds
      chat = { ...chat, job: undefined, result, usedIds }
    } else if (!chat.completed?.some(item => item.id === result.id) && chat.result?.id !== result.id && !chat.usedIds?.includes(result.id) && !chat.cancelledIds?.includes(result.id)) {
      throw new RelayError(409, "The chat terminal result does not match a delivered job.")
    }
  }

  if (chat.parallel?.length) {
    const active = [...(chat.job ? [chat.job] : []), ...chat.parallel]
    const [job, ...parallel] = active.map(item => ({ ...item, delivered: true as const }))
    const [first, ...chatJobs] = active.map(({ delivered: _, ...item }) => item)
    return { chat: { ...chat, job, parallel }, chatJob: first, chatJobs }
  }
  if (!chat.job) return { chat, chatJob: null }
  const { delivered, ...chatJob } = chat.job
  return { chat: delivered ? chat : { ...chat, job: { ...chatJob, delivered: true } }, chatJob }
}

export function exchangeChat(previous: StoredChat | undefined, sourceId: string, request: ChatRequest, now: number): ChatTransition {
  if (!previous || previous.revoked || previous.grantId !== request.grantId) throw inactiveGrant()
  if (previous.sourceId !== sourceId) throw new RelayError(403, "This chat terminal grant belongs to another computer.")

  const chat = expire(previous, now)
  const { id } = request
  const completed = chat.result?.id === id ? chat.result : chat.completed?.find(item => item.id === id)
  if (completed) {
    const { output, exitCode, truncated } = completed
    return { chat, response: { state: "done", output, truncated, exitCode } }
  }
  if (chat.cancelledIds?.includes(id)) return { chat, response: { state: "cancelled" } }
  if (chat.usedIds?.includes(id)) throw new RelayError(409, "This chat terminal job ID has already been used.")

  const job = chat.job?.id === id ? chat.job : chat.parallel?.find(item => item.id === id)
  if (request.action === "run") {
    const { command, workdir, timeoutMs, fileTask, session } = request
    if (!chat.extended && (fileTask || session || timeoutMs > 120_000)) throw new RelayError(409, "Update the host for extended commands.")
    if ((fileTask && (session || workdir)) || (session && workdir)) throw new RelayError(409, "Invalid command options.")
    if (job) {
      if (job.command !== command || job.workdir !== workdir || job.timeoutMs !== timeoutMs || job.fileTask !== fileTask
        || job.session?.key !== session?.key || job.session?.action !== session?.action) {
        throw new RelayError(409, "This chat terminal job ID has already been used.")
      }
      return { chat, response: { state: "running" } }
    }
    if (chat.job && !chat.extended) throw new RelayError(409, "Another chat terminal job is still active.")
    requireJobCapacity(chat)
    if ((chat.parallel?.length ?? 0) >= 15) throw new RelayError(429, "Wait for a running command to finish.")
    const next = { id, sourceId, grantId: chat.grantId, command, workdir, timeoutMs,
      expiresAt: timeoutMs === 2_147_483_647 ? Number.MAX_SAFE_INTEGER : now + timeoutMs,
      ...(fileTask && { fileTask }), ...(session && { session }) }
    return {
      chat: {
        ...chat,
        ...(timeoutMs === 2_147_483_647 && { sourceDeadlines: { ...chat.sourceDeadlines, [id]: now + 60_000 } }),
        ...(chat.job ? { parallel: [...(chat.parallel ?? []), next] } : { job: next }),
      },
      response: { state: "running" },
      activity: "chat_run",
    }
  }

  if (request.action === "cancel") {
    if (!job) requireJobCapacity(chat)
    return { chat: cancelJob(chat, id), response: { state: "cancelled" }, activity: "chat_cancel" }
  }

  if (!job) throw new RelayError(409, "There is no matching chat terminal job.")
  if (chat.sourceDeadlines?.[id]) {
    return { chat: { ...chat, sourceDeadlines: { ...chat.sourceDeadlines, [id]: now + 60_000 } }, response: { state: "running" } }
  }
  return { chat, response: { state: "running" } }
}
