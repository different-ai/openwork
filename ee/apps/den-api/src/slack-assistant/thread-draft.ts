import { createHash } from "node:crypto"
import { z } from "zod"

const replies = z.object({ messages: z.array(z.unknown()) })
const reply = z.object({ user: z.string(), ts: z.string(), text: z.string() })

export function threadDrafts(context: unknown, bot: string) {
  const thread = replies.safeParse(context)
  if (!thread.success || !bot) return []
  const drafts = thread.data.messages.flatMap((item) => {
    const parsed = reply.safeParse(item)
    if (!parsed.success || parsed.data.user !== bot) return []
    const { ts, text } = parsed.data
    return [...text.matchAll(/(?:^|\n)(>[^\n]*(?:\n>[^\n]*)*)/g)].map((match) => ({
      ts, text: match[1].replace(/^> ?/gm, "").trim(),
    })).filter((draft) => draft.text.length > 0 && draft.text.length <= 4000)
  })
  return drafts.slice(-3)
}

export function memberDmTarget(args: unknown) {
  const parsed = z.object({ channel_id: z.string().regex(/^[UDW][A-Z0-9]+$/), message: z.string().trim().min(1) }).safeParse(args)
  return parsed.success ? parsed.data : null
}

export async function claimThreadDm(
  event: { id: string; connectionId: string },
  connectionId: string,
  target: { channel_id: string; message: string },
  claim: (key: string) => Promise<boolean>,
) {
  if (event.connectionId !== connectionId) return "Use the member connection for this Slack workspace before sending a DM."
  const digest = createHash("sha256").update(JSON.stringify([event.id, target.channel_id, target.message])).digest("hex")
  if (!await claim(`slack:thread-dm:${digest}`)) return "This DM has already been attempted for this request. Verify the original receipt before reporting delivery. Do not send again."
  return null
}
