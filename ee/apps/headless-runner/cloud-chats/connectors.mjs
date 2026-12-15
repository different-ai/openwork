import { Plugin } from "@opencode/plugin"

const permission = "openwork.cloud.connector"
const namePattern = /^mcp:[\w-]{1,128}:[\w.-]{1,128}$/
const digestPattern = /^sha256:[a-f0-9]{64}$/
const ownerPattern = /^[\w-]{1,128}:[\w-]{1,128}$/
const textResult = (text) => ({ content: [{ type: "text", text }] })
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value)

const searchTool = {
  name: "cloud_connector_search",
  description: "Find read-only tools from your connected accounts by keyword. Returns capability names, input schemas, and schema digests.",
  input: {
    type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string", minLength: 1, maxLength: 256 } },
  },
}

const callTool = {
  name: "cloud_connector_read",
  description: "Read using a capability returned by cloud_connector_search. Pass its exact name and schema digest. Never retry a blocked or approval-required read without the person's request.",
  input: {
    type: "object", additionalProperties: false, required: ["name", "schemaDigest", "arguments"],
    properties: {
      name: { type: "string", pattern: namePattern.source },
      schemaDigest: { type: "string", pattern: digestPattern.source },
      arguments: { type: "object", additionalProperties: true },
    },
  },
}

export function connectorPlugin(env, owner, fetcher = globalThis.fetch) {
  const base = URL.parse(env.OPENWORK_CHAT_DEN_URL ?? "")
  const token = env.OPENWORK_CHAT_DEN_TOKEN
  return Plugin.define({
    id: "openwork-chat-connectors",
    async setup(ctx) {
      if (!base || !["http:", "https:"].includes(base.protocol) || base.hostname !== "127.0.0.1" ||
          base.href !== `${base.origin}/` || !token || !/^[!-~]+$/.test(token) || !ownerPattern.test(owner ?? "")) return
      const endpoint = `${base.origin}/v1/internal/cloud-chats/mcp`
      await ctx.permission.hook("evaluate", (event) => {
        if (event.action === permission && event.effect === "allow") event.effect = "ask"
      })

      async function approvedRequest(input, description, resource, context) {
        const body = JSON.stringify(input)
        if (new TextEncoder().encode(body).length > 32 * 1024) throw new Error("The connector request is too large.")
        const { sessionID, agent, messageID, id, signal } = context
        signal.throwIfAborted()
        await ctx.permission.assert({
          sessionID, agent, source: { type: "tool", messageID, id }, action: permission,
          resources: [resource], metadata: {
            description: input.action === "search" ? `${description}: ${input.query}` : `${description}\n${JSON.stringify(input.arguments)}`,
          },
        })
        signal.throwIfAborted()
        const result = await fetcher(endpoint, {
          method: "POST", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-openwork-chat-owner": owner },
          body,
        }).then(async (response) => ({ ok: response.ok, data: await response.json() })).catch(() => null)
        signal.throwIfAborted()
        if (!result) throw new Error("Cloud connectors are temporarily unavailable.")
        if (result.ok) return result.data
        if (result.data?.error === "needs_approval" && typeof result.data.message === "string") {
          throw new Error(result.data.message)
        }
        throw new Error("That connector read is unavailable or blocked. Search again for currently available read-only tools.")
      }

      await ctx.tool.transform((editor) => {
        editor.add({
          ...searchTool, options: { codemode: false, permission },
          async execute(raw, context) {
            const query = typeof raw?.query === "string" ? raw.query.trim() : ""
            if (!query || query.length > 256) throw new Error("Enter a connector search query up to 256 characters.")
            const result = await approvedRequest({ action: "search", query }, "Search connected accounts", query, context)
            if (!Array.isArray(result?.matches)) throw new Error("Cloud connector search returned an invalid response.")
            return textResult(JSON.stringify({ matches: result.matches }))
          },
        })
        editor.add({
          ...callTool, options: { codemode: false, permission },
          async execute(raw, context) {
            if (!namePattern.test(raw?.name ?? "") || !digestPattern.test(raw?.schemaDigest ?? "") || !record(raw?.arguments)) {
              throw new Error("Use a capability name, schema digest, and arguments from connector search.")
            }
            const name = raw.name
            const result = await approvedRequest({ action: "call", name, schemaDigest: raw.schemaDigest, arguments: raw.arguments },
              `Read connected account: ${name.split(":").at(-1)}`, name, context)
            if (typeof result?.text !== "string") throw new Error("Cloud connector read returned an invalid response.")
            return textResult(result.truncated ? `${result.text}\n[Connector result truncated.]` : result.text)
          },
        })
      })
    },
  })
}
