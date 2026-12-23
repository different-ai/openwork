export const relayOrigin = "http://127.0.0.1:8789"

export function callbackHeaders(env, owner) {
  if (!/^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/.test(owner ?? "")) return null
  const base = URL.parse(env.OPENWORK_CHAT_DEN_URL ?? "")
  if (!base || !["http:", "https:"].includes(base.protocol) || base.hostname !== "127.0.0.1" || base.href !== `${base.origin}/`) return null
  const headers = { "x-openwork-chat-owner": owner }
  if (env.OPENWORK_CHAT_CELL_DIGEST && base.origin === relayOrigin && !env.OPENWORK_CHAT_DEN_TOKEN) {
    return { ...headers, "x-openwork-chat-relay": "1" }
  }
  const token = env.OPENWORK_CHAT_DEN_TOKEN
  return token && /^[!-~]+$/.test(token) ? { ...headers, authorization: `Bearer ${token}` } : null
}
