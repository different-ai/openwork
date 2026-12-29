import type { Session } from "./config.ts"
import { CliError, type Io } from "./io.ts"
import { field, items, optionalText, text } from "./json.ts"

function describeFailure(status: number, body: unknown): string {
  const issues = items(body, "details").map((issue) => {
    const where = items(issue, "path").join(".")
    return where ? `${where}: ${text(issue, "message")}` : text(issue, "message")
  }).filter((issue) => issue !== "")
  const summary = optionalText(body, "message")
    ?? (issues.length ? "The request was not valid." : `The API answered ${status}${optionalText(body, "error") ? `: ${text(body, "error")}` : ""}.`)
  const billingUrl = optionalText(body, "billingUrl")
  return [summary, ...issues, ...(billingUrl ? [`Start billing: ${billingUrl}`] : [])].join("\n")
}

export class ApiError extends CliError {
  readonly status: number

  constructor(status: number, body: unknown) {
    super(optionalText(body, "error") ?? `http_${status}`, describeFailure(status, body), body)
    this.status = status
  }

  get needsRecentSignIn(): boolean {
    return this.status === 403 && field(this.details, "reason") === "fresh_auth_required"
  }
}

export type RequestOptions = { method?: string; body?: unknown; headers?: Record<string, string> }
export type RawResponse = { status: number; body: unknown; text: string; headers: Headers }

const REQUEST_TIMEOUT_MS = 60_000

/** One HTTP call. An error status is returned, not thrown; the caller decides what it means. */
export async function rawRequest(io: Io, baseUrl: string, path: string, options: RequestOptions = {}): Promise<RawResponse> {
  let response: Response
  try {
    response = await io.fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: { "content-type": "application/json", origin: baseUrl, ...options.headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "no answer within a minute" : error instanceof Error ? error.message : String(error)
    throw new CliError("network_error", `Could not reach ${baseUrl}: ${reason}`)
  }
  const answer = await response.text()
  let body: unknown = null
  if (answer) {
    try {
      body = JSON.parse(answer)
    } catch {
      body = { message: answer.slice(0, 500) }
    }
  }
  return { status: response.status, body, text: answer, headers: response.headers }
}

export function authHeaders(session: Session): Record<string, string> {
  return {
    ...(session.auth.kind === "apiKey" ? { "x-api-key": session.auth.value } : { authorization: `Bearer ${session.auth.value}` }),
    ...(session.orgId ? { "x-openwork-org-id": session.orgId } : {}),
  }
}

function rejectedCredential(session: Session): string {
  if (session.source === "desktop") return "Desktop sign-in expired. Sign in to Desktop or run `openwork auth login --force`."
  if (session.source === "profile") return "Your sign-in is no longer valid. Run `openwork auth login`."
  if (session.source === "openwork-bootstrap") return "The sign-in saved by `openwork-bootstrap login` is no longer valid. Run `openwork auth login`."
  return `${session.source} was rejected. Check its value.`
}

async function send(io: Io, session: Session, method: string, path: string, body?: unknown): Promise<RawResponse> {
  const headers = authHeaders(session)
  if (method === "GET" && path.endsWith("/routines")) headers["x-openwork-automation-schedule-kinds"] = "once,daily,weekly,interval,calendar,event"
  const response = await rawRequest(io, session.baseUrl, path, { method, body, headers })
  if (response.status === 401) throw new CliError("not_signed_in", rejectedCredential(session), response.body)
  if (response.status >= 400) throw new ApiError(response.status, response.body)
  return response
}

export async function api(io: Io, session: Session, method: string, path: string, body?: unknown): Promise<unknown> {
  return (await send(io, session, method, path, body)).body
}

/** A signed-in download whose body is not JSON, such as an audit export page. */
export async function apiText(io: Io, session: Session, path: string): Promise<{ text: string; headers: Headers }> {
  const response = await send(io, session, "GET", path)
  return { text: response.text, headers: response.headers }
}

const BINARY_TIMEOUT_MS = 300_000

async function parseErrorBody(response: Response): Promise<unknown> {
  const answer = await response.text()
  if (!answer) return null
  try {
    return JSON.parse(answer)
  } catch {
    return { message: answer.slice(0, 500) }
  }
}

/** A signed-in download that may return JSON or binary bytes (such as a config .zip archive). */
export async function apiBinary(
  io: Io,
  session: Session,
  path: string,
  options: { accept?: string } = {},
): Promise<{ bytes: Uint8Array; contentType: string; headers: Headers }> {
  let response: Response
  try {
    response = await io.fetch(`${session.baseUrl}${path}`, {
      method: "GET",
      headers: {
        origin: session.baseUrl,
        ...(options.accept ? { accept: options.accept } : {}),
        ...authHeaders(session),
      },
      signal: AbortSignal.timeout(BINARY_TIMEOUT_MS),
    })
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "request timed out" : error instanceof Error ? error.message : String(error)
    throw new CliError("network_error", `Could not reach ${session.baseUrl}: ${reason}`)
  }
  if (response.status === 401) throw new CliError("not_signed_in", rejectedCredential(session), await parseErrorBody(response))
  if (response.status >= 400) throw new ApiError(response.status, await parseErrorBody(response))
  const bytes = new Uint8Array(await response.arrayBuffer())
  return { bytes, contentType: (response.headers.get("content-type") ?? "").toLowerCase(), headers: response.headers }
}

/** Uploads raw bytes (application/octet-stream) to an authenticated endpoint. */
export async function apiPutBinary(io: Io, session: Session, path: string, bytes: Uint8Array): Promise<unknown> {
  let response: Response
  try {
    response = await io.fetch(`${session.baseUrl}${path}`, {
      method: "PUT",
      headers: {
        "content-type": "application/octet-stream",
        origin: session.baseUrl,
        ...authHeaders(session),
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(BINARY_TIMEOUT_MS),
    })
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "request timed out" : error instanceof Error ? error.message : String(error)
    throw new CliError("network_error", `Could not reach ${session.baseUrl}: ${reason}`)
  }
  const body = await parseErrorBody(response)
  if (response.status === 401) throw new CliError("not_signed_in", rejectedCredential(session), body)
  if (response.status >= 400) throw new ApiError(response.status, body)
  return body
}
