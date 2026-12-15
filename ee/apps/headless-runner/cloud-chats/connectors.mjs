import { Plugin } from "@opencode/plugin"
import { callbackHeaders } from "./den-callback.mjs"

const permission = "openwork.cloud.connector"
const namePattern = /^(?:mcp|native):[\w-]{1,128}:[\w.-]{1,128}$/
const digestPattern = /^sha256:[a-f0-9]{64}$/
const textResult = (text) => ({ content: [{ type: "text", text }] })
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const validTarget = (input) => typeof input?.name === "string" && namePattern.test(input.name) &&
  typeof input.schemaDigest === "string" && digestPattern.test(input.schemaDigest)

const searchTool = {
  name: "cloud_connector_search",
  description: "Find available read-only tools from your connected accounts by keyword. Returns exact capability names, input schemas, and digests for cloud_connector_read.",
  input: {
    type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string", minLength: 1, maxLength: 256 } },
  },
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
  // Show invisible formatting controls literally so they cannot obscure the approved arguments.
  return JSON.stringify(value).replace(/[\p{Cf}\u2028\u2029]/gu, (char) => char.split("")
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""))
}

function searchMatches(result) {
  if (!Array.isArray(result?.matches)) throw new Error("Cloud connector search returned an invalid response.")
  return result.matches.slice(0, 10).flatMap((match) => {
    if (!validTarget(match) || match.kind || match.annotations?.destructiveHint === true ||
        typeof match.summary !== "string" || !record(match.argumentsSchema) ||
        match.readOnly !== true || JSON.stringify(match.argumentsSchema).length > 8_000) return []
    const { name, schemaDigest, argumentsSchema, summary } = match
    return [{ name, schemaDigest, argumentsSchema, summary: summary.slice(0, 500), readOnly: true }]
  })
}

export function connectorPlugin(env, owner, fetcher = globalThis.fetch) {
  const base = URL.parse(env.OPENWORK_CHAT_DEN_URL ?? "")
  const headers = callbackHeaders(env, owner)
  return Plugin.define({
    id: "openwork-chat-connectors",
    async setup(ctx) {
      if (!base || !headers) return
      const endpoint = `${base.origin}/v1/internal/cloud-chats/mcp`
      await ctx.permission.hook("evaluate", (event) => {
        if (event.action === permission && event.effect === "allow") event.effect = "ask"
      })

      async function approvedRequest(input, label, context) {
        const body = JSON.stringify(input)
        if (new TextEncoder().encode(body).length > 32 * 1024) throw new Error("The connector request is too large.")
        const wire = JSON.parse(body)
        const { action, name, query } = wire
        if (action !== "search" && !record(wire.arguments)) throw new Error("Connector arguments must be a JSON object.")
        const description = action === "search" ? `${label}: ${displayJson(query)}`
          : `${label}: ${name}\nArguments: ${displayJson(wire.arguments)}`
        // Remote permission cards cap the visible detail at 2,000 characters. Do not ask for blind approval.
        if (description.length >= 2_000) throw new Error("The connector request is too long to display in full for approval.")
        const { sessionID, agent, messageID, id, signal } = context
        signal.throwIfAborted()
        await ctx.permission.assert({
          sessionID, agent, source: { type: "tool", messageID, id }, action: permission,
          resources: [name ?? query], metadata: { description },
        })
        signal.throwIfAborted()
        let result
        try {
          const response = await fetcher(endpoint, {
            method: "POST", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
            headers: { "content-type": "application/json", ...headers },
            body,
          })
          result = { status: response.status, ok: response.ok, data: await response.json() }
        } catch {
          // Dispatch may already have reached the connector. Do not repeat it.
        }
        signal.throwIfAborted()
        if (result?.ok && record(result.data) && !("error" in result.data) && result.data.isError !== true) return result.data
        if (result?.status === 403 && result.data?.error === "needs_approval") {
          throw new Error("The connector requires separate approval. Do not retry without the user's request.")
        }
        if (!result) throw new Error("Cloud connectors are temporarily unavailable. Do not retry without the user's request.")
        throw new Error("That connector request is unavailable or blocked. Do not retry without the user's request.")
      }

      await ctx.tool.transform((editor) => {
        editor.add({
          ...searchTool, options: { codemode: false, permission },
          async execute(raw, context) {
            const query = typeof raw?.query === "string" ? raw.query.trim() : ""
            if (!query || query.length > 256) throw new Error("Enter a connector search query up to 256 characters.")
            const result = await approvedRequest({ action: "search", query }, "Search connected accounts", context)
            return textResult(JSON.stringify({ matches: searchMatches(result) }))
          },
        })
        editor.add({
          name: "cloud_connector_read",
          description: "Run a read-only tool from cloud_connector_search with its exact name, schema digest, and arguments. Do not retry a blocked or approval-required read without the user's request.",
          input: capabilityInput, options: { codemode: false, permission },
          async execute(raw, context) {
            if (!validTarget(raw) || !record(raw.arguments)) {
              throw new Error("Use a capability name, schema digest, and arguments from connector search.")
            }
            const result = await approvedRequest({ action: "call", name: raw.name, schemaDigest: raw.schemaDigest, arguments: raw.arguments }, "Read from a connected account", context)
            if (typeof result.text !== "string" || result.text.length > 24_000 ||
                (result.truncated !== undefined && typeof result.truncated !== "boolean")) {
              throw new Error("Cloud connector read returned an invalid response. Do not retry without the user's request.")
            }
            return textResult(result.truncated ? `${result.text}\n[Connector result truncated.]` : result.text)
          },
        })
      })
    },
  })
}
