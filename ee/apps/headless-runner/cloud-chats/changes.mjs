import { Plugin } from "@opencode/plugin"
import { callbackHeaders } from "./den-callback.mjs"

const updates = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "permission.asked", "form.created"])

export function chatChangePlugin(env, owner) {
  return Plugin.define({
    id: "openwork-chat-changes",
    async setup(ctx) {
      const headers = callbackHeaders(env, owner)
      if (!headers || !ctx.event?.subscribe) return
      const controller = new AbortController()
      const stream = ctx.event.subscribe({ types: [...updates], signal: controller.signal })
      const endpoint = new URL("/v1/internal/cloud-chats/changed", env.OPENWORK_CHAT_DEN_URL)
      async function listen() {
        for await (const event of stream) {
          if (!updates.has(event.type)) continue
          const sessionId = event.data?.sessionID
          if (typeof sessionId !== "string" || !/^ses_[a-zA-Z0-9]{1,236}$/.test(sessionId)) continue
          const response = await fetch(endpoint, {
            method: "POST", redirect: "manual", headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ sessionId }), signal: AbortSignal.timeout(3000),
          }).catch(() => null)
          await response?.body?.cancel().catch(() => {})
        }
      }
      void listen().catch(() => {})
      return () => controller.abort()
    },
  })
}
