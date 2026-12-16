import { Plugin } from "@opencode/plugin"
import { computerToolCallSchema } from "@openwork/types/den/computers"
import { isNativeQuestionTool } from "./questions.mjs"
import { createToolRegistry, registerRegistryTools } from "./tool-registry.mjs"
import { askBeforeScript, codeModeTool } from "./code-mode.mjs"
import { delegationOutput, isNativeDelegationTool } from "./delegation.mjs"

const descriptions = {
  shell: "Run a shell command in an absolute working folder shared by this chat's selected computer. For a public GitHub repo use git clone --depth 1 over HTTPS into a new directory, with timeoutMs 120000. On a minimal Alpine sandbox without Git, install it there with apk add --no-cache git ca-certificates first. Verify the checkout; never replace an existing directory.",
  read: "Read text at an absolute path shared by this chat's selected computer. Offset is one-based.",
  write: "Replace or create a text file at an absolute writable path shared by this chat's selected computer.",
  edit: "Replace exact text at an absolute writable path shared by this chat's selected computer.",
  glob: "Find paths matching a glob in an absolute folder shared by this chat's selected computer.",
  grep: "Search text in an absolute folder shared by this chat's selected computer.",
}

async function nativeToolContext(session, context, inheritedContext) {
  const { signal } = context
  let sessionID = context.sessionID
  const seen = new Set()
  let plan = false
  while (!seen.has(sessionID)) {
    seen.add(sessionID)
    const info = await session.get({ sessionID }, { signal })
    if (info.id !== sessionID) break
    plan ||= info.agent === "plan"
    if (!info.parentID) {
      if (context.rootID && context.rootID !== sessionID) break
      if (context.sessionID === sessionID) return { rootID: sessionID, rootAgent: plan ? "plan" : info.agent }
      const inherited = await inheritedContext?.(context)
      if (inherited?.rootID !== sessionID || !["build", "plan"].includes(inherited.rootAgent)) break
      return { rootID: sessionID, rootAgent: plan ? "plan" : inherited.rootAgent }
    }
    sessionID = info.parentID
  }
  throw new Error("Could not resolve the chat's computer binding.")
}

async function computerCallID({ sessionID, messageID, callID }) {
  const key = new TextEncoder().encode(JSON.stringify([sessionID, messageID, callID]))
  const digest = await crypto.subtle.digest("SHA-256", key)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function computerDescriptors(bindings) {
  return computerToolCallSchema.options.map(({ shape }) => {
    const name = shape.tool.value
    const input = shape.input.superRefine((value, context) => {
      if (!computerToolCallSchema.safeParse({ tool: name, input: value }).success) {
        context.addIssue({ code: "custom", message: "Computer action is too large." })
      }
    })
    return {
      name,
      description: `${descriptions[name]} The shared folder is /shared. For shell, set cwd to /shared and use relative paths in commands.`,
      input,
      invalidInput: "Invalid computer tool arguments. Use the tool's declared fields and absolute shared paths.",
      permission: name === "write" ? "edit" : name,
      effect: ["read", "glob", "grep"].includes(name) ? "read" : "write",
      target: "computer",
      origins: ["code", "child"],
      oversizeAction: "This Computer action is too long to show in full for approval. Use a shorter action.",
      describe(input, { binding: { computerId, label }, caution }) {
        const path = name === "shell" ? input.cwd : input.path
        const computer = typeof label === "string" && label.trim() ? label : computerId
        const serialized = JSON.stringify({ computer, call: { tool: name, input } })
          .replace(/[\p{Cf}\u2028\u2029]/gu, char => char.split("")
            .map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""))
        const detail = `Computer action: ${serialized}`
        return {
          resources: [name === "shell" ? input.command : path],
          metadata: { openworkChatComputer: true, computerId, computer, path, description: detail,
            ...(name === "shell" ? { command: input.command } : {}), ...(caution ? { caution } : {}),
          },
          detail,
        }
      },
      async execute(input, context) {
        const { rootID, binding: { revision }, signal } = context
        const id = await computerCallID(context)
        signal.throwIfAborted()
        return bindings.run(rootID, revision, { tool: name, input }, signal, id)
      },
    }
  })
}

const assertionKey = ({ sessionID, source, action, resources }) => JSON.stringify([sessionID, source?.messageID, source?.id, action, resources])

export function computerPlugin(bindings, runs, { descriptors = [], providers = [], resolveContext, assertApproval, audit, codeMode, delegation } = {}) {
  const inherited = resolveContext ?? (delegation
    ? context => delegation.executionContext(context.sessionID, { agent: context.agent, signal: context.signal })
    : undefined)
  return Plugin.define({
    id: "openwork-chat-computer",
    async setup(ctx) {
      const cleanup = delegation?.connect(ctx)
      if (delegation) {
        await ctx.tool.hook("execute.before", event => delegation.checkTool(event))
        await ctx.session.hook("prompt", event => delegation.acceptPrompt(event))
        await ctx.session.hook("experimental.model.resolve", event => delegation.checkModel(event))
      }
      const pending = new Map()
      const configureRegistry = nativeTools => createToolRegistry({
        bindings,
        descriptors: [...computerDescriptors(bindings), ...descriptors],
        providers: [
          ...providers.map(provider => registry => provider(registry, { ctx, nativeTools })),
          registry => {
            const script = codeModeTool({ ...codeMode, registry })
            return script ? [script] : []
          },
        ],
        resolveContext: context => nativeToolContext(ctx.session, context, inherited),
        onAdopt: (rootID, binding) => runs?.assign(rootID, binding),
        audit,
        permission: {
          async assert(request, context) {
            const key = assertionKey(request)
            pending.set(key, (pending.get(key) ?? 0) + 1)
            try {
              if (context.effect === "external") {
                if (!assertApproval) throw new Error("This action needs a verified one-time approval. It was not run.")
                return await assertApproval(ctx, request, context)
              }
              return await ctx.permission.assert(request)
            } finally {
              const count = pending.get(key)
              if (count > 1) pending.set(key, count - 1)
              else pending.delete(key)
            }
          },
        },
      })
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
      await ctx.permission.hook("evaluate", event => {
        if (codeMode) askBeforeScript(event)
        if (event.effect === "allow" && (event.metadata?.openworkChatComputer === true || pending.has(assertionKey(event)))) event.effect = "ask"
      })
      await ctx.tool.transform(editor => {
        const nativeTools = editor.list()
        const registry = configureRegistry(nativeTools)
        for (const tool of nativeTools) {
          if (delegation && isNativeDelegationTool(tool)) {
            editor.update(tool.id, item => {
              item.description += " In Cloud chats, use the general agent with the current model. Start a new task rather than passing a session ID."
              item.output = delegationOutput
              item.execute = delegation.wrap(item.execute)
            })
          } else if (!isNativeQuestionTool(tool)) editor.remove(tool.id)
        }
        registerRegistryTools(editor, registry)
      })
      return cleanup
    },
  })
}
