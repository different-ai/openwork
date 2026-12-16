import { Plugin } from "@opencode/plugin"
import { cloudChatConnectorMatches } from "@openwork/types/den/remote-sessions"
import { assertConnectorApproval, isConnectorDiscovery } from "./connector-approval.mjs"
import { callbackHeaders } from "./den-callback.mjs"

const permission = "openwork.cloud.connector"
const namePattern = /^(?:mcp|native):[\w-]{1,128}:[\w.-]{1,128}$/
const digestPattern = /^sha256:[a-f0-9]{64}$/
const textResult = (text) => ({ content: [{ type: "text", text }] })
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const validTarget = (input) => typeof input?.name === "string" && namePattern.test(input.name) &&
  typeof input.schemaDigest === "string" && digestPattern.test(input.schemaDigest)
const unknownOutcome = "Could not confirm whether the connected account changed. Check the account before doing anything else. Do not retry this action."
const unverifiedApproval = "This connector action has no verified one-time approval. It was not run. Do not retry."
const blocked = new Map([
  ["needs_approval", "The connector requires separate approval. The action was not run. Do not retry."],
  ["not_allowed", "You do not have access to this connector action. The action was not run. Do not retry."],
  ["policy_blocked", "Your organization blocked this connector action. The action was not run. Do not retry."],
  ["idempotency_conflict", "This connector call ID already belongs to another action. Do not retry."],
])

const searchInput = {
  type: "object", additionalProperties: false, required: ["query"],
  properties: { query: { type: "string", minLength: 1, maxLength: 256 }, includeWrites: { type: "boolean" } },
}

const capabilityInput = {
  type: "object", additionalProperties: false, required: ["name", "schemaDigest", "arguments"],
  properties: {
    name: { type: "string", pattern: namePattern.source },
    schemaDigest: { type: "string", pattern: digestPattern.source },
    arguments: { type: "object", additionalProperties: true },
  },
}

function displayJson(value) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu, (char) => char.split("")
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""))
}

async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function searchMatches(result, includeWrites) {
  if (!Array.isArray(result?.matches)) throw new Error("Cloud connector search returned an invalid response.")
  const matches = result.matches.slice(0, 10).flatMap((match) => {
    if (!validTarget(match) || match.kind || typeof match.summary !== "string" || !record(match.argumentsSchema)) return []
    const { name, schemaDigest, argumentsSchema, summary, readOnly, annotations } = match
    const entry = { name, schemaDigest, argumentsSchema, summary: summary.slice(0, 500), readOnly }
    if (readOnly === true && annotations?.destructiveHint !== true) return [entry]
    if (readOnly !== false || !includeWrites || !name.startsWith("mcp:")) return []
    return [{ ...entry, annotations: typeof annotations?.destructiveHint === "boolean" ? { destructiveHint: annotations.destructiveHint } : {} }]
  })
  return cloudChatConnectorMatches(matches)
}

function prepare(mode, raw) {
  if (mode === "search") {
    const query = typeof raw?.query === "string" ? raw.query.trim() : ""
    if (!query || query.length > 256) throw new Error("Enter a connector search query up to 256 characters.")
    if (raw.includeWrites !== undefined && typeof raw.includeWrites !== "boolean") throw new Error("Choose whether to include connector actions that make changes.")
    return { action: "search", query, ...(raw.includeWrites ? { includeWrites: true } : {}) }
  }
  if (!validTarget(raw) || !record(raw.arguments) || (mode === "write" && !raw.name.startsWith("mcp:"))) {
    throw new Error("Use a capability name, schema digest, and arguments from connector search.")
  }
  const wire = JSON.parse(JSON.stringify({ action: "call", name: raw.name, schemaDigest: raw.schemaDigest,
    arguments: raw.arguments, ...(mode === "write" ? { write: true } : {}) }))
  if (!record(wire.arguments)) throw new Error("Connector arguments must be a JSON object.")
  return wire
}

function describe(wire) {
  const { action, name, query, write, includeWrites } = wire
  const description = action === "search" ? `${includeWrites ? "Search connected accounts including actions that make changes" : "Search connected accounts"}: ${displayJson(query)}`
    : `${write ? "Run a connector action that may change your connected account" : "Read from a connected account"}: ${name}\nArguments: ${displayJson(wire.arguments)}`
  if (description.length >= 2_000) throw new Error("The connector request is too long to display in full for approval.")
  if (new TextEncoder().encode(JSON.stringify(wire)).length > 32 * 1024) throw new Error("The connector request is too large.")
  return { resources: [name ?? query], metadata: { description }, detail: description }
}

function resultText(data) {
  if (!record(data) || "error" in data || data.isError === true || typeof data.text !== "string" || data.text.length > 24_000 ||
      (data.truncated !== undefined && typeof data.truncated !== "boolean")) return null
  return data.truncated ? `${data.text}\n[Connector result truncated.]` : data.text
}

function receiptResult(receipt, hash) {
  if (receipt.hash !== hash) throw new Error(blocked.get("idempotency_conflict"))
  if (receipt.state === "done") return textResult(receipt.output)
  throw new Error(receipt.state === "failed" ? receipt.message : unknownOutcome)
}

async function receiptIdentity(wire, { sessionID, messageID, callID }) {
  if (![sessionID, messageID, callID].every(id => typeof id === "string" && id.length)) {
    throw new Error("This connector action could not be recorded. It was not run. Do not retry.")
  }
  const idempotencyKey = await digest([sessionID, messageID, callID])
  return { idempotencyKey, key: `cloud-chat:connector-receipt:${idempotencyKey}`, hash: await digest(wire) }
}

export function connectorDescriptors(env, owner, storage, fetcher = globalThis.fetch) {
  const base = URL.parse(env.OPENWORK_CHAT_DEN_URL ?? "")
  const headers = callbackHeaders(env, owner)
  if (!base || !headers) return []
  const endpoint = `${base.origin}/v1/internal/cloud-chats/mcp`

  async function request(wire, signal) {
    try {
      const response = await fetcher(endpoint, {
        method: "POST", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
        headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(wire),
      })
      return { status: response.status, ok: response.ok, data: await response.json() }
    } catch {
      return null
    }
  }

  async function read(wire, signal) {
    signal.throwIfAborted()
    const result = await request(wire, signal)
    signal.throwIfAborted()
    if (!result) throw new Error("Cloud connectors are temporarily unavailable. Do not retry without the user's request.")
    if (result.status === 403 && result.data?.error === "needs_approval") {
      throw new Error("The connector requires separate approval. Do not retry without the user's request.")
    }
    if (!result.ok || !record(result.data) || "error" in result.data || result.data.isError === true) {
      throw new Error("That connector request is unavailable or blocked. Do not retry without the user's request.")
    }
    if (wire.action === "search") return textResult(JSON.stringify({ matches: searchMatches(result.data, wire.includeWrites) }))
    const text = resultText(result.data)
    if (text === null) throw new Error("Cloud connector read returned an invalid response. Do not retry without the user's request.")
    return textResult(text)
  }

  async function write(wire, context) {
    const { agent, signal, approval } = context
    if (agent === "plan") throw new Error("Plan is read-only. Switch to Build to make changes in a connected account.")
    const detail = describe(wire).detail
    const { idempotencyKey, key, hash } = await receiptIdentity(wire, context)
    const existing = await storage.get(key)
    if (existing) return receiptResult(existing, hash)
    if (typeof approval?.requestId !== "string" || !approval.requestId.startsWith("per") ||
        typeof approval.approvedAt !== "string" || !Number.isFinite(Date.parse(approval.approvedAt)) || approval.detail !== detail) {
      throw new Error(unverifiedApproval)
    }
    signal.throwIfAborted()
    const receipt = await storage.transaction(async tx => {
      const previous = await tx.get(key)
      if (previous) return previous
      signal.throwIfAborted()
      await tx.put(key, { hash, state: "pending" })
      return null
    })
    if (receipt) return receiptResult(receipt, hash)
    const { requestId, approvedAt } = approval
    const result = await request({ ...wire, approval: { requestId, approvedAt }, idempotencyKey }, signal)
    const output = result?.status === 200 && result.data?.outcome === "completed" ? resultText(result.data) : null
    const error = result?.data?.error
    const refused = (result?.status === 403 && error !== "idempotency_conflict" || result?.status === 409 && error === "idempotency_conflict") && blocked.get(error)
    const final = output !== null ? { hash, state: "done", output }
      : refused ? { hash, state: "failed", message: refused } : { hash, state: "unknown" }
    try {
      await storage.put(key, final)
    } catch {
      throw new Error(unknownOutcome)
    }
    return receiptResult(final, hash)
  }

  const descriptor = (name, description, input, effect, mode) => ({
    name, description, input, permission, effect, target: "connector",
    describe: call => describe(prepare(mode, call)),
    execute: async (call, context) => {
      const wire = prepare(mode, call)
      return mode === "write" ? write(wire, context) : read(wire, context.signal)
    },
  })
  return [
    descriptor("cloud_connector_search", "Find tools by app and action. For a requested change, set includeWrites: true. Otherwise only reads are returned. Searching never changes the account. Use the exact returned name, schema digest and input schema.", searchInput, "read", "search"),
    descriptor("cloud_connector_read", "Run a read-only tool from cloud_connector_search with its exact name, schema digest, and arguments. Do not retry a blocked or approval-required read without the user's request.", capabilityInput, "read", "read"),
    ...(storage ? [descriptor("cloud_connector_act", "Run an action marked readOnly: false by cloud_connector_search. Use its exact name, schema digest and arguments. Each action requires explicit approval. Never retry an unconfirmed or blocked action.", capabilityInput, "external", "write")] : []),
  ]
}

export async function assertCloudConnectorPermission(ctx, assertion, { effect, signal }) {
  if (assertion.action !== permission || effect !== "external") return ctx.permission.assert(assertion)
  const approval = await assertConnectorApproval(ctx, assertion, signal)
  signal.throwIfAborted()
  if (!approval) throw new Error(unverifiedApproval)
  return approval
}

export function connectorPlugin(env, owner, fetcher = globalThis.fetch, storage) {
  const descriptors = connectorDescriptors(env, owner, storage, fetcher)
  return Plugin.define({
    id: "openwork-chat-connectors",
    async setup(ctx) {
      if (!descriptors.length) return
      await ctx.permission.hook("evaluate", (event) => {
        if (event.action === permission && event.effect === "allow") event.effect = "ask"
      })
      await ctx.tool.transform(editor => {
        for (const descriptor of descriptors) {
          const { name, description, input, effect } = descriptor
          editor.add({
            name, description, input, options: { codemode: false, permission },
            async execute(raw, context) {
              const call = JSON.parse(JSON.stringify(raw ?? null))
              const { sessionID, agent, messageID, id, signal } = context
              if (agent === "plan" && effect === "external") throw new Error("Plan is read-only. Switch to Build to make changes in a connected account.")
              const { resources, metadata } = descriptor.describe(call, context)
              signal.throwIfAborted()
              const execution = { ...context, callID: id, origin: "model" }
              if (isConnectorDiscovery(descriptor)) return descriptor.execute(call, execution)
              if (effect === "external") {
                const { key, hash } = await receiptIdentity(prepare("write", call), execution)
                const existing = await storage.get(key)
                if (existing) return receiptResult(existing, hash)
              }
              const assertion = { sessionID, agent, source: { type: "tool", messageID, id }, action: permission, resources, metadata }
              const approval = await assertCloudConnectorPermission(ctx, assertion, { effect, signal })
              signal.throwIfAborted()
              return descriptor.execute(call, { ...execution, approval })
            },
          })
        }
      })
    },
  })
}
