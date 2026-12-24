import { nameOpenWork } from "@openwork/agent-rules/instructions/engine-base-prompt"
import { Plugin } from "@opencode/plugin"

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
        nameOpenWork(event.system)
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
