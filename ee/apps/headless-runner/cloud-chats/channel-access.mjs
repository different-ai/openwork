import { callbackHeaders } from "./den-callback.mjs"

export async function channelAccess(env, owner, grant, fetcher = globalThis.fetch) {
  try {
    const headers = callbackHeaders(env, owner)
    if (!headers) return false
    const endpoint = new URL("/v1/internal/cloud-chats/channel-access", env.OPENWORK_CHAT_DEN_URL).href
    const signal = AbortSignal.timeout(8_000)
    const response = await fetcher(endpoint, {
      method: "POST", redirect: "manual", signal,
      headers: { ...headers, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(grant),
    })
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
    if (response.status !== 200 || response.redirected || signal.aborted || type !== "application/json") {
      void response.body?.cancel().catch(() => {})
      return false
    }
    const result = await response.json()
    return !signal.aborted && result?.allowed === true && Object.keys(result).length === 1
  } catch {
    return false
  }
}
