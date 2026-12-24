import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import timers from "node:timers/promises"
import { z } from "zod"
import { fileName, readToolFile } from "./tool-files.js"
import type { ToolApp, ToolDocument, ToolImage, ToolResult, ToolSpec } from "./types.js"

export type ToolSession = {
  tools: ToolSpec[]
  call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult>
  close(): Promise<void>
}
export type McpConnector = (input: {
  token: string
  signal: AbortSignal
  onToolsChanged?: () => void
}) => Promise<ToolSession>

export const MAX_TOOL_OUTPUT_CHARS = 50_000
const TOOL_TIMEOUT_MS = 120_000
const CONNECT_TIMEOUT_MS = 20_000

export function truncate(text: string, max = MAX_TOOL_OUTPUT_CHARS) {
  return text.length <= max ? text : `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]`
}

export function modelToolName(name: string, taken: ReadonlySet<string>) {
  let candidate = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool"
  if (taken.has(candidate)) candidate = `mcp_${candidate}`.slice(0, 64)
  let suffix = 2
  while (taken.has(candidate)) candidate = `${candidate.slice(0, 60)}_${suffix++}`
  return candidate
}

const contentBlock = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    data: z.string().optional(),
    mimeType: z.string().optional(),
    uri: z.string().optional(),
    name: z.string().optional(),
    title: z.string().optional(),
    resource: z
      .object({
        uri: z.string().optional(),
        name: z.string().optional(),
        title: z.string().optional(),
        blob: z.string().optional(),
        text: z.string().optional(),
        mimeType: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose()
const callResult = z
  .object({
    content: z.array(contentBlock).optional(),
    structuredContent: z.unknown().optional(),
    isError: z.boolean().optional(),
    _meta: z.unknown().optional(),
  })
  .loose()

const appLaunch = z.object({
  "openwork/mcpApp": z.object({
    connectionId: z.string().min(1).max(200),
    toolName: z.literal("open_app"),
  }),
})
const appSummary = z.object({ app: z.object({ title: z.string() }) })

export function appOf(result: { structuredContent?: unknown; isError?: boolean; _meta?: unknown }): ToolApp | undefined {
  if (result.isError === true) return undefined
  const launch = appLaunch.safeParse(result._meta)
  if (!launch.success) return undefined
  const summary = appSummary.safeParse(result.structuredContent)
  return { id: launch.data["openwork/mcpApp"].connectionId, title: (summary.success ? summary.data.app.title : "").slice(0, 200) }
}

export async function formatToolResult(value: unknown): Promise<ToolResult> {
  const parsed = callResult.safeParse(value)
  if (!parsed.success) return { output: truncate(JSON.stringify(value)), isError: false }
  const parts: string[] = []
  const images: ToolImage[] = []
  const documents: ToolDocument[] = []
  const counts = { images: 0, documents: 0 }
  for (const block of parsed.data.content ?? []) {
    if (block.type === "text" && block.text !== undefined) {
      parts.push(block.text)
      continue
    }
    const resource = block.resource
    const data = block.type === "image" || block.type === "audio" ? block.data : block.type === "resource" ? resource?.blob : undefined
    if (data !== undefined) {
      const reading = await readToolFile(
        {
          name: fileName([resource?.name, resource?.title, block.name, block.title], resource?.uri ?? block.uri),
          mimeType: (block.type === "resource" ? resource?.mimeType : block.mimeType) ?? "",
          data,
        },
        counts,
      )
      parts.push(reading.text)
      if (reading.image) images.push(reading.image)
      if (reading.document) documents.push(reading.document)
      continue
    }
    if (block.type === "resource" && resource?.text !== undefined) {
      parts.push(`[${fileName([resource.name, resource.title], resource.uri)}]\n${resource.text}`)
      continue
    }
    if (block.type === "resource_link") {
      parts.push(`[Linked file: ${fileName([block.name, block.title], block.uri)}${block.mimeType ? ` (${block.mimeType})` : ""}${block.uri ? ` ${block.uri}` : ""}]`)
      continue
    }
    parts.push(`[${block.type} content not readable here]`)
  }
  if (parts.length === 0 && parsed.data.structuredContent !== undefined) {
    parts.push(JSON.stringify(parsed.data.structuredContent))
  }
  const app = appOf(parsed.data)
  return {
    output: truncate(parts.join("\n") || "(no output)"),
    isError: parsed.data.isError === true,
    ...(images.length ? { images } : {}),
    ...(documents.length ? { documents } : {}),
    ...(app ? { app } : {}),
  }
}

const toolList = z.object({
  tools: z.array(
    z
      .object({
        name: z.string(),
        description: z.string().optional(),
        inputSchema: z.record(z.string(), z.unknown()),
        annotations: z.object({ readOnlyHint: z.boolean().optional() }).loose().optional().catch(undefined),
      })
      .loose(),
  ),
  nextCursor: z.string().optional(),
})

const AGENT_CHAT_TOOLS = [
  "search_capabilities",
  "execute_capability",
  "request_agent_connector_access",
  "harness_feedback",
  "prepare_app",
  "create_app",
  "read_app",
  "update_app",
]

export const isAgentChatTool = (name: string) => AGENT_CHAT_TOOLS.includes(name)

function retryAfterMs(value: string | null) {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0
}

function toolSubscription(client: Client, signal: AbortSignal, changed: () => void) {
  const closing = new AbortController()
  const lifetime = AbortSignal.any([signal, closing.signal])
  let retryAfter: number | undefined
  let missedChanges = false

  async function watch() {
    let stream = client.autoOpenedSubscription
    let backoff = 500
    while (!lifetime.aborted) {
      if (stream) {
        const cause = await stream.closed
        if (cause === "local" || lifetime.aborted) return
        backoff = 500
      } else if (retryAfter === undefined) {
        return
      }
      missedChanges = true
      const wait = Math.max(backoff, retryAfter ?? 0) + Math.random() * backoff
      if (wait > 2_147_483_647) return
      await timers.setTimeout(Math.ceil(wait), undefined, { signal: lifetime })
      if (lifetime.aborted) return
      backoff = Math.min(backoff * 2, 15_000)
      stream = await client.listen({ toolsListChanged: true }, { signal: lifetime, timeout: CONNECT_TIMEOUT_MS }).catch(() => undefined)
      if (stream && !lifetime.aborted) {
        missedChanges = false
        changed()
      }
    }
  }

  return {
    async fetch(input: string | URL, init?: RequestInit) {
      if (new Headers(init?.headers).get("mcp-method") !== "subscriptions/listen") return fetch(input, init)
      retryAfter = 0
      const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime })
      retryAfter = [429, 502, 503, 504].includes(response.status) ? retryAfterMs(response.headers.get("retry-after")) : undefined
      return response
    },
    watch,
    close() {
      if (closing.signal.aborted) return
      closing.abort()
      if (missedChanges && !signal.aborted) changed()
    },
  }
}

export function agentChatMcpConnector(origin: string): McpConnector {
  return remoteMcpConnector({
    url: new URL("/mcp/agent-chat", origin).toString(),
    allowlist: AGENT_CHAT_TOOLS,
    reservedNames: new Set(),
    refuseRedirects: true,
  })
}

export function remoteMcpConnector(options: {
  url: string
  allowlist: string[]
  reservedNames: ReadonlySet<string>
  refuseRedirects?: boolean
}): McpConnector {
  return async ({ token, signal, onToolsChanged }) => {
    const client = new Client({ name: "openwork-headless-runner", version: "0.1.0" }, {
      versionNegotiation: { mode: "auto" },
      ...(onToolsChanged ? { listChanged: { tools: { autoRefresh: false, onChanged: () => onToolsChanged() } } } : {}),
    })
    const subscription = onToolsChanged ? toolSubscription(client, signal, onToolsChanged) : undefined
    const transport = new StreamableHTTPClientTransport(new URL(options.url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: options.refuseRedirects ? async (input, init) => {
        const response = await (subscription?.fetch ?? fetch)(input, { ...init, redirect: "manual" })
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel()
          throw new TypeError("Unexpected MCP redirect")
        }
        return response
      } : subscription?.fetch,
    })
    const connectSignal = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)])
    const tools: ToolSpec[] = []
    const byModelName = new Map<string, string>()
    const taken = new Set(options.reservedNames)
    try {
      await client.connect(transport, { signal: connectSignal, timeout: CONNECT_TIMEOUT_MS })
      let cursor: string | undefined
      do {
        const page = toolList.parse(
          await client.listTools(cursor ? { cursor } : undefined, { signal: connectSignal, timeout: CONNECT_TIMEOUT_MS }),
        )
        for (const tool of page.tools) {
          if (options.allowlist.length && !options.allowlist.includes(tool.name)) continue
          const name = modelToolName(tool.name, taken)
          taken.add(name)
          byModelName.set(name, tool.name)
          tools.push({
            name,
            description: tool.description ?? tool.name,
            inputSchema: tool.inputSchema,
            ...(tool.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
          })
        }
        cursor = page.nextCursor
      } while (cursor)
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }

    void subscription?.watch().catch(() => undefined)
    return {
      tools,
      async call(name, input, callSignal) {
        const original = byModelName.get(name)
        if (!original) return { output: `Unknown tool: ${name}`, isError: true }
        const result = await client.callTool(
          { name: original, arguments: input },
          { signal: AbortSignal.any([callSignal, AbortSignal.timeout(TOOL_TIMEOUT_MS)]), timeout: TOOL_TIMEOUT_MS },
        )
        return formatToolResult(result)
      },
      async close() {
        subscription?.close()
        await client.close().catch(() => undefined)
      },
    }
  }
}
