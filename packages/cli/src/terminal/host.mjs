import { randomBytes, randomUUID } from "node:crypto"
import { addAbortListener } from "node:events"
import timers from "node:timers/promises"
import { createPtyHost } from "./pty.mjs"

const ACTIVE_POLL_MS = 100
const IDLE_POLL_MS = 1_000
const RETRY_MS = 500
const UNREACHABLE_MS = 12_000
const STOP_TIMEOUT_MS = 2_000
const CHAT_SOURCE_ID = /^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/
const JOB_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/
const CHAT_JOB_FIELDS = new Set(["id", "sourceId", "grantId", "command", "workdir", "timeoutMs", "expiresAt", "session", "fileTask"])
const MAX_CHAT_TIMEOUT_MS = 600_000
const MAX_RELAY_CLOCK_SKEW_MS = 5_000
const MAX_CHAT_JOBS = 256

async function untilAborted(pending, signal) {
  const { promise, reject } = Promise.withResolvers()
  const listener = addAbortListener(signal, () => reject(signal.reason))
  try {
    return await Promise.race([pending, promise])
  } finally {
    listener[Symbol.dispose]()
  }
}

function validSize(cols, rows) {
  return Number.isInteger(cols) && cols >= 20 && cols <= 500
    && Number.isInteger(rows) && rows >= 5 && rows <= 200
}

function validCommand(command) {
  if (!Number.isSafeInteger(command?.seq) || command.seq < 1) return false
  switch (command.type) {
    case "open": return validSize(command.cols === undefined ? 80 : command.cols, command.rows === undefined ? 24 : command.rows)
    case "input": return typeof command.data === "string" && command.data.length <= 4_096
    case "resize": return validSize(command.cols, command.rows)
    case "close": return true
    default: return false
  }
}

function invalidResponse() {
  return new Error("The terminal relay returned an invalid response.")
}

function validateResponse(response, computerId, ack) {
  if (typeof response?.computerId !== "string" || !response.computerId
    || (computerId !== undefined && response.computerId !== computerId)
    || typeof response.attached !== "boolean" || !Array.isArray(response.commands)) {
    throw invalidResponse()
  }
  for (const command of response.commands) {
    if (!validCommand(command) || command.seq > ack + 1) throw invalidResponse()
    ack = Math.max(ack, command.seq)
  }
}

function validChatJob(job, chat, now) {
  return job !== null && typeof job === "object" && !Array.isArray(job)
    && Object.keys(job).every((key) => CHAT_JOB_FIELDS.has(key))
    && job.sourceId === chat.sourceId && job.grantId === chat.grantId
    && typeof job.id === "string" && job.id.length === 36 && JOB_ID.test(job.id)
    && typeof job.command === "string" && job.command.length <= 8_192
    && job.command.trim().length > 0 && !job.command.includes("\0")
    && (job.fileTask === undefined || (["search", "edit"].includes(job.fileTask) && !job.workdir && !job.session))
    && (job.session === undefined || (job.session && !job.workdir && Object.keys(job.session).length === 2
      && typeof job.session.key === "string" && /^[a-f0-9]{64}$/.test(job.session.key)
      && ["start", "resume", "close"].includes(job.session.action)))
    && (job.workdir === undefined || (typeof job.workdir === "string"
      && job.workdir.length <= 1_024 && job.workdir.trim().length > 0 && !/\p{Cc}/u.test(job.workdir)))
    && Number.isSafeInteger(job.timeoutMs) && job.timeoutMs > 0 && job.timeoutMs <= MAX_CHAT_TIMEOUT_MS
    && Number.isSafeInteger(job.expiresAt) && job.expiresAt >= 0 && job.expiresAt <= now + job.timeoutMs + MAX_RELAY_CLOCK_SKEW_MS
}

function createChatHost(chat, runner, signal) {
  const seen = new Set()
  let current

  const expired = (work) => Date.now() >= work.job.expiresAt || performance.now() >= work.deadline

  return {
    get pollingFast() { return Boolean(current) },
    request() {
      const result = current && !expired(current) ? current.result : undefined
      return result ? { ...chat, result } : { ...chat }
    },
    validate(response) {
      const { chatJob: job } = response
      if (!Object.hasOwn(response, "chatJob") || response.computerId === chat.sourceId
        || (job !== null && !validChatJob(job, chat, Date.now()))) throw invalidResponse()
      if (job && current?.job.id === job.id) {
        const previous = current.job
        if (job.command !== previous.command || job.workdir !== previous.workdir
          || job.fileTask !== previous.fileTask || job.session?.key !== previous.session?.key || job.session?.action !== previous.session?.action
          || job.timeoutMs !== previous.timeoutMs || job.expiresAt !== previous.expiresAt) throw invalidResponse()
      }
    },
    accept(job) {
      if (current && (job?.id !== current.job.id || expired(current))) {
        // The relay finished, cancelled or expired this job.
        if (current.result) current = undefined
        else current.controller.abort()
      }

      // Wait for cleanup or acknowledgement before picking up a replacement.
      if (!job || current || seen.has(job.id)) return
      if (seen.size >= MAX_CHAT_JOBS) throw invalidResponse()
      seen.add(job.id)
      const remaining = Math.min(job.timeoutMs, job.expiresAt - Date.now())
      if (remaining <= 0) return

      const controller = new AbortController()
      const work = { job: { ...job }, controller, deadline: performance.now() + remaining }
      current = work
      work.done = (async () => {
        let result
        try {
          result = await runner.run(work.job, AbortSignal.any([signal, controller.signal]))
        } catch {
          result = { id: job.id, output: "Could not execute the chat command on this computer.", truncated: false, exitCode: 1 }
        }
        if (signal.aborted || controller.signal.aborted || expired(work)) current = undefined
        else work.result = result
      })()
    },
    async dispose() {
      const work = current
      work?.controller.abort()
      await work?.done
      await runner.dispose()
      current = undefined
    },
  }
}

async function stopSharing(request, pending, body) {
  const stop = new AbortController()
  const timeout = setTimeout(() => stop.abort(), STOP_TIMEOUT_MS)
  try {
    // Do not race the stop against a poll still unwinding from cancellation.
    await untilAborted(pending.catch(() => {}), stop.signal)
    stop.signal.throwIfAborted()
    await untilAborted(request(body, stop.signal), stop.signal)
  } catch {
    // If the relay cannot be reached, its lease will expire.
  } finally {
    clearTimeout(timeout)
  }
}

export async function runTerminalHost({ request, spawn, cwd, signal, onReady, chatSourceId }) {
  if (signal.aborted) return
  let chatHost
  const expiry = new AbortController()
  const exchangeSignal = AbortSignal.any([signal, expiry.signal])
  if (chatSourceId !== undefined) {
    if (typeof chatSourceId !== "string" || chatSourceId.length !== 30 || !CHAT_SOURCE_ID.test(chatSourceId)) {
      throw new Error("Invalid terminal chat source ID.")
    }
    // Packaged viewer-only hosts don't need the native chat runner.
    const { createChatRunner } = await import("./chat.mjs")
    if (signal.aborted) return
    chatHost = createChatHost({ sourceId: chatSourceId, grantId: randomUUID() }, createChatRunner(cwd), exchangeSignal)
  }
  const code = randomBytes(16).toString("hex")
  const pty = createPtyHost({ spawn, cwd })
  let deadline
  let monotonicDeadline
  let expiryTimer
  function renewDeadline() {
    deadline = Date.now() + UNREACHABLE_MS
    monotonicDeadline = performance.now() + UNREACHABLE_MS
    clearTimeout(expiryTimer)
    expiryTimer = setTimeout(() => expiry.abort(), UNREACHABLE_MS)
  }
  function checkActive() {
    // A late response cannot revive the host, even if the expiry timer has not run yet.
    if (Date.now() >= deadline || performance.now() >= monotonicDeadline) expiry.abort()
    exchangeSignal.throwIfAborted()
  }

  let ack = 0
  let computerId
  let pending
  let body
  let refused = false
  renewDeadline()
  try {
    while (true) {
      checkActive()
      if (!body) {
        const output = pty.peek()
        body = output ? { code, ack, output: { ...output } } : { code, ack }
        // A delayed idle poll must not recreate the lease after a stop.
        if (computerId !== undefined && !ack && !output) body.renew = true
      }
      // Keep PTY acknowledgements stable on retry, but never resend expired chat output.
      const outgoing = chatHost ? { ...body, chat: chatHost.request() } : body
      let response
      try {
        pending = request(outgoing, exchangeSignal)
        response = await untilAborted(pending, exchangeSignal)
      } catch (error) {
        checkActive()
        if (typeof error?.status === "number") {
          refused = true
          throw Object.assign(new Error(`The relay refused terminal sharing (HTTP ${error.status}).`), { status: error.status })
        }
        if (error instanceof SyntaxError) throw invalidResponse()
        await timers.setTimeout(RETRY_MS, undefined, { signal: exchangeSignal })
        continue
      }

      checkActive()
      validateResponse(response, computerId, ack)
      chatHost?.validate(response)
      renewDeadline()
      try {
        if (body.output) pty.ack(body.output.seq)
        for (const command of response.commands) {
          if (command.seq <= ack) continue
          pty.apply(command)
          ack = command.seq
        }
        if (computerId === undefined) {
          computerId = response.computerId
          onReady({ code, computerId })
        }
      } catch {
        throw new Error("Could not update the terminal on this computer.")
      }
      checkActive()
      chatHost?.accept(response.chatJob)
      body = undefined
      await timers.setTimeout(response.attached || chatHost?.pollingFast ? ACTIVE_POLL_MS : IDLE_POLL_MS, undefined, { signal: exchangeSignal })
    }
  } catch (error) {
    if (signal.aborted) return
    if (expiry.signal.aborted) throw new Error("The terminal relay has been unreachable for 12 seconds.")
    throw error
  } finally {
    clearTimeout(expiryTimer)
    const chatDone = chatHost?.dispose()
    try {
      pty.dispose()
    } finally {
      await chatDone
      if (pending && !refused && !expiry.signal.aborted) {
        await stopSharing(request, pending, { code, ack, stop: true })
      }
    }
  }
}
