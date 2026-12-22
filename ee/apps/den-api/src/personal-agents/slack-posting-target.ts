import type { PersonalAgentTool } from "@openwork/types/den/personal-agents"
import { z } from "zod"
import { defaultWorkbotChannelPostDeps, type WorkbotChannelPostDeps } from "../slack-assistant/bot-post.js"
import { workbotSlackCall, type WorkbotSlackMember } from "../slack-assistant/direct-message.js"
import { SLACK_DM_AGENT_TOOLS } from "./connector-access.js"

export const postingTarget = z.object({
  teamId: z.string().max(64).regex(/^T[A-Z0-9]{8,}$/),
  channelId: z.string().max(64).regex(/^C[A-Z0-9]{8,}$/),
}).strict()

type Target = z.infer<typeof postingTarget>

export function canTestSlackPost(agentId: string, target: Target, tools: Pick<PersonalAgentTool, "name" | "access" | "chosen">[]) {
  const name = `slack_post:${agentId}:${target.teamId}:${target.channelId}`
  const grant = tools.find((tool) => tool.name === name)
  return grant?.chosen === "allow" && grant.access === "allow"
    && tools.some((tool) => tool.name === SLACK_DM_AGENT_TOOLS[0].name && tool.access !== "block")
}

const conversation = z.object({
  channel: z.object({
    id: z.string(), name: z.string().min(1), is_member: z.literal(true),
    is_archived: z.literal(false).optional(), is_mpim: z.literal(false).optional(), is_im: z.literal(false).optional(),
  }),
})

export async function checkSlackPostingTarget(
  member: WorkbotSlackMember,
  target: Target,
  deps: Pick<WorkbotChannelPostDeps, "botToken" | "slack" | "sandboxApiBase" | "memberCanReadChannel"> = defaultWorkbotChannelPostDeps,
) {
  if (member.teamId !== target.teamId) return null
  const { connectionId, slackUserId } = member
  if (!await deps.memberCanReadChannel({ connectionId, slackUserId, channelId: target.channelId })) return null
  const token = await deps.botToken(connectionId, target.teamId)
  const slack = token && await workbotSlackCall(connectionId, token, deps)
  if (!slack) return null
  const info = conversation.safeParse(await slack("conversations.info", { channel: target.channelId }).catch(() => null))
  return info.success && info.data.channel.id === target.channelId ? info.data.channel.name : null
}
