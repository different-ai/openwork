import { Plugin } from "@opencode/plugin"
import { computerToolCallSchema } from "@openwork/types/den/computers"
import { callCaution } from "./caution.mjs"
import { isNativeQuestionTool } from "./questions.mjs"
import { delegationOutput, isNativeDelegationTool } from "./delegation.mjs"

const descriptions = {
  shell: "Run a shell command in an absolute working folder shared by this chat's selected computer.",
  read: "Read text at an absolute path shared by this chat's selected computer. Offset is one-based.",
  write: "Replace or create a text file at an absolute writable path shared by this chat's selected computer.",
  edit: "Replace exact text at an absolute writable path shared by this chat's selected computer.",
  glob: "Find paths matching a glob in an absolute folder shared by this chat's selected computer.",
  grep: "Search text in an absolute folder shared by this chat's selected computer.",
}

const inputs = computerToolCallSchema.options.map(({ shape }) => {
  const { $schema, ...input } = shape.input.toJSONSchema({ io: "input" })
  return [shape.tool.value, input]
})

async function computerCallID({ sessionID, messageID, id }) {
  const key = new TextEncoder().encode(JSON.stringify([sessionID, messageID, id]))
  const digest = await crypto.subtle.digest("SHA-256", key)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function computerPlugin(bindings, runs, delegation) {
  return Plugin.define({
    id: "openwork-chat-computer",
    async setup(ctx) {
      const cleanup = delegation.connect(ctx)
      await ctx.tool.hook("execute.before", event => delegation.checkTool(event))
      await ctx.session.hook("prompt", event => delegation.acceptPrompt(event))
      await ctx.session.hook("experimental.model.resolve", event => delegation.checkModel(event))
      // OpenCode synthesizes Code Mode after the tool editor has run, even
      // with no Code Mode tools. A static deny also disables its execution path.
      await ctx.agent?.transform(editor => {
        for (const { id } of editor.list()) editor.update(id, agent => {
          agent.permissions.push({ action: "execute", resource: "*", effect: "deny" })
          if (id === "general") agent.permissions.push({ action: "subagent", resource: "general", effect: "allow" })
        })
      })
      await ctx.session.hook("context", event => {
        for (const message of event.messages) {
          const text = message.metadata?.openworkPromptContext
          if (message.role !== "user" || typeof text !== "string" || !Array.isArray(message.content)) continue
          message.content = [...message.content, { type: "text", text }]
        }
      })
      await ctx.permission.hook("evaluate", (event) => {
        if (event.metadata?.openworkChatComputer === true && event.effect === "allow") event.effect = "ask"
      })
      await ctx.tool.transform((editor) => {
        for (const tool of editor.list()) {
          if (isNativeDelegationTool(tool)) {
            editor.update(tool.id, item => {
              item.description += " In Cloud chats, use the general agent with the current model. Start a new task rather than passing a session ID."
              item.output = delegationOutput
              item.execute = delegation.wrap(item.execute)
            })
          } else if (!isNativeQuestionTool(tool)) editor.remove(tool.id)
        }
        for (const [name, input] of inputs) {
          const action = name === "write" ? "edit" : name
          editor.add({
            name,
            description: `${descriptions[name]} The shared folder is /shared. For shell, set cwd to /shared and use relative paths in commands.`,
            input,
            options: { codemode: false, permission: action },
            async execute(raw, context) {
              const parsed = computerToolCallSchema.safeParse({ tool: name, input: raw })
              if (!parsed.success) throw new Error("Invalid computer tool arguments. Use the tool's declared fields and absolute shared paths.")
              const call = parsed.data
              const { sessionID, messageID, agent, id, signal } = context
              const { rootID, readOnly } = await delegation.executionContext(sessionID, { agent, signal })
              if (readOnly && !["read", "glob", "grep"].includes(call.tool)) {
                throw new Error("Plan is read-only. Switch to Build to make changes or run commands.")
              }
              signal.throwIfAborted()

              const { binding, adopted } = await bindings.target(rootID, signal)
              const { computerId, revision, label } = binding
              if (adopted && computerId) await runs?.assign(rootID, binding)
              if (!computerId || !revision) throw new Error("No computer selected for this chat.")
              const path = call.tool === "shell" ? call.input.cwd : call.input.path
              const computer = typeof label === "string" && label.trim() ? label : computerId
              const caution = callCaution(call)
              if (caution || await bindings.approval(rootID) === "ask") {
                const description = `Computer action: ${JSON.stringify({ computer, call })}`
                if (description.length >= 2_000) {
                  throw new Error("This Computer action is too long to show in full for approval. Use a shorter action.")
                }
                signal.throwIfAborted()
                await ctx.permission.assert({
                  sessionID,
                  agent,
                  source: { type: "tool", messageID, id },
                  action,
                  resources: [call.tool === "shell" ? call.input.command : path],
                  metadata: { openworkChatComputer: true, computerId, computer, path, description,
                    ...(call.tool === "shell" ? { command: call.input.command } : {}),
                    ...(caution ? { caution } : {}),
                  },
                })
              }
              signal.throwIfAborted()
              const callId = await computerCallID({ sessionID, messageID, id })
              if (sessionID !== rootID) await delegation.executionContext(sessionID, { agent, signal })
              const current = await bindings.get(rootID)
              if (current.revision !== revision || current.computerId !== computerId) {
                throw new Error("The selected computer changed during approval. Request the tool again.")
              }
              signal.throwIfAborted()
              const text = await bindings.run(rootID, revision, call, signal, callId)
              return { content: [{ type: "text", text }] }
            },
          })
        }
      })
      return cleanup
    },
  })
}
