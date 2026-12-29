import { Buffer } from "node:buffer"
import type { Client, RequestOptions, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import type { EnterpriseMcpTool } from "./contracts.js"
import { EnterpriseMcpCatalogError, type EnterpriseMcpCatalogErrorCode } from "./errors.js"

export const ENTERPRISE_MCP_TOOL_PAGE_LIMIT = 20
export const ENTERPRISE_MCP_TOOL_ITEM_LIMIT = 2_000
export const ENTERPRISE_MCP_TOOL_NAME_LIMIT_BYTES = 512
export const ENTERPRISE_MCP_TOOL_TITLE_LIMIT_BYTES = 4 * 1024
export const ENTERPRISE_MCP_TOOL_DESCRIPTION_LIMIT_BYTES = 64 * 1024
export const ENTERPRISE_MCP_TOOL_SCHEMA_LIMIT_BYTES = 512 * 1024
export const ENTERPRISE_MCP_TOOL_SCHEMA_DEPTH_LIMIT = 64
export const ENTERPRISE_MCP_CURSOR_LIMIT_BYTES = 16 * 1024
export const ENTERPRISE_MCP_CATALOG_LIMIT_BYTES = 8 * 1024 * 1024

function serializedBytes(value: unknown): number {
  const serialized = JSON.stringify(value)
  return serialized === undefined ? 0 : Buffer.byteLength(serialized, "utf8")
}

function assertStringLimit(
  value: string | undefined,
  limit: number,
  code: EnterpriseMcpCatalogErrorCode,
): void {
  if (value !== undefined && serializedBytes(value) > limit) {
    throw new EnterpriseMcpCatalogError(code)
  }
}

function measureSchema(value: unknown): { bytes: number; depth: number; cyclic: boolean } {
  type Frame = { value: unknown; depth: number; leaving?: object }
  const stack: Frame[] = [{ value, depth: 0 }]
  const active = new WeakSet<object>()
  let maxDepth = 0
  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame) break
    if (frame.leaving) {
      active.delete(frame.leaving)
      continue
    }
    maxDepth = Math.max(maxDepth, frame.depth)
    if (typeof frame.value !== "object" || frame.value === null) continue
    if (active.has(frame.value)) return { bytes: 0, depth: maxDepth, cyclic: true }
    active.add(frame.value)
    stack.push({ value: null, depth: frame.depth, leaving: frame.value })
    const children = Array.isArray(frame.value) ? frame.value : Object.values(frame.value)
    for (const child of children) stack.push({ value: child, depth: frame.depth + 1 })
  }
  return { bytes: serializedBytes(value), depth: maxDepth, cyclic: false }
}

function assertSchema(schema: unknown): void {
  const measurement = measureSchema(schema)
  if (measurement.cyclic) throw new EnterpriseMcpCatalogError("MCP_CATALOG_SCHEMA_CYCLE")
  if (measurement.depth > ENTERPRISE_MCP_TOOL_SCHEMA_DEPTH_LIMIT) {
    throw new EnterpriseMcpCatalogError("MCP_CATALOG_SCHEMA_DEPTH_LIMIT")
  }
  if (measurement.bytes > ENTERPRISE_MCP_TOOL_SCHEMA_LIMIT_BYTES) {
    throw new EnterpriseMcpCatalogError("MCP_CATALOG_SCHEMA_SIZE_LIMIT")
  }
}

function assertTool(tool: EnterpriseMcpTool): void {
  assertStringLimit(tool.name, ENTERPRISE_MCP_TOOL_NAME_LIMIT_BYTES, "MCP_CATALOG_TOOL_NAME_LIMIT")
  assertStringLimit(tool.title, ENTERPRISE_MCP_TOOL_TITLE_LIMIT_BYTES, "MCP_CATALOG_TOOL_TITLE_LIMIT")
  assertStringLimit(tool.description, ENTERPRISE_MCP_TOOL_DESCRIPTION_LIMIT_BYTES, "MCP_CATALOG_TOOL_DESCRIPTION_LIMIT")
  assertSchema(tool.inputSchema)
  if (tool.outputSchema) assertSchema(tool.outputSchema)
}

// The SDK aggregates pages and treats a repeated identical page as complete.
// Check cursors before aggregation, retaining the SDK's filtering and schema cache.
export async function collectEnterpriseMcpTools(input: {
  client: Client
  transport: StreamableHTTPClientTransport
  requestOptions: RequestOptions
}): Promise<EnterpriseMcpTool[]> {
  const { transport, requestOptions } = input
  const cursors = new Set<string>()
  const stop = new AbortController()
  const receive = transport.onmessage
  transport.onmessage = (message) => {
    if ("result" in message && Array.isArray(message.result?.tools)) {
      const cursor = message.result.nextCursor
      if (typeof cursor === "string") {
        if (serializedBytes(cursor) > ENTERPRISE_MCP_CURSOR_LIMIT_BYTES) stop.abort(new EnterpriseMcpCatalogError("MCP_CATALOG_CURSOR_SIZE_LIMIT"))
        else if (cursors.has(cursor)) stop.abort(new EnterpriseMcpCatalogError("MCP_CATALOG_CURSOR_LOOP"))
        else if (cursors.size + 1 >= ENTERPRISE_MCP_TOOL_PAGE_LIMIT) stop.abort(new EnterpriseMcpCatalogError("MCP_CATALOG_PAGE_LIMIT"))
        else cursors.add(cursor)
      }
    }
    receive?.(message)
  }
  const signal = requestOptions.signal ? AbortSignal.any([requestOptions.signal, stop.signal]) : stop.signal
  try {
    const { tools } = await input.client.listTools(undefined, { ...requestOptions, signal })
    stop.signal.throwIfAborted()
    const names = new Set<string>()
    let catalogBytes = 0
    for (const tool of tools) {
      if (names.size >= ENTERPRISE_MCP_TOOL_ITEM_LIMIT) throw new EnterpriseMcpCatalogError("MCP_CATALOG_ITEM_LIMIT")
      if (names.has(tool.name)) throw new EnterpriseMcpCatalogError("MCP_CATALOG_DUPLICATE_TOOL")
      assertTool(tool)
      catalogBytes += serializedBytes(tool)
      if (catalogBytes > ENTERPRISE_MCP_CATALOG_LIMIT_BYTES) throw new EnterpriseMcpCatalogError("MCP_CATALOG_BYTE_LIMIT")
      names.add(tool.name)
    }
    return tools
  } catch (error) {
    stop.signal.throwIfAborted()
    throw error
  } finally {
    transport.onmessage = receive
  }
}
