import { Plugin } from "@opencode/plugin"
import { z } from "zod"
import { backgroundHelp, backgroundShellCommand } from "../../../../packages/sandbox/src/shell.ts"
import { computerToolCallSchema } from "@openwork/types/den/computers"
import { describeNativeQuestionTool, isNativeQuestionTool } from "./questions.mjs"
import { createToolRegistry, registerRegistryTools } from "./tool-registry.mjs"
import { askBeforeScript, codeModeTool } from "./code-mode.mjs"
import { delegationOutput, isNativeDelegationTool } from "./delegation.mjs"

const descriptions = {
  shell: `Run a shell command in an absolute working folder shared by this chat's selected computer. ${backgroundHelp} For a public GitHub repo use git clone --depth 1 over HTTPS into a new directory, with timeoutMs 120000. On a minimal Alpine sandbox without Git, install it there with apk add --no-cache git ca-certificates first. Verify the checkout; never replace an existing directory.`,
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

const sharedPath = "/shared"

function computerCall(tool, input) {
  if (tool !== "shell") return { tool, input }
  const { background, command, ...options } = input
  return { tool, input: { ...options, command: background ? backgroundShellCommand(command) : command } }
}

function computerInput(name, wireInput) {
  let input
  if (name === "shell") {
    input = wireInput.extend({ cwd: wireInput.shape.cwd.default(sharedPath), background: z.boolean().optional() })
  } else if (name === "glob" || name === "grep") {
    input = wireInput.extend({ path: wireInput.shape.path.default(sharedPath) })
  } else {
    const { path } = wireInput.shape
    // Keep a JSON Schema object for the native tool while parsing to the wire shape.
    input = wireInput.extend({ path: path.optional(), filePath: path.optional() })
      .refine(({ path, filePath }) => (path ?? filePath) !== undefined &&
        (path === undefined || filePath === undefined || path === filePath),
        "Provide path or filePath; if both are supplied they must agree.")
      .overwrite(({ path, filePath, ...fields }) => ({ path: path ?? filePath, ...fields }))
  }
  return input.refine(value => computerToolCallSchema.safeParse(computerCall(name, value)).success,
    "Invalid Computer action or size.")
}

function computerDescriptors(bindings) {
  return computerToolCallSchema.options.map(({ shape }) => {
    const name = shape.tool.value
    const pathHelp = name === "shell" ? "cwd defaults to /shared. Use relative paths in commands."
      : name === "glob" || name === "grep" ? "path defaults to /shared."
      : "The shared folder is /shared. Provide path or filePath; if both are supplied they must agree."
    return {
      name,
      description: `${descriptions[name]} ${pathHelp}`,
      input: computerInput(name, shape.input),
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
        const call = computerCall(name, input)
        if (!bindings.runResult) return bindings.run(rootID, revision, call, signal, id)
        const { output, truncated, exitCode } = await bindings.runResult(rootID, revision, call, signal, id)
        return {
          content: [{ type: "text", text: output }],
          metadata: { sandbox: true, truncated, ...(exitCode === undefined ? {} : { exitCode }) },
        }
      },
    }
  })
}

const assertionKey = ({ sessionID, source, action, resources }) => JSON.stringify([sessionID, source?.messageID, source?.id, action, resources])

export function computerPlugin(bindings, runs, { descriptors = [], providers = [], resolveContext, assertApproval, audit, codeMode, delegation, inventory } = {}) {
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
      await ctx.permission.hook("evaluate", async event => {
        if (codeMode) askBeforeScript(event)
        if (event.effect !== "allow") return
        if (event.metadata?.openworkChatComputer === true || pending.has(assertionKey(event))) {
          event.effect = "ask"
        } else if (delegation && event.action === "subagent" && event.source?.type === "tool") {
          const rootID = await delegation.rootOf(event.sessionID)
          const mode = await bindings.approval(rootID)
          if (mode !== "auto") event.effect = mode === "ask" ? "ask" : "deny"
        }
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
          } else if (isNativeQuestionTool(tool)) {
            editor.update(tool.id, describeNativeQuestionTool)
          } else editor.remove(tool.id)
        }
        registerRegistryTools(editor, registry)
      })
      inventory?.(() => ctx.tool.list())
      return cleanup
    },
  })
}
