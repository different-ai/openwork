import { randomBytes } from "node:crypto"
import { addAbortListener } from "node:events"
import timers from "node:timers/promises"
import { createPtyHost } from "./pty.mjs"

const ACTIVE_POLL_MS = 100
const IDLE_POLL_MS = 1_000
const RETRY_MS = 500
const UNREACHABLE_MS = 12_000
const STOP_TIMEOUT_MS = 2_000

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

export async function runTerminalHost({ request, spawn, cwd, signal, onReady }) {
  if (signal.aborted) return
  const code = randomBytes(16).toString("hex")
  const pty = createPtyHost({ spawn, cwd })
  const expiry = new AbortController()
  const exchangeSignal = AbortSignal.any([signal, expiry.signal])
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
      let response
      try {
        pending = request(body, exchangeSignal)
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
      body = undefined
      await timers.setTimeout(response.attached ? ACTIVE_POLL_MS : IDLE_POLL_MS, undefined, { signal: exchangeSignal })
    }
  } catch (error) {
    if (signal.aborted) return
    if (expiry.signal.aborted) throw new Error("The terminal relay has been unreachable for 12 seconds.")
    throw error
  } finally {
    clearTimeout(expiryTimer)
    try {
      pty.dispose()
    } finally {
      if (pending && !refused && !expiry.signal.aborted) {
        await stopSharing(request, pending, { code, ack, stop: true })
      }
    }
  }
}
