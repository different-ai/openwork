import { Plugin } from "@opencode/plugin"

// Keep this prefix substitution in sync with the Desktop engine-base-prompt plugin.
const ENGINE_IDENTITY = "You are an AI agent running in OpenCode, a coding agent harness."
const OPENWORK_HOST = "You are an AI agent running in OpenWork, an app for everyday work built on the OpenCode engine."

function serverContext(message) {
  const metadata = message?.metadata
  if (!metadata || !Object.hasOwn(metadata, "openworkServerContext")) return
  const text = metadata.openworkServerContext
  return typeof text === "string" && text.trim() ? text : undefined
}

export function durableContextPlugin() {
  return Plugin.define({
    id: "openwork-chat-durable-context",
    async setup(ctx) {
      const registration = await ctx.session.hook("context", async (event) => {
        const [first] = event.system
        if (typeof first?.text === "string" && first.text.startsWith(ENGINE_IDENTITY)) {
          first.text = `${OPENWORK_HOST}${first.text.slice(ENGINE_IDENTITY.length)}`
        }
        if (!event.messages.some((message) => message.role === "user" && serverContext(message))) return

        // The model-facing role "user" can also mean a skill, synthetic message, or checkpoint.
        // Use the actual user message in this session, and only if it is in this request.
        const messages = await ctx.session.context({ sessionID: event.sessionID })
        const user = messages.findLast((message) => message.type === "user")
        const text = serverContext(user)
        if (!text || !event.messages.some((message) => message.role === "user" && message.id === user.id && serverContext(message) === text)) return

        event.system.push({ type: "text", text })
      })
      return () => registration.dispose()
    },
  })
}
