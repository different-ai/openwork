import { scoreText, tokenize } from "./search.js"

export const EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT = 16

export type SearchableExternalTool = { name: string; title?: string; description?: string }

export function scoreExternalTool(connectionName: string, tool: SearchableExternalTool, queryTokens: string[]): number {
  return scoreText(
    tokenize(`${connectionName} ${tool.name}`),
    tokenize(tool.description ?? tool.title ?? tool.name),
    queryTokens,
  )
}

export const EXTERNAL_MCP_INPUT_MATCH_SCORE = 0.5

const GENERIC_INPUT_TERMS = new Set(["id", "limit", "cursor", "page", "offset", "description", "query", "name"])

export function externalInputSearchTerms(queryTokens: readonly string[]): Set<string> {
  return new Set(queryTokens.filter((term) => term.length >= 3 && !GENERIC_INPUT_TERMS.has(term)))
}

export function externalInputMatches(inputSchema: unknown, terms: ReadonlySet<string>): boolean {
  if (!inputSchema || typeof inputSchema !== "object" || !("type" in inputSchema) || inputSchema.type !== "object"
    || !Object.hasOwn(inputSchema, "properties") || !("properties" in inputSchema)) return false
  const { properties } = inputSchema
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return false
  return Object.keys(properties).some((key) => tokenize(key).some((token) => terms.has(token)))
}

export function selectExternalMcpSearchConnections<T extends { name: string }>(
  connections: readonly T[],
  queryTokens: string[],
  limit = EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT,
  cachedTools: (connection: T) => readonly SearchableExternalTool[] | undefined = () => undefined,
): T[] {
  return connections
    .map((connection, index) => ({
      connection,
      index,
      score: Math.max(
        scoreText(tokenize(connection.name), tokenize(connection.name), queryTokens),
        ...(cachedTools(connection) ?? []).map((tool) => scoreExternalTool(connection.name, tool, queryTokens)),
      ),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, Math.min(limit, EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT)))
    .map(({ connection }) => connection)
}
