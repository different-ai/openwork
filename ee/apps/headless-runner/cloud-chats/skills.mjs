import { Plugin } from "@opencode/plugin"
import { librarySkillTools } from "@openwork/agent-rules/plugins/library-skills"
import { cloudAgentHost } from "./agent-host.mjs"
import { callbackHeaders } from "./den-callback.mjs"

const permission = "openwork.cloud.library.read"

export function skillPlugin(env, owner, dependencies = {}) {
  const deps = typeof dependencies === "function" ? { fetcher: dependencies } : dependencies
  return Plugin.define({
    id: "openwork-chat-skills",
    async setup(ctx) {
      if (!callbackHeaders(env, owner)) return
      const { list, read } = librarySkillTools(cloudAgentHost(env, owner, { fetcher: deps.fetcher }))
      const { parse, execute, ...tool } = read
      if (typeof deps.approvalMode === "function") await ctx.permission.hook("evaluate", event => {
        if (event.action === permission && event.effect === "allow" && event.metadata?.openworkLibraryAsk === true) event.effect = "ask"
      })
      await ctx.tool.transform(editor => {
        editor.add({ ...list, options: { codemode: false }, execute: (raw, { signal }) => list.execute(raw, signal) })
        editor.add({ ...tool, options: { codemode: false }, async execute(raw, context) {
          const input = parse(raw)
          const { sessionID, agent, messageID, id, signal } = context
          signal.throwIfAborted()
          if (typeof deps.approvalMode !== "function") throw new Error("Could not verify the chat's Library approval mode.")
          const mode = await deps.approvalMode(context)
          signal.throwIfAborted()
          if (mode !== "auto" && mode !== "ask") throw new Error("Could not verify the chat's Library approval mode.")
          if (mode === "ask") {
            if (!sessionID || !messageID || !id) throw new Error("Could not ask for approval to read this Library skill.")
            const description = `Read Library skill ${JSON.stringify(input.name)}${input.file === undefined ? "" : `, supporting file ${JSON.stringify(input.file)}`}`
            await ctx.permission.assert({ sessionID, agent, source: { type: "tool", messageID, id },
              action: permission, resources: [description], metadata: { description, openworkLibraryAsk: true } })
            signal.throwIfAborted()
          }
          return execute(input, signal)
        } })
      })
    },
  })
}
