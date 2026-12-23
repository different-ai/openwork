import { z } from "zod"

export const connectorAccessRequestSchema = z.object({
  id: z.string().min(1),
  presetId: z.string().min(1),
  name: z.string().min(1),
  requesterName: z.string().min(1),
  requesterMemberId: z.string().min(1),
  status: z.enum(["pending", "approved", "declined"]),
  createdAt: z.iso.datetime(),
})

export type ConnectorAccessRequest = z.infer<typeof connectorAccessRequestSchema>
export const connectorAccessRequestListSchema = z.object({ items: z.array(connectorAccessRequestSchema), nextCursor: z.string().nullable().default(null) })

export async function listAllConnectorRequests(fetchPage: (cursor: string | null) => Promise<unknown>) {
  const items: ConnectorAccessRequest[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = connectorAccessRequestListSchema.parse(await fetchPage(cursor))
    items.push(...page.items)
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error("The connector request list did not advance.")
    if (cursor) seen.add(cursor)
  } while (cursor)
  return items
}
export const connectorAccessRequestResponseSchema = z.object({ item: connectorAccessRequestSchema })
