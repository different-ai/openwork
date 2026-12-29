import { exactNameBoost, scoreText, tokenize } from "./search.js"

export const EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT = 16

export type SearchableExternalTool = { name: string; title?: string; description?: string }

type SearchableConnection = { id?: string; name: string }

export type ExternalSearchQuery = { tokens: string[]; exactName: string; connectionId?: string }

function sameWords(words: string[], query: string[]): boolean {
  return words.length === query.length && words.every((word, index) => word === query[index])
}

export function scoreExternalTool(connection: SearchableConnection, tool: SearchableExternalTool, query: ExternalSearchQuery): number {
  const toolTokens = tokenize(tool.name)
  const nameTokens = [...tokenize(connection.name), ...toolTokens]
  const score = scoreText(nameTokens, tokenize(tool.description ?? tool.title ?? tool.name), query.tokens)
  if (query.exactName === tool.name.toLowerCase() && (!query.connectionId || query.connectionId === connection.id)) {
    return score + exactNameBoost(query.tokens)
  }
  // A complete phrase such as "Notebook list meetings" beats a longer name
  // repeated in its description, but a literal tool name still wins.
  if (sameWords(toolTokens, query.tokens) || sameWords(nameTokens, query.tokens)) return exactNameBoost(query.tokens)
  return score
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

export function selectExternalMcpSearchConnections<T extends SearchableConnection>(
  connections: readonly T[],
  query: ExternalSearchQuery,
  limit = EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT,
  cachedTools: (connection: T) => readonly SearchableExternalTool[] | undefined = () => undefined,
): T[] {
  return connections
    .map((connection, index) => ({
      connection,
      index,
      score: query.connectionId && query.connectionId === connection.id ? exactNameBoost(query.tokens) : Math.max(
        scoreText(tokenize(connection.name), tokenize(connection.name), query.tokens),
        ...(cachedTools(connection) ?? []).map((tool) => scoreExternalTool(connection, tool, query)),
      ),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, Math.min(limit, EXTERNAL_MCP_SEARCH_CONNECTION_LIMIT)))
    .map(({ connection }) => connection)
}
