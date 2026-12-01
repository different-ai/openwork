import { and, asc, eq, isNotNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, PersonalAgentSlackChannelTable, SlackAssistantIdentityTable, SlackAssistantInstallationTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { activePersonalAgentMember, personalAgentAccess, type PersonalAgentAccess, type PersonalAgentCaller, type PersonalAgentTransaction } from "./access.js"
import { recordPersonalAgentEvent } from "./events.js"

const Binding = PersonalAgentSlackChannelTable
const Installation = SlackAssistantInstallationTable
const Identity = SlackAssistantIdentityTable

export const slackChannelIdSchema = z.string().regex(/^[CG][A-Z0-9]{1,63}$/, "Use the channel's id, such as C0123ABCD.")

export const personalAgentSlackChannelSchema = z.object({
  channelId: z.string(),
  addedByMemberId: z.string(),
  addedAt: z.iso.datetime(),
})
export const personalAgentSlackChannelListSchema = z.object({ channels: z.array(personalAgentSlackChannelSchema) })
export type PersonalAgentSlackChannel = z.infer<typeof personalAgentSlackChannelSchema>

export const AGENT_SLACK_NO_ACCESS = "You don't have access to this agent."
export const AGENT_SLACK_NOT_ANSWERING = "This agent isn't answering right now."
export const AGENT_SLACK_NOT_BUILT = "Agents can't answer in Slack channels yet, so nothing was run for this message."

type BindingRow = typeof Binding.$inferSelect

function view(row: BindingRow): PersonalAgentSlackChannel {
  return { channelId: row.slack_channel_id, addedByMemberId: row.created_by_member_id, addedAt: row.created_at.toISOString() }
}

function duplicateEntry(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (("code" in current && current.code === "ER_DUP_ENTRY") || ("errno" in current && current.errno === 1062) || /Duplicate entry|errno 1062/.test(current.message)) return true
  }
  return false
}

async function organizationSlackTeams(organizationId: DenTypeId<"organization">): Promise<string[]> {
  const rows = await db.$primary.select({ teamId: Installation.teamId }).from(Installation)
    .where(and(eq(Installation.organizationId, organizationId), isNotNull(Installation.teamId), isNotNull(Installation.botToken)))
  return rows.flatMap((row) => (row.teamId ? [row.teamId] : []))
}

export async function listPersonalAgentSlackChannels(access: Pick<PersonalAgentAccess, "organizationId" | "agentId">): Promise<PersonalAgentSlackChannel[]> {
  const rows = await db.$primary.select().from(Binding).where(and(
    eq(Binding.organization_id, normalizeDenTypeId("organization", access.organizationId)),
    eq(Binding.agent_id, normalizeDenTypeId("personalAgent", access.agentId)),
  )).orderBy(asc(Binding.created_at), asc(Binding.id))
  return rows.map(view)
}

export type AddPersonalAgentSlackChannel =
  | { status: "added" | "unchanged"; channel: PersonalAgentSlackChannel }
  | { status: "slack_not_installed" | "slack_workspace_ambiguous" | "channel_taken" }

export async function addPersonalAgentSlackChannel(access: Pick<PersonalAgentAccess, "organizationId" | "agentId">, caller: PersonalAgentCaller, channelId: string): Promise<AddPersonalAgentSlackChannel> {
  const organizationId = normalizeDenTypeId("organization", access.organizationId)
  const agentId = normalizeDenTypeId("personalAgent", access.agentId)
  const teams = await organizationSlackTeams(organizationId)
  if (teams.length === 0) return { status: "slack_not_installed" }
  if (teams.length > 1) return { status: "slack_workspace_ambiguous" }
  const teamId = teams[0]
  const channel = and(eq(Binding.slack_team_id, teamId), eq(Binding.slack_channel_id, channelId))
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(Binding).where(channel).limit(1).for("update")
      if (existing) {
        if (existing.organization_id === organizationId && existing.agent_id === agentId) return { status: "unchanged", channel: view(existing) } as const
        return { status: "channel_taken" } as const
      }
      const id = createDenTypeId("personalAgentSlackChannel")
      await tx.insert(Binding).values({
        id,
        organization_id: organizationId,
        agent_id: agentId,
        slack_team_id: teamId,
        slack_channel_id: channelId,
        created_by_member_id: normalizeDenTypeId("member", caller.memberId),
      })
      await recordPersonalAgentEvent({ organizationId, agentId, actorMemberId: caller.memberId, action: "slack_channel.added", detail: { channel: channelId } }, tx)
      const [created] = await tx.select().from(Binding).where(eq(Binding.id, id)).limit(1)
      if (!created) throw new Error("personal_agent_slack_channel_missing")
      return { status: "added", channel: view(created) } as const
    })
  } catch (error) {
    if (duplicateEntry(error)) return { status: "channel_taken" }
    throw error
  }
}

export async function removePersonalAgentSlackChannel(access: Pick<PersonalAgentAccess, "organizationId" | "agentId">, caller: PersonalAgentCaller, channelId: string): Promise<boolean> {
  const organizationId = normalizeDenTypeId("organization", access.organizationId)
  const agentId = normalizeDenTypeId("personalAgent", access.agentId)
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: Binding.id }).from(Binding)
      .where(and(eq(Binding.organization_id, organizationId), eq(Binding.agent_id, agentId), eq(Binding.slack_channel_id, channelId))).for("update")
    if (rows.length === 0) return false
    for (const row of rows) await tx.delete(Binding).where(eq(Binding.id, row.id))
    await recordPersonalAgentEvent({ organizationId, agentId, actorMemberId: caller.memberId, action: "slack_channel.removed", detail: { channel: channelId } }, tx)
    return true
  })
}

export async function removeArchivedAgentSlackChannels(tx: PersonalAgentTransaction, organizationId: string, agentId: string): Promise<void> {
  await tx.delete(Binding).where(and(
    eq(Binding.organization_id, normalizeDenTypeId("organization", organizationId)),
    eq(Binding.agent_id, normalizeDenTypeId("personalAgent", agentId)),
  ))
}

export type AgentSlackMention =
  | { claimed: false }
  | { claimed: true; outcome: "unknown_speaker" | "no_access" | "not_answering" | "accepted"; text: string }

export async function claimAgentSlackMention(input: {
  organizationId: DenTypeId<"organization">
  connectionId: DenTypeId<"externalMcpConnection">
  teamId: string
  channelId: string
  slackUserId: string
}): Promise<AgentSlackMention> {
  const [binding] = await db.$primary.select({ agentId: Binding.agent_id }).from(Binding).where(and(
    eq(Binding.organization_id, input.organizationId),
    eq(Binding.slack_team_id, input.teamId),
    eq(Binding.slack_channel_id, input.channelId),
  )).limit(1)
  if (!binding || !isDenTypeId("personalAgent", binding.agentId)) return { claimed: false }
  const [speaker] = await db.$primary.select({ memberId: MemberTable.id }).from(Identity)
    .innerJoin(MemberTable, eq(MemberTable.id, Identity.memberId))
    .where(and(
      eq(Identity.connectionId, input.connectionId),
      eq(Identity.teamId, input.teamId),
      eq(Identity.slackUserId, input.slackUserId),
      eq(MemberTable.organizationId, input.organizationId),
      activePersonalAgentMember(),
    )).limit(1)
  if (!speaker) return { claimed: true, outcome: "unknown_speaker", text: AGENT_SLACK_NO_ACCESS }
  const access = await personalAgentAccess({ organizationId: input.organizationId, memberId: speaker.memberId }, binding.agentId, true)
  if (!access) return { claimed: true, outcome: "no_access", text: AGENT_SLACK_NO_ACCESS }
  if (access.state !== "active" || access.pausedAt !== null) return { claimed: true, outcome: "not_answering", text: AGENT_SLACK_NOT_ANSWERING }
  await recordPersonalAgentEvent({
    organizationId: access.organizationId,
    agentId: access.agentId,
    actorMemberId: speaker.memberId,
    action: "slack_channel.mention",
    detail: { channel: input.channelId, answered: false },
  })
  return { claimed: true, outcome: "accepted", text: AGENT_SLACK_NOT_BUILT }
}
