import { validTeamsServiceUrl } from "./auth.js"
import type { TeamsConfig } from "./config.js"
import type { TeamsTurn } from "./protocol.js"

const REQUEST_TIMEOUT_MS = 10_000
const MAX_BODY_BYTES = 64 * 1024
const TOKEN_REFRESH_MARGIN_MS = 60_000

function pathSegment(id: string): string {
  if (!id || id === "." || id === "..") throw new Error("Invalid Teams routing ID.")
  return encodeURIComponent(id)
}

function activityUrl(turn: TeamsTurn, activityId: string): string {
  if (!validTeamsServiceUrl(turn.serviceUrl)) throw new Error("Invalid Teams service URL.")
  const url = new URL(turn.serviceUrl)
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/v3/conversations/${pathSegment(turn.conversationId)}/activities/${pathSegment(activityId)}`
  return url.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function asRecord(value: unknown) {
  return isRecord(value) ? value : undefined
}

async function readResponse(response: Response): Promise<Record<string, unknown> | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return asRecord(JSON.parse(text + decoder.decode()))
      bytes += value.byteLength
      if (bytes > MAX_BODY_BYTES) return undefined
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    return undefined
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function discardResponse(response: Response): void {
  void response.body?.cancel().catch(() => {})
}

export function createTeamsTransport(config: TeamsConfig, fetcher: typeof fetch = fetch) {
  let cachedToken: { value: string; refreshAt: number } | undefined
  let pendingToken: Promise<string> | undefined

  async function request(url: string, init: RequestInit, operation: string): Promise<Response> {
    let response: Response
    try {
      response = await fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new Error(`Teams ${operation} request failed.`)
    }
    if (!response.ok || response.redirected) {
      discardResponse(response)
      throw new Error(`Teams ${operation} request failed (HTTP ${response.status}).`)
    }
    return response
  }

  async function requestToken(): Promise<string> {
    const requestedAt = Date.now()
    const response = await request(`https://login.microsoftonline.com/${pathSegment(config.tenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: config.appId,
        client_secret: config.appSecret,
        scope: "https://api.botframework.com/.default",
      }),
    }, "token")
    const body = await readResponse(response)
    const token = body?.access_token
    if (typeof token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
      throw new Error("Teams token response did not contain a valid access token.")
    }
    const expiresIn = body?.expires_in
    if (typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0) {
      cachedToken = { value: token, refreshAt: requestedAt + expiresIn * 1000 - TOKEN_REFRESH_MARGIN_MS }
    }
    return token
  }

  function accessToken(): Promise<string> {
    if (cachedToken && Date.now() < cachedToken.refreshAt) return Promise.resolve(cachedToken.value)
    pendingToken ??= requestToken().finally(() => { pendingToken = undefined })
    return pendingToken
  }

  async function deliver(url: string, method: "POST" | "PUT", turn: TeamsTurn, activity: Record<string, unknown>): Promise<Response> {
    const body = JSON.stringify({
      type: "message",
      channelId: "msteams",
      ...activity,
      from: { ...asRecord(activity.from), id: `28:${config.appId}` },
      conversation: { ...asRecord(activity.conversation), id: turn.conversationId },
    })
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error("Teams activity is too large.")
    const token = await accessToken()
    return request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
    }, "delivery")
  }

  return {
    async reply(turn: TeamsTurn, activity: Record<string, unknown>): Promise<string> {
      const replyToId = turn.personal ? turn.id : turn.rootId
      const response = await deliver(activityUrl(turn, replyToId), "POST", turn, { ...activity, replyToId })
      const id = (await readResponse(response))?.id
      if (typeof id !== "string" || !id.trim()) throw new Error("Teams reply response did not contain an activity ID.")
      return id
    },
    async update(turn: TeamsTurn, activityId: string, activity: Record<string, unknown>): Promise<void> {
      const response = await deliver(activityUrl(turn, activityId), "PUT", turn, { ...activity, id: activityId })
      discardResponse(response)
    },
  }
}
