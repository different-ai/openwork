import { z } from "zod"

const workerWorkspacesSchema = z.object({
  activeId: z.string().nullish(),
  items: z.array(z.object({ id: z.string().min(1), chatHome: z.boolean().optional() })).optional(),
})

export function workerWorkspaceId(payload: unknown): string | null {
  const parsed = workerWorkspacesSchema.safeParse(payload)
  if (!parsed.success) return null
  const { activeId, items } = parsed.data
  if (!activeId) return null
  if (!items?.find((item) => item.id === activeId)?.chatHome) return activeId
  return items.find((item) => !item.chatHome)?.id ?? activeId
}
