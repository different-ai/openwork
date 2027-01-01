import { and, asc, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import {
  MemberTable,
  PersonalAgentChatTurnTable,
  PersonalAgentConversationTable,
  PersonalAgentRevisionTable,
  PersonalAgentSlackChannelTable,
  PersonalAgentTable,
  SlackAssistantIdentityTable,
  SlackAssistantInstallationTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { personalAgentChatTurnScope } from "../mcp/workbot-turn-limits.js"
import { SlackApiError, slackClient, type SlackCall } from "../slack-assistant/protocol.js"
import { readOrganizationWrittenToolRules } from "../tool-permissions/rules.js"
import { activePersonalAgentMember, personalAgentAccess, type PersonalAgentAccess, type PersonalAgentCaller, type PersonalAgentTransaction } from "./access.js"
import { personalAgentComputerOn } from "./connector-access.js"
import { recordPersonalAgentEvent } from "./events.js"
import { personalAgentSpend } from "./spend.js"

const Binding = PersonalAgentSlackChannelTable
const Installation = SlackAssistantInstallationTable
const Identity = SlackAssistantIdentityTable
const Conversations = PersonalAgentConversationTable
const Turns = PersonalAgentChatTurnTable

export const SLACK_CHANNEL_ID_PATTERN = /^[CG][A-Z0-9]{1,63}$/
export const SLACK_CHANNEL_NAME_PATTERN = /^#?[a-z0-9._-]{1,80}$/
export const slackChannelIdSchema = z.string().regex(SLACK_CHANNEL_ID_PATTERN, "Use the channel's id, such as C0123ABCD.")
export const slackChannelRefSchema = z.string().trim().min(1).max(81).refine(
  (value) => SLACK_CHANNEL_ID_PATTERN.test(value) || (SLACK_CHANNEL_NAME_PATTERN.test(value) && !/^[DUW][A-Z0-9]{1,63}$/.test(value)),
  "Use a channel name like #accounting-help or a channel id like C0123ABCD.",
)
export const slackDisplayNameSchema = z.string().trim().min(1).max(80)

export const personalAgentSlackChannelSchema = z.object({
  channelId: z.string(),
  channelName: z.string().nullable().default(null),
  displayName: z.string().nullable().default(null),
  addedByMemberId: z.string(),
  addedAt: z.iso.datetime(),
})
export const personalAgentSlackChannelListSchema = z.object({ channels: z.array(personalAgentSlackChannelSchema) })
export type PersonalAgentSlackChannel = z.infer<typeof personalAgentSlackChannelSchema>

export const AGENT_SLACK_NO_ACCESS = "You don't have access to this agent."
export const AGENT_SLACK_NOT_ANSWERING = "This agent isn't answering right now."
export const AGENT_SLACK_OVER_BUDGET = "This agent reached its budget for the month, so it did not answer."

type BindingRow = typeof Binding.$inferSelect

function view(row: BindingRow): PersonalAgentSlackChannel {
  return {
    channelId: row.slack_channel_id,
    channelName: row.channel_name ?? null,
    displayName: row.display_name ?? null,
    addedByMemberId: row.created_by_member_id,
    addedAt: row.created_at.toISOString(),
  }
}

function normalizeChannelName(raw: string): string {
  return raw.trim().replace(/^#/, "").toLowerCase()
}

function duplicateEntry(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (("code" in current && current.code === "ER_DUP_ENTRY") || ("errno" in current && current.errno === 1062) || /Duplicate entry|errno 1062/.test(current.message)) return true
  }
  return false
}

async function organizationSlackInstallations(organizationId: DenTypeId<"organization">) {
  const rows = await db.$primary
    .select({ teamId: Installation.teamId, botToken: Installation.botToken })
    .from(Installation)
    .where(and(eq(Installation.organizationId, organizationId), isNotNull(Installation.teamId), isNotNull(Installation.botToken)))
  return rows.flatMap((row) => (row.teamId && row.botToken ? [{ teamId: row.teamId, botToken: row.botToken }] : []))
}

const channelPageSchema = z.object({
  channels: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
})

type SlackClientFactory = (token: string) => SlackCall

let channelLookupSlackFactory: SlackClientFactory = (token) => slackClient(token)

export function setSlackChannelLookupClientForTests(factory: SlackClientFactory | null): void {
  channelLookupSlackFactory = factory ?? ((token) => slackClient(token))
}

async function resolveChannelByName(
  botToken: string,
  wantedName: string,
): Promise<{ status: "found"; channelId: string; channelName: string } | { status: "not_found" | "scope_missing" | "lookup_failed" }> {
  const slack = channelLookupSlackFactory(botToken)
  let cursor = ""
  for (let page = 0; page < 5; page++) {
    try {
      const response = channelPageSchema.parse(await slack("conversations.list", {
        types: "public_channel,private_channel",
        exclude_archived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      }))
      const match = response.channels.find((channel) => channel.name.toLowerCase() === wantedName)
      if (match) return { status: "found", channelId: match.id, channelName: match.name }
      cursor = response.response_metadata?.next_cursor?.trim() ?? ""
      if (!cursor) return { status: "not_found" }
    } catch (error) {
      if (error instanceof SlackApiError && (error.code === "missing_scope" || error.code === "not_allowed_token_type")) {
        return { status: "scope_missing" }
      }
      return { status: "lookup_failed" }
    }
  }
  return { status: "not_found" }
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
  | { status: "slack_not_installed" | "slack_workspace_ambiguous" | "channel_taken" | "channel_not_found" | "scope_missing" | "lookup_failed" }

export async function addPersonalAgentSlackChannel(
  access: Pick<PersonalAgentAccess, "organizationId" | "agentId">,
  caller: PersonalAgentCaller,
  channelRef: string,
  options: { displayName?: string | null } = {},
): Promise<AddPersonalAgentSlackChannel> {
  const organizationId = normalizeDenTypeId("organization", access.organizationId)
  const agentId = normalizeDenTypeId("personalAgent", access.agentId)
  const installations = await organizationSlackInstallations(organizationId)
  if (installations.length === 0) return { status: "slack_not_installed" }
  if (installations.length > 1) return { status: "slack_workspace_ambiguous" }
  const installation = installations[0]
  if (!installation) return { status: "slack_not_installed" }
  const teamId = installation.teamId

  let channelId = channelRef.trim()
  let channelName: string | null = null
  if (!SLACK_CHANNEL_ID_PATTERN.test(channelId)) {
    const wanted = normalizeChannelName(channelId)
    const resolved = await resolveChannelByName(installation.botToken, wanted)
    if (resolved.status !== "found") {
      return { status: resolved.status === "not_found" ? "channel_not_found" : resolved.status }
    }
    channelId = resolved.channelId
    channelName = resolved.channelName
  }

  const displayName = options.displayName === undefined ? undefined : options.displayName ? options.displayName.trim() : null
  const channel = and(eq(Binding.slack_team_id, teamId), eq(Binding.slack_channel_id, channelId))
  try {
    return await db.transaction(async (tx) => {
      const [lockedInstallation] = await tx.select().from(Installation).where(eq(Installation.teamId, teamId)).for("update")
      if (lockedInstallation?.organizationId !== organizationId || lockedInstallation.botToken !== installation.botToken) {
        return { status: "slack_not_installed" } as const
      }
      const [existing, competing] = await tx.select().from(Binding).where(channel).limit(2).for("update")
      if (competing) return { status: "channel_taken" } as const
      if (existing) {
        if (existing.organization_id === organizationId && existing.agent_id === agentId) {
          const nextName = channelName ?? existing.channel_name
          const nextDisplay = displayName === undefined ? existing.display_name : displayName
          if (nextName !== existing.channel_name || nextDisplay !== existing.display_name) {
            await tx.update(Binding).set({ channel_name: nextName, display_name: nextDisplay, updated_at: new Date() }).where(eq(Binding.id, existing.id))
            const [updated] = await tx.select().from(Binding).where(eq(Binding.id, existing.id)).limit(1)
            return { status: "added", channel: view(updated ?? existing) } as const
          }
          return { status: "unchanged", channel: view(existing) } as const
        }
        return { status: "channel_taken" } as const
      }
      const id = createDenTypeId("personalAgentSlackChannel")
      await tx.insert(Binding).values({
        id,
        organization_id: organizationId,
        agent_id: agentId,
        slack_team_id: teamId,
        slack_channel_id: channelId,
        channel_name: channelName,
        display_name: displayName ?? null,
        created_by_member_id: normalizeDenTypeId("member", caller.memberId),
      })
      await recordPersonalAgentEvent({
        organizationId,
        agentId,
        actorMemberId: caller.memberId,
        action: "slack_channel.added",
        detail: { channel: channelId, ...(channelName ? { channelName } : {}), ...(displayName ? { displayName } : {}) },
      }, tx)
      const [created] = await tx.select().from(Binding).where(eq(Binding.id, id)).limit(1)
      if (!created) throw new Error("personal_agent_slack_channel_missing")
      return { status: "added", channel: view(created) } as const
    })
  } catch (error) {
    if (duplicateEntry(error)) return { status: "channel_taken" }
    throw error
  }
}

export async function removePersonalAgentSlackChannel(access: Pick<PersonalAgentAccess, "organizationId" | "agentId">, caller: PersonalAgentCaller, channelRef: string): Promise<boolean> {
  const organizationId = normalizeDenTypeId("organization", access.organizationId)
  const agentId = normalizeDenTypeId("personalAgent", access.agentId)
  const isId = SLACK_CHANNEL_ID_PATTERN.test(channelRef.trim())
  const target = isId ? channelRef.trim() : normalizeChannelName(channelRef)
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: Binding.id, channelId: Binding.slack_channel_id }).from(Binding)
      .where(and(
        eq(Binding.organization_id, organizationId),
        eq(Binding.agent_id, agentId),
        isId ? eq(Binding.slack_channel_id, target) : eq(Binding.channel_name, target),
      )).for("update")
    if (rows.length === 0) return false
    for (const row of rows) await tx.delete(Binding).where(eq(Binding.id, row.id))
    const removedChannel = rows[0]?.channelId ?? target
    await recordPersonalAgentEvent({ organizationId, agentId, actorMemberId: caller.memberId, action: "slack_channel.removed", detail: { channel: removedChannel } }, tx)
    return true
  })
}

export async function removeArchivedAgentSlackChannels(tx: PersonalAgentTransaction, organizationId: string, agentId: string): Promise<void> {
  await tx.delete(Binding).where(and(
    eq(Binding.organization_id, normalizeDenTypeId("organization", organizationId)),
    eq(Binding.agent_id, normalizeDenTypeId("personalAgent", agentId)),
  ))
}

export type AcceptedAgentSlackMention = {
  claimed: true
  outcome: "accepted"
  agentId: DenTypeId<"personalAgent">
  agentName: string
  displayName: string
  brief: string
  organizationRules: string
  computer: boolean
  turnId: DenTypeId<"personalAgentChatTurn">
  mcpScopes: string[]
  memberId: DenTypeId<"member">
}

export type AgentSlackMention =
  | { claimed: false }
  | { claimed: true; outcome: "unknown_speaker" | "no_access" | "not_answering" | "over_budget"; text: string }
  | AcceptedAgentSlackMention

export async function claimAgentSlackMention(input: {
  organizationId: DenTypeId<"organization">
  connectionId: DenTypeId<"externalMcpConnection">
  teamId: string
  channelId: string
  slackUserId: string
  eventId?: string
  messageText?: string
}, requireCurrentEvent: (tx: PersonalAgentTransaction) => Promise<void>): Promise<AgentSlackMention> {
  const [binding, competing] = await db.$primary
    .select({ organizationId: Binding.organization_id, agentId: Binding.agent_id, displayName: Binding.display_name })
    .from(Binding)
    .where(and(
      eq(Binding.slack_team_id, input.teamId),
      eq(Binding.slack_channel_id, input.channelId),
    ))
    .limit(2)
  if (competing) return { claimed: true, outcome: "not_answering", text: AGENT_SLACK_NOT_ANSWERING }
  if (!binding || binding.organizationId !== input.organizationId || !isDenTypeId("personalAgent", binding.agentId)) return { claimed: false }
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

  const [definition] = await db.$primary
    .select({
      name: PersonalAgentTable.name,
      brief: PersonalAgentRevisionTable.brief,
      ownerBudget: PersonalAgentRevisionTable.monthly_budget_micros,
      adminBudget: PersonalAgentTable.admin_monthly_budget_micros,
    })
    .from(PersonalAgentTable)
    .innerJoin(PersonalAgentRevisionTable, eq(PersonalAgentRevisionTable.id, PersonalAgentTable.current_revision_id))
    .where(and(
      eq(PersonalAgentTable.id, binding.agentId),
      eq(PersonalAgentTable.organization_id, input.organizationId),
      eq(PersonalAgentTable.state, "active"),
      isNull(PersonalAgentTable.paused_at),
    ))
    .limit(1)
  if (!definition) return { claimed: true, outcome: "not_answering", text: AGENT_SLACK_NOT_ANSWERING }

  const spend = await personalAgentSpend(input.organizationId, [{
    agentId: binding.agentId,
    ownerBudgetMicros: definition.ownerBudget,
    adminBudgetMicros: definition.adminBudget,
  }])
  if (spend.get(binding.agentId)?.overBudget) {
    return { claimed: true, outcome: "over_budget", text: AGENT_SLACK_OVER_BUDGET }
  }

  const clientMessageId = `slack_${input.eventId ?? createDenTypeId("personalAgentChatTurn")}`.slice(0, 120)
  const storedMessage = (input.messageText ?? "Slack channel mention").slice(0, 8_000)
  const turnId = await db.transaction(async (tx) => {
    await requireCurrentEvent(tx)
    const scope = and(
      eq(Conversations.organization_id, input.organizationId),
      eq(Conversations.agent_id, binding.agentId),
      eq(Conversations.member_id, speaker.memberId),
    )
    let [conversation] = await tx.select().from(Conversations).where(scope).limit(1).for("update")
    if (!conversation) {
      const now = new Date()
      conversation = {
        id: createDenTypeId("personalAgentChat"),
        organization_id: input.organizationId,
        agent_id: binding.agentId,
        member_id: speaker.memberId,
        created_at: now,
        updated_at: now,
      }
      await tx.insert(Conversations).values(conversation)
    }
    const [existing] = await tx.select({ id: Turns.id }).from(Turns)
      .where(and(eq(Turns.conversation_id, conversation.id), eq(Turns.client_message_id, clientMessageId)))
      .limit(1)
    if (existing) return existing.id
    const now = new Date()
    const id = createDenTypeId("personalAgentChatTurn")
    await tx.insert(Turns).values({
      id,
      conversation_id: conversation.id,
      client_message_id: clientMessageId,
      message: storedMessage,
      status: "running",
      reply: null,
      error: null,
      finished_at: null,
      created_at: now,
      updated_at: now,
    })
    return id
  })

  const mcpScopes = [personalAgentChatTurnScope(turnId)]
  const [organizationRules, computer] = await Promise.all([
    readOrganizationWrittenToolRules(input.organizationId, { fresh: true }),
    personalAgentComputerOn({ scopes: new Set(mcpScopes), organizationId: input.organizationId, memberId: speaker.memberId }),
  ])
  await recordPersonalAgentEvent({
    organizationId: access.organizationId,
    agentId: access.agentId,
    actorMemberId: speaker.memberId,
    action: "slack_channel.mention",
    detail: { channel: input.channelId, answered: true },
  })
  return {
    claimed: true,
    outcome: "accepted",
    agentId: binding.agentId,
    agentName: definition.name,
    displayName: binding.displayName ?? definition.name,
    brief: definition.brief,
    organizationRules: organizationRules.trim(),
    computer,
    turnId,
    mcpScopes,
    memberId: speaker.memberId,
  }
}

export async function settleAgentSlackTurn(turnId: string, outcome: { ok: boolean; reply?: string | null; error?: string | null }): Promise<void> {
  if (!isDenTypeId("personalAgentChatTurn", turnId)) return
  await db.update(Turns).set({
    status: outcome.ok ? "succeeded" : "failed",
    reply: outcome.ok ? (outcome.reply ?? null) : null,
    error: outcome.ok ? null : (outcome.error ?? "slack_channel_run_failed").slice(0, 160),
    finished_at: new Date(),
  }).where(and(eq(Turns.id, normalizeDenTypeId("personalAgentChatTurn", turnId)), eq(Turns.status, "running")))
}
