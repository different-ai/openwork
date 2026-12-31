import { anthropicSafeToolSchema } from "@openwork/agent-rules/models/anthropic-tool-schema"
import { providerSchemaProblems } from "@openwork/agent-rules/models/provider-safe-tool-schema"
import { fromJSONSchema } from "zod"
import { cloudAgentHost } from "./agent-host.mjs"
import { assertConnectorApproval } from "./connector-approval.mjs"
import { callbackHeaders } from "./den-callback.mjs"

export const agentToolPermission = "openwork.cloud.agent_tool"
const namePattern = /^[a-z][a-z0-9_]{0,63}$/
const versionPattern = /^sha256:[a-f0-9]{64}$/
const reservedNames = new Set(["execute", "cloud_skill_list", "cloud_skill_get", ...Object.getOwnPropertyNames(Object.prototype)])
const snapshotLimit = 512 * 1024
const maxText = 48_000
const maxError = 4_000
const appKey = "openwork/mcpApp"
const unavailable = "OpenWork tools are temporarily unavailable."
const unknownOutcome = "Could not confirm whether OpenWork made this change. Check OpenWork before proceeding. Do not retry this action."
const conflict = "This OpenWork call ID already belongs to another action. Do not retry."
const unverifiedApproval = "This OpenWork action has no verified one-time approval. It was not run. Do not retry."
const encoder = new TextEncoder()
const record = value => value !== null && typeof value === "object" && !Array.isArray(value)
const nonempty = value => typeof value === "string" && value.trim() !== ""

function checkedManifest(value) {
  if (!record(value) || typeof value.version !== "string" || !versionPattern.test(value.version) ||
      !Array.isArray(value.tools) || value.tools.length > 24) return null
  const seen = new Set(reservedNames)
  const tools = []
  for (const entry of value.tools) {
    if (!record(entry)) continue
    const { name, title, description, inputSchema, effect } = entry
    if (typeof name !== "string" || !namePattern.test(name) || seen.has(name) ||
        !nonempty(title) || !nonempty(description) || !record(inputSchema) ||
        (effect !== "read" && effect !== "write")) continue
    try {
      const safeSchema = anthropicSafeToolSchema(inputSchema)
      if (providerSchemaProblems(safeSchema).length) continue
      fromJSONSchema(safeSchema)
      seen.add(name)
      tools.push({ name, title, description, inputSchema: safeSchema, effect })
    } catch {
      continue
    }
  }
  return { version: value.version, tools }
}

async function boundedJson(body, maxBytes) {
  const reader = body?.getReader()
  if (!reader) throw new Error("Missing reply")
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let bytes = 0
  let text = ""
  let complete = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error("Reply too large")
      text += decoder.decode(value, { stream: true })
    }
    complete = true
    return JSON.parse(text + decoder.decode())
  } finally {
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function withDeadline(request, timeout, signal) {
  const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
  let abort
  try {
    return await Promise.race([request(deadline), new Promise((_, reject) => {
      abort = () => reject(deadline.reason)
      deadline.addEventListener("abort", abort, { once: true })
      if (deadline.aborted) abort()
    })])
  } catch {
    return null
  } finally {
    if (abort) deadline.removeEventListener("abort", abort)
  }
}

function checkedLaunch(launch) {
  if (!record(launch) || !nonempty(launch.connectionId) || launch.toolName !== "open_app" ||
      !nonempty(launch.resourceUri) || !launch.resourceUri.startsWith("ui://") ||
      !record(launch.arguments) || !record(launch.arguments.input)) return undefined
  const { connectionId, toolName, resourceUri, arguments: { input } } = launch
  return { connectionId, toolName, resourceUri, arguments: { input } }
}

function callOutcome(result) {
  const data = result?.data
  if (result?.status === 200 && record(data) && typeof data.text === "string" &&
      (data.isError === undefined || typeof data.isError === "boolean") &&
      (data.truncated === undefined || typeof data.truncated === "boolean")) {
    if (data.isError) return { state: "failed", message: data.text.slice(0, maxError) || "The OpenWork tool reported an error." }
    if (data.text.length > maxText) return { state: "unknown" }
    const launch = checkedLaunch(data.meta?.[appKey])
    return { state: "done", output: { content: [{ type: "text", text: data.text }],
      ...(launch || data.truncated ? { metadata: { ...(launch ? { [appKey]: launch } : {}), ...(data.truncated ? { truncated: true } : {}) } } : {}),
    } }
  }
  let message
  if (result?.status === 403) {
    const detail = nonempty(data?.message) ? data.message.slice(0, maxError) : undefined
    if (data?.error === "tool_not_available") message = detail ?? "That OpenWork tool is not available."
    if (data?.error === "plan_read_only") message = "Plan is read-only. Switch to Build to make changes."
    if (data?.error === "not_allowed") message = detail ?? "You do not have access to this OpenWork action."
    if (data?.error === "needs_approval") message = unverifiedApproval
  }
  if (result?.status === 400 && data?.error === "invalid_agent_tool_request") message = "Invalid OpenWork tool arguments."
  if (result?.status === 409 && data?.error === "idempotency_conflict") message = conflict
  return message ? { state: "failed", message } : { state: "unknown" }
}

function outcomeResult(receipt, hash) {
  if (receipt.hash !== hash) throw new Error(conflict)
  if (receipt.state === "done") return receipt.output
  if (receipt.state === "failed") throw new Error(receipt.message)
  throw Object.assign(new Error(unknownOutcome), { code: "outcome_unknown" })
}

async function digest(value) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

function display(value) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu, char =>
    char.split("").map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""))
}

function toolDetail(tool, args, skillName) {
  if (tool.name === "use_personal_drive") {
    if (typeof args.path !== "string" || (!args.path && args.action !== "list")) throw new Error("Choose a path in My Drive.")
    const path = display(args.path)
    if (args.action === "list") return path ? `List files in My Drive: ${path}` : "List files in My Drive"
    if (args.action === "mkdir") return `Create folder in My Drive: ${path}`
    if (args.action === "download") return `Read file from My Drive: ${path}`
    if (args.action === "upload") return args.expectedVersion ? `Replace file in My Drive: ${path}` : `Save file to My Drive: ${path}`
    throw new Error("Choose a My Drive action.")
  }
  if (tool.name === "create_skill" || tool.name === "update_skill") {
    const create = tool.name === "create_skill"
    const target = create ? args.pluginName : skillName
    if (!nonempty(target) || (args.files !== undefined && !Array.isArray(args.files))) {
      throw new Error("Specify the skill and its supporting files before asking for approval.")
    }
    const count = args.files?.length ?? 0
    const files = `${count} supporting file${count === 1 ? "" : "s"}`
    if (create) return `Create a private skill in ${display(target)}\nSave the instructions${count ? ` and ${files}` : " without supporting files"}.`
    const change = args.files === undefined ? "Keep the existing supporting files."
      : count ? `Replace all supporting files with ${count} new file${count === 1 ? "" : "s"}.` : "Remove all supporting files."
    return `Update skill ${display(target)}\nPublish new instructions for everyone with access.\n${change}`
  }
  const changingArtifact = tool.name === "create_app" || tool.name === "update_app"
  const title = nonempty(args.title) ? args.title : tool.name === "update_app" ? args.appId : undefined
  const label = tool.name === "create_app" ? "Create an artifact" : tool.name === "update_app" ? "Update an artifact" : tool.title
  const action = nonempty(title) ? `${label}: ${display(title)}` : label
  if (!changingArtifact) return action
  if (args.tools === undefined && tool.name === "update_app") return `${action}\nIt keeps its current tools.`
  if (args.tools !== undefined && (!Array.isArray(args.tools) || args.tools.some(binding => !nonempty(binding?.capability)))) {
    throw new Error("Each artifact tool must name its exact capability before the user can approve it.")
  }
  return `${action}\n${args.tools?.length ? `It can use: ${args.tools.map(binding => display(binding.capability)).join(", ")}` : "It uses no connected tools."}`
}

export async function assertAgentToolPermission(ctx, assertion, { signal }) {
  const approval = await assertConnectorApproval(ctx, assertion, signal)
  signal.throwIfAborted()
  if (!approval) throw new Error(unverifiedApproval)
  return approval
}

export function createAgentTools(env, owner, storage, fetcher = globalThis.fetch) {
  const auth = callbackHeaders(env, owner)
  if (!auth) return null
  const headers = { ...auth, "x-openwork-chat-drive": "1" }
  const base = `${new URL(env.OPENWORK_CHAT_DEN_URL).origin}/v1/internal/cloud-chats/agent`
  const snapshotKey = `cloud-chat:agent-manifest:${owner}`
  const library = cloudAgentHost(env, owner, { fetcher })
  // The registry passes the same frozen arguments to describe and execute.
  const skillNames = new WeakMap()

  async function loadManifest() {
    const manifest = await withDeadline(async signal => {
      const response = await fetcher(`${base}/manifest`, { method: "GET", redirect: "manual", headers, signal })
      if (response.status === 200 && !response.redirected && !signal.aborted) {
        return checkedManifest(await boundedJson(response.body, snapshotLimit))
      }
      void response.body?.cancel().catch(() => {})
      return null
    }, 5_000)
    return manifest
  }

  async function request(wire, signal) {
    return withDeadline(async deadline => {
      deadline.throwIfAborted()
      const response = await fetcher(`${base}/call`, { method: "POST", redirect: "manual", signal: deadline,
        headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(wire) })
      if (!response.redirected && [200, 400, 403, 409].includes(response.status) && !deadline.aborted) {
        return { status: response.status, data: await boundedJson(response.body, 384_000) }
      }
      void response.body?.cancel().catch(() => {})
      return null
    }, 45_000, signal)
  }

  async function write(wire, detail, { sessionID, messageID, callID, signal, approval }) {
    if (typeof approval?.requestId !== "string" || !approval.requestId.startsWith("per") ||
        typeof approval.approvedAt !== "string" || !Number.isFinite(Date.parse(approval.approvedAt)) || approval.detail !== detail) {
      throw new Error(unverifiedApproval)
    }
    const idempotencyKey = await digest([sessionID, messageID, callID])
    const hash = await digest(wire)
    const key = `cloud-chat:agent-tool-receipt:${idempotencyKey}`
    const existing = await storage.transaction(async tx => {
      const receipt = await tx.get(key)
      if (receipt) return receipt
      signal.throwIfAborted()
      await tx.put(key, { hash, state: "pending" })
      return null
    })
    if (existing) return outcomeResult(existing, hash)
    const { requestId, approvedAt } = approval
    const final = { hash, ...callOutcome(await request({ ...wire, idempotencyKey, approval: { requestId, approvedAt } }, signal)) }
    try {
      await storage.put(key, final)
    } catch {
      return outcomeResult({ hash, state: "unknown" }, hash)
    }
    return outcomeResult(final, hash)
  }

  return {
    loadManifest,
    async loadSnapshot() {
      try { return checkedManifest(await storage.get(snapshotKey)) } catch { return null }
    },
    async saveSnapshot(manifest) {
      try {
        if (encoder.encode(JSON.stringify(manifest)).byteLength <= snapshotLimit) await storage.put(snapshotKey, manifest)
      } catch {
        // The live manifest does not depend on snapshot persistence.
      }
    },
    descriptors(manifest) {
      return (registry, { nativeTools = [] } = {}) => {
        const nativeNames = new Set(nativeTools.flatMap(({ id, name }) => [id, name]))
        return (manifest?.tools ?? []).filter(({ name }) => !nativeNames.has(name) && !registry.has(name)).map(tool => ({
          name: tool.name, description: tool.description, input: tool.inputSchema,
          permission: agentToolPermission, effect: tool.effect === "write" ? "external" : "read", target: "none",
          planReadOnly: "Plan is read-only. Switch to Build to make changes.",
          async describe(args, context) {
            if (!record(args)) throw new Error("OpenWork tool arguments must be a JSON object.")
            if (tool.name === "update_skill") {
              if (!nonempty(args.skillId)) throw new Error("Choose a Library skill to update.")
              const query = args.skillId.trim()
              const skills = await library.listSkills({ query }, context.signal)
              const target = skills.find(skill => skill.capability.startsWith("plugin:") && skill.capability.endsWith(`:${query}`))
              if (!target) throw new Error("Choose a skill you can access in the Library.")
              skillNames.set(args, target.title ?? target.name)
            }
            const detail = toolDetail(tool, args, skillNames.get(args))
            return { resources: [tool.name], metadata: { description: detail }, detail }
          },
          async execute(args, context) {
            const wire = { name: tool.name, arguments: args, agent: context.agent }
            if (tool.effect === "write") return write(wire, toolDetail(tool, args, skillNames.get(args)), context)
            const outcome = callOutcome(await request(wire, context.signal))
            context.signal.throwIfAborted()
            if (outcome.state === "done") return outcome.output
            throw new Error(outcome.state === "failed" ? outcome.message : unavailable)
          },
        }))
      }
    },
  }
}
