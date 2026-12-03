export type SlackDelivery = "delivered" | "permanent" | "transient" | "uncertain"

type SlackTransport = { webhookUrl: string; fetch?: typeof fetch; timeoutMs?: number }
type SlackBlock = Record<string, unknown>

export function escapeSlack(value: string) {
  return value.replace(/\s+/gu, " ").replace(/@(?=channel\b|here\b|everyone\b)/giu, "@​")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function normalizeSlackWebhookUrl(value: string) {
  const url = URL.parse(value.trim())
  if (url?.origin !== "https://hooks.slack.com" || url.username || url.password || url.search || url.hash) return null
  return url.href
}

export function slackPayload(text: string) {
  return { text, mrkdwn: false, link_names: 0, parse: "none", unfurl_links: false, unfurl_media: false }
}

function isPreConnectError(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return false
  return ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].some((code) => code === cause.code)
}

export async function postToSlack(options: SlackTransport, payload: ReturnType<typeof slackPayload> & { blocks?: SlackBlock[] }): Promise<SlackDelivery> {
  const send = options.fetch ?? fetch
  const signal = AbortSignal.timeout(options.timeoutMs ?? 5_000)
  let response: Response
  try {
    response = await send(options.webhookUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(payload), signal, redirect: "manual",
    })
  } catch (error) {
    return !signal.aborted && isPreConnectError(error) ? "transient" : "uncertain"
  }
  void response.body?.cancel().catch(() => {})
  if (response.ok) return "delivered"
  if (response.status === 429 || response.status >= 500) return "transient"
  return "permanent"
}
