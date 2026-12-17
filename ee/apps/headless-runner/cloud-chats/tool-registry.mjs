import { fromJSONSchema } from "zod"
import { decideToolCall } from "@openwork/agent-rules/approvals/decide"
import { commandCaution } from "./caution.mjs"
import { isConnectorDiscovery } from "./connector-approval.mjs"

const effects = new Set(["read", "write", "external", "script", "delegation"])
const targets = new Set(["computer", "connector", "none"])
const origins = new Set(["model", "code", "child"])
const agents = new Set(["build", "plan"])
function permittedOrigin(tool, { origin, rootID, sessionID }) {
  if (origin === "model") return rootID === sessionID
  return (origin === "code" || origin === "child") && Array.isArray(tool.origins) && tool.origins.includes(origin) &&
    (rootID === sessionID || tool.origins.includes("child"))
}

function cloudDecision(tool, scope, approvalMode, caution = null) {
  return decideToolCall({
    agentMode: scope.agent,
    approvalMode,
    effect: isConnectorDiscovery(tool) ? "discovery" : tool.effect,
    origin: scope.origin,
    originAllowed: permittedOrigin(tool, scope),
    remembered: false,
    requireApproval: !!caution || tool.approval === "always",
  })
}

function freezeInput(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) freezeInput(item)
  }
  return value
}
const textResult = text => ({ content: [{ type: "text", text }] })

function boundedAgent(context) {
  const { agent, rootAgent, rootID, sessionID, origin } = context
  if (rootAgent !== undefined && !agents.has(rootAgent)) return
  if ((origin === "child" || rootID !== sessionID) && !agents.has(rootAgent)) return
  if (agent === "plan" || rootAgent === "plan") return "plan"
  if (agents.has(agent)) return agent
  if ((origin === "child" || origin === "code") && rootID !== sessionID) return rootAgent
}

function schemaFor(input) {
  if (typeof input?.safeParse === "function") return input
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Missing tool input schema.")
  return fromJSONSchema(input)
}

async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

function abortable(pending, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    Promise.resolve(pending).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
    if (signal.aborted) stop()
  })
}

export function createToolRegistry({ bindings, descriptors = [], providers = [], permission, resolveContext, onAdopt, audit } = {}) {
  const entries = new Map()
  const get = name => entries.get(name)?.schema ? entries.get(name).tool : undefined
  const list = context => Array.from(entries.values()).flatMap(({ tool, schema }) => {
    if (!schema) return []
    if (!context) return [tool]
    const rootID = context.rootID ?? context.sessionID
    const origin = context.origin ?? "model"
    const scope = { ...context, rootID, origin }
    const agent = boundedAgent(scope)
    if (cloudDecision(tool, { ...scope, agent }, "auto") === "refuse" ||
        (tool.available && tool.available({ ...scope, agent }) !== true)) return []
    return [tool]
  })

  async function run(name, rawInput, context) {
    const entry = entries.get(name)
    const tool = entry?.tool
    let origin = origins.has(context?.origin) ? context.origin : undefined
    let rootID
    let inputDigest
    let reason = "unknown_tool"
    const emit = async (decision, fields = {}) => {
      if (!audit) return
      try {
        await audit({ name: tool?.name ?? null, effect: effects.has(tool?.effect) ? tool.effect : null,
          origin: origin ?? null, sessionID: context?.sessionID, rootID, messageID: context?.messageID,
          callID: context?.callID, inputDigest, decision, ...fields })
      } catch {
        return
      }
    }
    let result
    try {
      if (!entry?.schema) throw new Error("That tool is not available in this chat.")
      reason = "invalid_input"
      const parsed = entry.schema.safeParse(structuredClone(rawInput))
      if (!parsed.success) throw new Error(tool.invalidInput ?? "The tool arguments do not match the required fields.")
      const call = freezeInput(parsed.data)
      if (audit) inputDigest = await digest(call)
      reason = "invalid_context"
      const { sessionID, messageID, callID, signal } = context ?? {}
      if (!origin || [sessionID, messageID, callID].some(id => typeof id !== "string" || !id) ||
          typeof signal?.throwIfAborted !== "function") throw new Error("Could not verify the tool's chat.")
      signal.throwIfAborted()
      const resolved = resolveContext ? await resolveContext({ ...context, origin }) : context
      rootID = resolved?.rootID ?? (origin === "model" && !resolveContext ? sessionID : undefined)
      if (origin === "model" && rootID && rootID !== sessionID) origin = "child"
      const scope = { sessionID, rootID, messageID, callID, agent: context.agent,
        rootAgent: resolved?.rootAgent, signal, origin }
      const agent = boundedAgent(scope)
      if (!rootID || !agent || (origin === "child" && rootID === sessionID)) throw new Error("Could not verify the tool's chat permissions.")
      const execution = { ...scope, agent,
        ...(origin !== "code" && context.nativeContext ? { nativeContext: context.nativeContext } : {}),
      }
      if (cloudDecision(tool, execution, "auto") === "refuse") {
        if (!permittedOrigin(tool, scope)) {
          reason = "origin_blocked"
          throw new Error("This tool can't run from here.")
        }
        reason = "agent_blocked"
        throw new Error(tool.planReadOnly ?? "Plan is read-only. Switch to Build to make changes or run commands.")
      }
      reason = "unavailable"
      if (tool.available && tool.available(execution) !== true) throw new Error("That tool is not available in this chat.")
      signal.throwIfAborted()
      reason = "approval_mode"
      const mode = await bindings.approval(rootID)
      if (mode !== "ask" && mode !== "auto") throw new Error("Could not verify the chat's approval mode.")
      reason = "target_unavailable"
      if (tool.target === "computer") {
        const { binding, adopted } = await bindings.target(rootID, signal)
        if (!binding?.computerId || !binding.revision) throw new Error("No computer selected for this chat.")
        execution.binding = Object.freeze({ ...binding })
        if (adopted) await onAdopt?.(rootID, execution.binding)
      }
      const caution = tool.target === "computer" && tool.permission === "shell" ? commandCaution(call?.command) : null
      execution.caution = caution
      reason = "missing_action"
      const action = await tool.describe(call, Object.freeze({ ...execution }))
      if (!Array.isArray(action?.resources) || !action.resources.length || action.resources.some(resource => typeof resource !== "string") ||
          !action.metadata || typeof action.metadata !== "object" || Array.isArray(action.metadata) ||
          typeof action.detail !== "string" || !action.detail.trim()) throw new Error("Could not describe the complete tool action.")
      const asks = cloudDecision(tool, execution, mode, caution) === "ask"
      if (asks) {
        reason = "action_too_long"
        if (action.detail.length >= 2_000 || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(action.detail.replace(/[\n\t]/g, ""))) {
          throw new Error(tool.oversizeAction ?? "This action is too long to show in full for approval. Use a shorter action.")
        }
        reason = "approval_denied"
        signal.throwIfAborted()
        await emit("asked")
        try {
          signal.throwIfAborted()
          const approval = await abortable(permission.assert({
            sessionID: rootID,
            agent,
            source: { type: "tool", messageID, id: callID },
            action: tool.permission,
            resources: action.resources,
            metadata: { ...action.metadata, description: action.detail,
              ...(sessionID !== rootID ? { openworkChildSessionID: sessionID } : {}),
            },
          }, { effect: tool.effect, signal }), signal)
          if (tool.effect === "external" && (typeof approval?.requestId !== "string" || !approval.requestId ||
              typeof approval.approvedAt !== "string" || !Number.isFinite(Date.parse(approval.approvedAt)) || approval.detail !== action.detail)) {
            throw new Error("This action has no verified one-time approval. It was not run.")
          }
          if (approval !== undefined) execution.approval = approval
          await emit("answered", { outcome: "approved" })
        } catch (error) {
          await emit("answered", { outcome: signal.aborted ? "aborted" : "denied" })
          throw error
        }
      } else {
        signal.throwIfAborted()
        await emit("allowed")
      }
      let currentAgent = agent
      if (resolveContext) {
        reason = "scope_changed"
        const current = await resolveContext({ ...context, origin })
        currentAgent = boundedAgent({ ...scope, rootAgent: current?.rootAgent })
        if (current?.rootID !== rootID || !currentAgent) {
          throw new Error("The chat's permissions changed. Request the tool again.")
        }
      }
      reason = "target_changed"
      if (execution.binding) {
        const current = await bindings.get(rootID)
        if (current?.revision !== execution.binding.revision || current?.computerId !== execution.binding.computerId) {
          throw new Error("The selected computer changed during approval. Request the tool again.")
        }
      }
      reason = "scope_changed"
      const dispatch = async () => {
        const currentMode = await bindings.approval(rootID)
        const currentDecision = cloudDecision(tool, { ...execution, agent: currentAgent }, currentMode, caution)
        if (currentDecision === "refuse" || (!asks && (currentDecision !== "run" || (origin !== "model" && currentMode !== mode)))) {
          throw new Error("The chat's permissions changed. Request the tool again.")
        }
        execution.agent = currentAgent
        signal.throwIfAborted()
        reason = "execute"
        return tool.execute(call, Object.freeze(execution))
      }
      if (bindings.withApprovalDispatch) result = await bindings.withApprovalDispatch(rootID, dispatch)
      else if (!bindings.setApproval) result = await dispatch()
      else throw new Error("Could not verify the chat's approval mode at dispatch.")
    } catch (error) {
      if (reason === "execute") {
        const unknown = error?.code === "computer_outcome_unknown" || error?.code === "outcome_unknown"
        await emit("executed", { outcome: unknown ? "unknown" : context.signal.aborted ? "aborted" : "failed" })
      } else {
        await emit("refused", { reason: context?.signal?.aborted ? "aborted" : reason })
      }
      throw error
    }
    await emit("executed", { outcome: "completed" })
    return result
  }

  const registry = Object.freeze({ list, get, has: name => entries.has(name), run })
  for (const provide of [() => descriptors, ...providers]) {
    const group = provide(registry)
    for (const descriptor of group) {
      const tool = Object.freeze({ ...descriptor,
        ...(Array.isArray(descriptor.origins) ? { origins: Object.freeze([...descriptor.origins]) } : {}),
      })
      if (typeof tool.name !== "string" || !tool.name || entries.has(tool.name)) throw new Error("Tool names must be unique.")
      let schema
      if (effects.has(tool.effect) && targets.has(tool.target) && typeof tool.permission === "string" && tool.permission &&
          typeof tool.describe === "function" && typeof tool.execute === "function" &&
          !(tool.target === "computer" && tool.permission === "shell" && tool.effect === "read")) {
        try { schema = schemaFor(tool.input) } catch { schema = undefined }
      }
      entries.set(tool.name, { tool, schema })
    }
  }
  return registry
}

export function registerRegistryTools(editor, registry) {
  for (const tool of registry.list()) {
    const input = typeof tool.input.toJSONSchema === "function"
      ? tool.input.toJSONSchema({ io: "input" }) : tool.input
    const { $schema, ...schema } = input
    editor.add({
      name: tool.name,
      description: tool.description,
      input: schema,
      options: { codemode: false, permission: tool.permission },
      async execute(raw, nativeContext) {
        const { sessionID, messageID, id, agent, signal } = nativeContext
        const origin = nativeContext.codemode === true ? "code" : "model"
        const result = await registry.run(tool.name, raw, { sessionID, messageID, callID: id, agent, signal, origin, nativeContext })
        return typeof result === "string" ? textResult(result) : result
      },
    })
  }
}
