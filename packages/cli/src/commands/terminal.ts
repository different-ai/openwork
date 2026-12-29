import { once } from "node:events"
import type { Readable, Writable } from "node:stream"
import type { WriteStream } from "node:tty"
import { authHeaders } from "../api.ts"
import { resolveCommandSession, type Session } from "../config.ts"
import { oneArg, organizationByIdOrSlug, type Context } from "../context.ts"
import { parseMyOrgs } from "../den.ts"
import { CliError, type Io } from "../io.ts"
import { field } from "../json.ts"

const CLIENT_PATH = "/v1/computer-terminals/client"
const POLL_MS = 100
const REQUEST_TIMEOUT_MS = 2_000
const INPUT_LIMIT = 4_096
const PENDING_INPUT_LIMIT = 16 * INPUT_LIMIT
const OUTPUT_CHUNK_LIMIT = 16_384
const RESPONSE_BYTES_LIMIT = 2 * 1024 * 1024
const DETACH_KEY = "\x1d"
const RESTORE_TERMINAL = "\x1b[?1;1000;1002;1003;1004;1006;1049;2004l\x1b[?25h\x1b[0m\x1b>\r\n"
const EXIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

type Size = { cols: number; rows: number }
type Action =
  | ({ action: "open" | "resize" } & Size)
  | { action: "input"; data: string }
  | { action: "detach" }

type TerminalStreams = {
  input: Readable & { isTTY: boolean; isRaw: boolean; setRawMode(mode: boolean): void }
  output: Writable & Pick<WriteStream, "isTTY" | "columns" | "rows">
}

function terminalBaseUrl(baseUrl: string): string {
  const url = URL.parse(baseUrl)
  const loopback = url?.hostname === "localhost" || url?.hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(url?.hostname ?? "")
  if (!url || url.username || url.password || url.search || url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
    throw new CliError("invalid_api_url", "Computer terminals need HTTPS or a loopback HTTP address.")
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
}

function requestFailure(status: number): CliError {
  switch (status) {
    case 401: return new CliError("not_signed_in", "Sign in with `openwork auth login` and try again.")
    case 403: return new CliError("terminal_forbidden", "Access was denied. Check your organization, member account, and terminal access code.")
    case 404: return new CliError("terminal_unavailable", "Computer terminals are unavailable in this organization.")
    case 410: return new CliError("terminal_unshared", "This computer is no longer sharing a terminal.")
    case 429: return new CliError("terminal_busy", "The computer terminal is busy. Reattach and check the shell before sending more input.")
    default: return new CliError("terminal_request_failed", `Den rejected the computer terminal request (HTTP ${status}).`)
  }
}

function invalidResponse(): CliError {
  return new CliError("invalid_terminal_response", "Den returned an invalid computer terminal response.")
}

async function request(io: Io, session: Session, path: string, body?: unknown): Promise<unknown> {
  let response: Response
  try {
    response = await io.fetch(`${session.baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", origin: new URL(session.baseUrl).origin, ...authHeaders(session) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new CliError("network_error", "Could not reach the computer terminal relay. Reattach and check the shell before sending input again.")
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw requestFailure(response.status)
  }
  if (!response.body) throw invalidResponse()
  const decoder = new TextDecoder()
  let remaining = RESPONSE_BYTES_LIMIT
  let answer = ""
  try {
    for await (const chunk of response.body) {
      remaining -= chunk.byteLength
      if (remaining < 0) throw invalidResponse()
      answer += decoder.decode(chunk, { stream: true })
    }
    return JSON.parse(answer + decoder.decode())
  } catch {
    throw invalidResponse()
  }
}

function readExchange(value: unknown) {
  const attached = field(value, "attached")
  const chunks = field(value, "output")
  if (typeof attached !== "boolean" || !Array.isArray(chunks)) throw invalidResponse()
  const output = chunks.map((chunk: unknown) => {
    const seq = field(chunk, "seq")
    const data = field(chunk, "data")
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= 0 ||
      typeof data !== "string" || data.length > OUTPUT_CHUNK_LIMIT) throw invalidResponse()
    return { seq, data }
  })
  return { attached, output }
}

function terminalSize(output: TerminalStreams["output"]): Size {
  const clamp = (value: number, fallback: number, min: number, max: number) =>
    Number.isFinite(value) && value > 0 ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback
  return { cols: clamp(output.columns, 80, 20, 500), rows: clamp(output.rows, 24, 5, 200) }
}

async function view(io: Io, session: Session, computerId: string, code: string, { input, output }: TerminalStreams): Promise<void> {
  const stopping = new AbortController()
  const wasRaw = input.isRaw
  let attached = false
  let displayed = false
  let pending = ""
  let after = 0
  let size: Size | undefined
  let localError: CliError | undefined

  const stop = () => {
    pending = ""
    stopping.abort()
  }
  const onError = () => {
    localError = new CliError("terminal_io", "The local terminal is unavailable.")
    stop()
  }
  const onData = (chunk: string) => {
    if (stopping.signal.aborted) return
    const detachAt = chunk.indexOf(DETACH_KEY)
    const data = detachAt === -1 ? chunk : chunk.slice(0, detachAt)
    if (attached) {
      if (pending.length + data.length > PENDING_INPUT_LIMIT) {
        localError = new CliError("terminal_input_limit", "Terminal input backed up. Reattach and paste a smaller amount at a time.")
        stop()
        return
      }
      pending += data
    }
    if (detachAt !== -1) stopping.abort()
  }

  const exchange = (action?: Action) => request(io, session, CLIENT_PATH, { computerId, code, after, ...action }).then(readExchange)
  const display = async (reply: Awaited<ReturnType<typeof exchange>>) => {
    attached = reply.attached
    if (!attached) throw new CliError("terminal_detached", "The computer terminal is no longer attached.")
    for (const chunk of reply.output) {
      if (stopping.signal.aborted) return
      if (chunk.seq <= after) continue
      displayed = true
      if (!output.write(chunk.data)) {
        const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        await once(output, "drain", { signal }).catch(() => {
          if (!stopping.signal.aborted) onError()
        })
      }
      after = chunk.seq
    }
  }

  try {
    input.setRawMode(true)
    input.setEncoding("utf8")
    input.on("data", onData).on("end", stop).on("close", stop).on("error", onError)
    output.on("error", onError)
    for (const signal of EXIT_SIGNALS) process.on(signal, stop)
    input.resume()

    const opened = await exchange({ action: "open", ...terminalSize(output) })
    if (opened.attached && !stopping.signal.aborted) io.err("Press Ctrl+] to detach.")
    await display(opened)
    while (!stopping.signal.aborted || pending) {
      const nextSize = terminalSize(output)
      if (!stopping.signal.aborted && (nextSize.cols !== size?.cols || nextSize.rows !== size?.rows)) {
        size = nextSize
        await display(await exchange({ action: "resize", ...size }))
        continue
      }
      if (pending) {
        let end = INPUT_LIMIT
        if (pending.length > end && /[\uD800-\uDBFF]/.test(pending.charAt(end - 1))) end--
        const data = pending.slice(0, end)
        pending = pending.slice(end)
        await display(await exchange({ action: "input", data }))
        continue
      }
      await io.sleep(POLL_MS)
      if (!stopping.signal.aborted && !pending) await display(await exchange())
    }
  } finally {
    for (const signal of EXIT_SIGNALS) process.off(signal, stop)
    input.off("data", onData).off("end", stop).off("close", stop).off("error", onError)
    output.off("error", onError)
    input.pause()
    if (!input.destroyed) input.setRawMode(wasRaw)
    if (displayed && !output.destroyed) output.write(RESTORE_TERMINAL)
  }

  if (attached) await exchange({ action: "detach" })
  if (localError) throw localError
}

export async function terminal(
  context: Context,
  streams: TerminalStreams = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const computerId = oneArg(context, "computer id")
  const { io } = context
  if (!io.interactive || context.json || context.flags.dryRun || !streams.input.isTTY || !streams.output.isTTY) {
    throw new CliError("interactive_required", "Open computer terminals from an interactive terminal without --json or --dry-run.")
  }

  let session: Session
  try {
    session = await resolveCommandSession(io, context.flags)
  } catch (error) {
    if (error instanceof CliError && error.code === "not_signed_in") throw requestFailure(401)
    throw error
  }
  if (session.auth.kind !== "token") {
    throw new CliError("member_session_required", "Unset OPENWORK_API_KEY and sign in with `openwork auth login` to open a computer terminal.")
  }
  session.baseUrl = terminalBaseUrl(session.baseUrl)
  if (session.requestedOrg) {
    const orgs = parseMyOrgs(await request(io, { ...session, orgId: null }, "/v1/me/orgs"))
    session.orgId = organizationByIdOrSlug(orgs, session, session.requestedOrg).id
  }

  const code = (await io.hidden("Terminal access code (hidden): ")).trim()
  if (!/^[0-9a-f]{32}$/.test(code)) throw new CliError("invalid_terminal_code", "Enter the 32-character access code shown on the sharing computer.")
  await view(io, session, computerId, code, streams)
}
