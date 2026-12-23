import { z } from "zod"
import { personalAgentImageSchema, PERSONAL_AGENT_IMAGES_MAX, type PersonalAgentImage } from "@openwork/types/den/personal-agents"

const prefix = "[OpenWork agent message v1]\n"
const envelope = z.object({ text: z.string(), attachments: z.array(personalAgentImageSchema).max(PERSONAL_AGENT_IMAGES_MAX) }).strict()

export function storeStandingChatInput(text: string, attachments: readonly PersonalAgentImage[] = []) {
  return attachments.length || text.startsWith(prefix) ? prefix + JSON.stringify({ text, attachments }) : text
}

export function readStandingChatInput(message: string): { text: string; attachments: PersonalAgentImage[] } {
  if (!message.startsWith(prefix)) return { text: message, attachments: [] }
  try {
    const parsed = envelope.safeParse(JSON.parse(message.slice(prefix.length)))
    if (parsed.success) return parsed.data
  } catch {}
  return { text: message, attachments: [] }
}
