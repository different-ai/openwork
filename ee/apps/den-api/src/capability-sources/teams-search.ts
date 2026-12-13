import { z } from "zod"
import { extractTeamsMessageDetail, teamsMessageDetailSchema, type TeamsMessageDetail } from "./teams-message-detail.js"

export const teamsSearchResultsSchema = z.object({
  messages: z.array(teamsMessageDetailSchema.extend({ summary: z.string().optional() })),
  nextFrom: z.number().int().nonnegative().optional(),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function readId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

export function extractTeamsSearchResults(json: unknown, from: number, size: number): { messages: (TeamsMessageDetail & { summary?: string })[]; nextFrom?: number } {
  const messages: (TeamsMessageDetail & { summary?: string })[] = []
  let hasMore = false
  if (!isRecord(json)) return { messages }

  for (const response of readArray(json.value)) {
    if (!isRecord(response)) continue
    for (const container of readArray(response.hitsContainers)) {
      if (!isRecord(container)) continue
      const hits = readArray(container.hits)
      if (hits.length > 0 && container.moreResultsAvailable === true) hasMore = true

      for (const hit of hits) {
        if (!isRecord(hit) || !isRecord(hit.resource)) continue
        const resource = hit.resource
        if (resource["@odata.type"] !== undefined && resource["@odata.type"] !== "#microsoft.graph.chatMessage") continue
        const id = readId(resource.id) ?? readId(hit.hitId)
        if (!id) continue
        messages.push({
          ...extractTeamsMessageDetail({ ...resource, id }),
          ...(typeof hit.summary === "string" ? { summary: hit.summary } : {}),
        })
      }
    }
  }

  const nextFrom = from + size
  return hasMore && Number.isSafeInteger(from) && from >= 0 && Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(nextFrom)
    ? { messages, nextFrom }
    : { messages }
}
