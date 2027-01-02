import { randomUUID } from "node:crypto"
import { and, asc, desc, count, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from "@openwork-ee/den-db/drizzle"
import {
  SlackAssistantInstallationTable as Installation,
  SlackAssistantIdentityTable as Identity,
  SlackAssistantEventTable as Event,
  SlackAssistantThreadTable as Thread,
  SlackAssistantOAuthStateTable as State,
  ConnectedAccountTable,
  ExternalMcpConnectionTable,
  MemberTable,
  OrganizationTable,
  PersonalAgentSlackChannelTable as AgentChannel,
} from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import {
  getExternalMcpConnection,
  memberCanUseExternalMcpConnection,
  readConnectedAccountForExternalMcpIdentity,
  type ExternalMcpConnectionRow,
} from "../capability-sources/external-mcp-connections.js"
import { listTeamsForMember } from "../orgs.js"
import { canUseSlackAssistant, isSandboxSlackToken, scopeKey, SLACK_CHOICE_PRESSED, slackClient, slackEventSchema, type SlackCall, type SlackEvent } from "./protocol.js"
import { sandboxSlackApiBase } from "./sandbox-api.js"
import { CLAIMABLE_STATUSES, THREAD_ACTIVE_STATUSES } from "./statuses.js"

export type InstallationRow = typeof Installation.$inferSelect
export type EventRow = typeof Event.$inferSelect
export type ThreadRow = typeof Thread.$inferSelect
type SlackTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type SlackIdentity = typeof Identity.$inferSelect

async function retireSlackWork(
  tx: SlackTransaction,
  connectionId: InstallationRow["connectionId"],
  identity?: Pick<SlackIdentity, "teamId" | "slackUserId">,
) {
  const eventScope = and(
    eq(Event.connectionId, connectionId),
    identity ? eq(Event.teamId, identity.teamId) : undefined,
    identity ? eq(Event.slackUserId, identity.slackUserId) : undefined,
  )
  await tx.update(Event).set({
    status: "expired", cancelled: true, leaseOwner: null, leaseUntil: null,
    payload: JSON.stringify({ type: "expired" }), checkpoint: null,
  }).where(and(eventScope, inArray(Event.status, [...CLAIMABLE_STATUSES, "awaiting_link", "web_review", "web_sending", "web_sent", "context"])))
  await tx.update(Thread).set({ activeEventId: null }).where(and(
    eq(Thread.connectionId, connectionId),
    identity
      ? inArray(Thread.activeEventId, tx.select({ id: Event.id }).from(Event).where(and(eventScope, eq(Event.status, "expired"))))
      : isNotNull(Thread.activeEventId),
  ))
}
export async function getInstallation(connectionId: DenTypeId<"externalMcpConnection">, database: typeof db.$primary = db) {
  return (await database.select().from(Installation).where(eq(Installation.connectionId, connectionId)).limit(1))[0] ?? null
}
export function isSlackConnection(connection: ExternalMcpConnectionRow) {
  return (
    connection.credentialMode === "per_member" &&
    connection.authType === "oauth" &&
    connection.oauthIssuerReviewRequiredAt === null &&
    new URL(connection.url).hostname === "mcp.slack.com"
  )
}
export function isSlackAssistantConnection(connection: ExternalMcpConnectionRow, installation: Pick<InstallationRow, "botToken"> | null | undefined) {
  if (isSlackConnection(connection)) return true
  return (
    isSandboxSlackToken(installation?.botToken) &&
    connection.credentialMode === "per_member" &&
    connection.authType === "oauth" &&
    connection.oauthIssuerReviewRequiredAt === null
  )
}
export async function installationSlackCall(installation: InstallationRow, token: string, client: (token: string) => SlackCall = slackClient): Promise<SlackCall | null> {
  if (!isSandboxSlackToken(installation.botToken)) return client(token)
  const baseUrl = await sandboxSlackApiBase(installation.connectionId)
  return baseUrl ? slackClient(token, fetch, baseUrl) : null
}

export async function bindSlackOAuthMember(
  connection: ExternalMcpConnectionRow,
  memberId: DenTypeId<"member">,
  client: (token: string) => SlackCall = slackClient,
  { allowRelink = false } = {},
) {
  const installation = await getInstallation(connection.id, db.$primary)
  if (!isSlackAssistantConnection(connection, installation)) return false
  if (!installation?.teamId || !installation.botToken) return false
  const account = await readConnectedAccountForExternalMcpIdentity({ connection, orgMembershipId: memberId })
  const verifiedAccount = account.current ? account.value : null
  if (!verifiedAccount?.accessToken) throw new Error("slack_assistant_account_changed")
  const slack = await installationSlackCall(installation, verifiedAccount.accessToken, client)
  if (!slack) throw new Error("slack_assistant_verification_unavailable")
  const actor = z
    .object({ user_id: z.string().min(1), team_id: z.string().min(1), bot_id: z.string().optional() })
    .parse(await slack("auth.test", {}))
  if (actor.bot_id || actor.team_id !== installation.teamId) throw new Error("slack_assistant_wrong_workspace")
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(ExternalMcpConnectionTable)
      .where(eq(ExternalMcpConnectionTable.id, connection.id))
      .for("update")
    if (!current || current.organizationId !== connection.organizationId || current.url !== connection.url)
      throw new Error("slack_assistant_connection_changed")
    const installed = await lockSlackInstallation(tx, connection.id)
    if (!installed || !isSlackAssistantConnection(current, installed) || installed.teamId !== actor.team_id
      || installed.organizationId !== current.organizationId || installed.botToken !== installation.botToken)
      throw new Error("slack_assistant_connection_changed")
    const [existing] = await tx.select().from(Identity).where(and(
      eq(Identity.connectionId, current.id),
      eq(Identity.teamId, actor.team_id),
      eq(Identity.slackUserId, actor.user_id),
    )).for("update")
    const replacing = existing && existing.memberId !== memberId
    const members = await tx.select().from(MemberTable).where(and(
      eq(MemberTable.organizationId, current.organizationId),
      inArray(MemberTable.id, replacing ? [memberId, existing.memberId] : [memberId]),
    )).orderBy(asc(MemberTable.id)).for("update")
    const member = members.find((row) => row.id === memberId)
    if (!member?.userId || member.removedAt !== null) throw new Error("slack_assistant_inactive_member")
    if (replacing && (!allowRelink || members.some((row) => row.id === existing.memberId && row.removedAt === null)))
      throw new Error("slack_assistant_identity_already_bound")

    const [saved] = await tx.select().from(ConnectedAccountTable).where(and(
      eq(ConnectedAccountTable.organizationId, current.organizationId),
      eq(ConnectedAccountTable.orgMembershipId, memberId),
      eq(ConnectedAccountTable.providerId, current.id),
    )).for("update")
    if (!saved || saved.id !== verifiedAccount.id || saved.accessToken !== verifiedAccount.accessToken)
      throw new Error("slack_assistant_account_changed")

    if (existing?.memberId !== memberId) {
      const [previous] = await tx.select().from(Identity).where(and(
        eq(Identity.connectionId, current.id), eq(Identity.memberId, memberId),
      )).for("update")
      if (previous) {
        await retireSlackWork(tx, current.id, previous)
        await tx.delete(Identity).where(eq(Identity.id, previous.id))
      }
      if (replacing) {
        await retireSlackWork(tx, current.id, existing)
        await tx.update(Identity).set({ memberId, createdAt: new Date() }).where(eq(Identity.id, existing.id))
        return true
      }
      await tx.insert(Identity).values({
        id: scopeKey(current.id, actor.team_id, actor.user_id),
        connectionId: current.id,
        memberId,
        teamId: actor.team_id,
        slackUserId: actor.user_id,
      })
    }
    await tx
      .update(Event)
      .set({ status: "pending", availableAt: new Date() })
      .where(
        and(
          eq(Event.connectionId, connection.id),
          eq(Event.teamId, actor.team_id),
          eq(Event.slackUserId, actor.user_id),
          eq(Event.status, "awaiting_link"),
          gt(Event.createdAt, new Date(Date.now() - 15 * 60_000)),
        ),
      )
    return true
  })
}

const LINK_BACKFILL_INTERVAL_MS = 10 * 60_000
const LINK_BACKFILL_MAX_MEMBERS = 200
const lastLinkBackfill = new Map<string, number>()

export async function linkConnectedSlackMembers(installation: InstallationRow, client: (token: string) => SlackCall = slackClient, now = Date.now) {
  const last = lastLinkBackfill.get(installation.connectionId)
  if (last !== undefined && now() - last < LINK_BACKFILL_INTERVAL_MS) return 0
  lastLinkBackfill.set(installation.connectionId, now())
  const connection = await getExternalMcpConnection({
    organizationId: installation.organizationId,
    connectionId: installation.connectionId,
  })
  if (!connection || !isSlackAssistantConnection(connection, installation) || !installation.teamId) return 0
  const [accounts, linked] = await Promise.all([
    db
      .select({ memberId: ConnectedAccountTable.orgMembershipId })
      .from(ConnectedAccountTable)
      .where(
        and(
          eq(ConnectedAccountTable.organizationId, installation.organizationId),
          eq(ConnectedAccountTable.providerId, installation.connectionId),
        ),
      )
      .limit(LINK_BACKFILL_MAX_MEMBERS),
    db.select({ memberId: Identity.memberId }).from(Identity).where(eq(Identity.connectionId, installation.connectionId)),
  ])
  const alreadyLinked = new Set(linked.map((row) => row.memberId))
  let count = 0
  for (const { memberId } of accounts) {
    if (alreadyLinked.has(memberId)) continue
    try {
      if (await bindSlackOAuthMember(connection, memberId, client)) count += 1
    } catch {
    }
  }
  return count
}

export async function resolveSlackActor(installation: InstallationRow, slackUserId: string) {
  const connection = await getExternalMcpConnection({
    organizationId: installation.organizationId,
    connectionId: installation.connectionId,
  })
  if (!connection || !isSlackAssistantConnection(connection, installation)) return null
  const identities = await db.$primary
    .select()
    .from(Identity)
    .where(
      and(
        eq(Identity.connectionId, installation.connectionId),
        eq(Identity.teamId, installation.teamId ?? ""),
        eq(Identity.slackUserId, slackUserId),
      ),
    )
    .limit(1)
  const identity = identities[0]
  if (!identity) return null
  const members = await db.$primary
    .select()
    .from(MemberTable)
    .where(
      and(
        eq(MemberTable.id, identity.memberId),
        eq(MemberTable.organizationId, installation.organizationId),
        isNull(MemberTable.removedAt),
      ),
    )
    .limit(1)
  const member = members[0]
  if (!member?.userId) return null
  const [organizations, teams, account] = await Promise.all([
    db.select().from(OrganizationTable).where(eq(OrganizationTable.id, installation.organizationId)).limit(1),
    listTeamsForMember({ organizationId: installation.organizationId, memberId: member.id }),
    readConnectedAccountForExternalMcpIdentity({ connection, orgMembershipId: member.id }),
  ])
  const organization = organizations[0]
  const granted = await memberCanUseExternalMcpConnection({
    connectionId: connection.id,
    orgMembershipId: member.id,
    teamIds: teams.map((t) => t.id),
  })
  if (
    !organization ||
    !canUseSlackAssistant({
      enabled: installation.enabled,
      individualAccounts: true,
      activeMember: true,
      granted,
      connected: account.current && Boolean(account.value?.accessToken),
    }) ||
    !account.current ||
    !account.value?.accessToken
  )
    return null
  return {
    memberId: member.id,
    userId: member.userId,
    organizationId: organization.id,
    connection,
    userToken: account.value.accessToken,
  }
}
export type SlackActor = NonNullable<Awaited<ReturnType<typeof resolveSlackActor>>>

type SlackEventInstallation = Pick<InstallationRow, "connectionId" | "teamId" | "botToken">

export async function enqueueSlackEvent(installation: SlackEventInstallation, eventId: string, event: SlackEvent) {
  return (await recordSlackEventOnce(installation, eventId, event))?.id ?? null
}

export async function recordSlackEventOnce(
  installation: SlackEventInstallation,
  eventId: string,
  event: SlackEvent,
  source?: EventRow,
): Promise<{ id: string; created: boolean; event: SlackEvent } | null> {
  const id = scopeKey(installation.connectionId, eventId)
  return db.transaction(async (tx) => {
    const current = await lockSlackInstallation(tx, installation.connectionId)
    if (!current?.botToken || current.botToken !== installation.botToken || current.teamId !== installation.teamId) return null
    if (source) await requireSlackLease(tx, source)
    const existing = (await tx.select({ id: Event.id, payload: Event.payload }).from(Event).where(eq(Event.id, id)).limit(1))[0]
    if (existing) {
      const stored = slackEventSchema.safeParse(JSON.parse(existing.payload))
      return { id: existing.id, created: false, event: stored.success ? stored.data : event }
    }
    const minute = new Date(Date.now() - 60_000)
    const [total] = await tx
      .select({ total: count() })
      .from(Event)
      .where(and(eq(Event.connectionId, installation.connectionId), gt(Event.createdAt, minute)))
    const [member] = await tx
      .select({ total: count() })
      .from(Event)
      .where(
        and(
          eq(Event.connectionId, installation.connectionId),
          eq(Event.slackUserId, event.user ?? ""),
          gt(Event.createdAt, minute),
        ),
      )
    const invocation = event.type === "app_mention" || event.type === "message" || event.type === SLACK_CHOICE_PRESSED
    if (invocation && ((total?.total ?? 0) >= 120 || (member?.total ?? 0) >= 10)) return null
    await tx.insert(Event).values({
      id,
      connectionId: installation.connectionId,
      teamId: installation.teamId ?? "",
      slackUserId: event.user ?? "",
      channelId: event.channel ?? "",
      threadTs: event.thread_ts ?? event.ts ?? "",
      payload: JSON.stringify(event),
      createdAt: new Date(),
      availableAt: new Date(),
    })
    return { id, created: true, event }
  })
}


export async function claimSlackEvent(): Promise<EventRow | null> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const rows = await tx
      .select()
      .from(Event)
      .where(
        and(
          inArray(Event.status, CLAIMABLE_STATUSES),
          lte(Event.availableAt, now),
          or(isNull(Event.leaseUntil), lte(Event.leaseUntil, now)),
        ),
      )
      .orderBy(asc(Event.availableAt))
      .limit(1)
      .for("update", { skipLocked: true })
    const event = rows[0]
    if (!event) return null
    const leaseOwner = randomUUID()
    await tx
      .update(Event)
      .set({ leaseOwner, leaseUntil: new Date(Date.now() + 120_000) })
      .where(eq(Event.id, event.id))
    return { ...event, leaseOwner }
  })
}
export async function checkpointEvent(
  event: EventRow,
  changes: Partial<Pick<EventRow, "checkpoint" | "status" | "cancelled" | "attempts">>,
  delayMs = 0,
) {
  await db
    .update(Event)
    .set({ ...changes, availableAt: new Date(Date.now() + delayMs), leaseUntil: null, leaseOwner: null })
    .where(and(eq(Event.id, event.id), eq(Event.leaseOwner, event.leaseOwner ?? "")))
}
export async function requireSlackLease(tx: SlackTransaction, event: EventRow) {
  const [current] = await tx.select({ status: Event.status }).from(Event).where(and(
    eq(Event.id, event.id), eq(Event.leaseOwner, event.leaseOwner ?? ""), gt(Event.leaseUntil, new Date()),
  )).for("update")
  if (!current) throw new SlackLeaseLostError()
  return current
}

export async function lockSlackThread(event: EventRow, actor: SlackActor) {
  const id = scopeKey(event.connectionId, event.teamId, event.channelId, event.threadTs, actor.memberId)
  return db.transaction(async (tx) => {
    await requireSlackLease(tx, event)
    await tx
      .insert(Thread)
      .values({
        id,
        connectionId: event.connectionId,
        memberId: actor.memberId,
        channelId: event.channelId,
        threadTs: event.threadTs,
      })
      .onDuplicateKeyUpdate({ set: { id } })
    const thread = (await tx.select().from(Thread).where(eq(Thread.id, id)).for("update"))[0]
    if (!thread) return { thread: null, busy: false }
    if (thread.activeEventId && thread.activeEventId !== event.id) return { thread: null, busy: true }
    if (thread.activeEventId !== event.id) {
      const older = await tx
        .select({ id: Event.id })
        .from(Event)
        .where(
          and(
            eq(Event.connectionId, event.connectionId),
            eq(Event.slackUserId, event.slackUserId),
            eq(Event.channelId, event.channelId),
            eq(Event.threadTs, event.threadTs),
            inArray(Event.status, THREAD_ACTIVE_STATUSES),
            eq(Event.cancelled, false),
            or(lt(Event.createdAt, event.createdAt), and(eq(Event.createdAt, event.createdAt), lt(Event.id, event.id))),
          ),
        )
        .limit(1)
      if (older.length) return { thread: null, busy: false }
    }
    await tx.update(Thread).set({ activeEventId: event.id }).where(eq(Thread.id, id))
    return { thread, busy: false }
  })
}
export async function releaseSlackThread(event: EventRow) {
  await renewSlackLease(event)
  await db.update(Thread).set({ activeEventId: null }).where(eq(Thread.activeEventId, event.id))
}
export async function saveSlackSession(threadId: string, sessionId: string) {
  await db.update(Thread).set({ sessionId, workspaceId: "headless" }).where(eq(Thread.id, threadId))
}
export async function clearSlackSession(threadId: string) {
  await db.update(Thread).set({ sessionId: null, workspaceId: null }).where(eq(Thread.id, threadId))
}
export async function cancelSlackThread(installation: InstallationRow, event: SlackEvent, source: EventRow) {
  if (!event.user || !event.channel || !event.thread_ts) return
  const user = event.user
  await db.transaction(async (tx) => {
    await lockSlackInstallation(tx, installation.connectionId)
    await requireSlackLease(tx, source)
    const candidates = await tx.select().from(Event).where(and(
      eq(Event.connectionId, installation.connectionId),
      eq(Event.teamId, source.teamId),
      eq(Event.slackUserId, user),
      inArray(Event.status, THREAD_ACTIVE_STATUSES),
    ))
    const matches = candidates.filter((candidate) => {
      const output = z
        .object({ channel: z.string().optional(), threadTs: z.string().optional() })
        .safeParse(candidate.checkpoint ? JSON.parse(candidate.checkpoint) : {})
      const matchesSource = candidate.channelId === event.channel && candidate.threadTs === event.thread_ts
      const matchesOutput = output.success && output.data.channel === event.channel && output.data.threadTs === event.thread_ts
      return matchesSource || matchesOutput
    })
    const running = matches.filter((candidate) => candidate.status === "running")
    for (const candidate of running.length ? running : matches)
      await tx.update(Event).set({ cancelled: true, availableAt: new Date() }).where(eq(Event.id, candidate.id))
  })
}

async function lockSlackInstallation(tx: SlackTransaction, connectionId: DenTypeId<"externalMcpConnection">) {
  const [installation] = await tx.select().from(Installation).where(eq(Installation.connectionId, connectionId)).for("update")
  return installation
}

export async function revokeSlackInstallation(connectionId: DenTypeId<"externalMcpConnection">) {
  await db.transaction(async (tx) => {
    await tx.select({ id: ExternalMcpConnectionTable.id }).from(ExternalMcpConnectionTable)
      .where(eq(ExternalMcpConnectionTable.id, connectionId)).for("update")
    const installation = await lockSlackInstallation(tx, connectionId)
    if (!installation) return
    if (installation.teamId)
      await tx.delete(AgentChannel).where(and(
        eq(AgentChannel.organization_id, installation.organizationId), eq(AgentChannel.slack_team_id, installation.teamId),
      ))
    await tx.update(Installation).set({ enabled: false, botToken: null }).where(eq(Installation.connectionId, connectionId))
    await tx.delete(Identity).where(eq(Identity.connectionId, connectionId))
    await retireSlackWork(tx, connectionId)
  })
}

function updatedRows(result: unknown): number {
  if (Array.isArray(result)) return updatedRows(result[0])
  if (!result || typeof result !== "object") return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  if ("affectedRows" in result && typeof result.affectedRows === "number") return result.affectedRows
  return 0
}

export async function reserveWebReply(event: EventRow) {
  const result = await db.update(Event).set({ status: "web_sending" }).where(and(
    eq(Event.id, event.id), eq(Event.status, "web_review"), eq(Event.cancelled, false),
    gt(Event.createdAt, new Date(Date.now() - 3_600_000)),
  ))
  return updatedRows(result) === 1
}

export async function finishWebReply(event: EventRow, delivered: boolean) {
  await db.update(Event).set({ status: delivered ? "web_sent" : "web_review" })
    .where(and(eq(Event.id, event.id), eq(Event.status, "web_sending")))
}
export async function persistSlackCheckpoint(event: EventRow, checkpoint: unknown) {
  const serialized = JSON.stringify(checkpoint)
  const result = await db
    .update(Event)
    .set({ checkpoint: serialized, leaseUntil: new Date(Date.now() + 120_000) })
    .where(and(eq(Event.id, event.id), eq(Event.leaseOwner, event.leaseOwner ?? ""), gt(Event.leaseUntil, new Date())))
  if (!updatedRows(result)) throw new SlackLeaseLostError()
  event.checkpoint = serialized
}
export class SlackLeaseLostError extends Error {
  constructor() {
    super("slack_assistant_lease_lost")
  }
}
export async function renewSlackLease(event: EventRow) {
  const result = await db
    .update(Event)
    .set({ leaseUntil: new Date(Date.now() + 120_000) })
    .where(and(eq(Event.id, event.id), eq(Event.leaseOwner, event.leaseOwner ?? ""), gt(Event.leaseUntil, new Date())))
  if (!updatedRows(result)) throw new SlackLeaseLostError()
}
export async function removeSlackIdentities(connectionId: DenTypeId<"externalMcpConnection">, slackUserIds: string[]) {
  if (!slackUserIds.length) return
  await db.transaction(async (tx) => {
    await tx.select({ id: ExternalMcpConnectionTable.id }).from(ExternalMcpConnectionTable)
      .where(eq(ExternalMcpConnectionTable.id, connectionId)).for("update")
    if (!await lockSlackInstallation(tx, connectionId)) return
    const identities = await tx.select().from(Identity).where(and(
      eq(Identity.connectionId, connectionId), inArray(Identity.slackUserId, slackUserIds),
    )).for("update")
    for (const identity of identities) {
      await retireSlackWork(tx, connectionId, identity)
      await tx.delete(Identity).where(eq(Identity.id, identity.id))
    }
  })
}
export async function findSlackThread(event: EventRow, actor: SlackActor) {
  return (
    (
      await db.$primary
        .select()
        .from(Thread)
        .where(
          eq(Thread.id, scopeKey(event.connectionId, event.teamId, event.channelId, event.threadTs, actor.memberId)),
        )
        .limit(1)
    )[0] ?? null
  )
}

export async function admitSlackRun(event: EventRow, installation: InstallationRow) {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: Installation.connectionId })
      .from(Installation)
      .where(eq(Installation.connectionId, event.connectionId))
      .for("update")
    const current = await requireSlackLease(tx, event)
    if (current.status === "running") return true
    const [failures] = await tx
      .select({ total: count() })
      .from(Event)
      .where(
        and(
          eq(Event.connectionId, event.connectionId),
          eq(Event.status, "failed"),
          gt(Event.availableAt, new Date(Date.now() - 300_000)),
        ),
      )
    if ((failures?.total ?? 0) >= 5) return false
    const [row] = await tx
      .select({ total: count() })
      .from(Event)
      .where(
        and(
          eq(Event.connectionId, event.connectionId),
          eq(Event.slackUserId, event.slackUserId),
          gt(Event.createdAt, new Date(Date.now() - 86_400_000)),
          or(
            inArray(Event.status, ["running", "watching"]),
            and(inArray(Event.status, ["done", "failed"]), isNotNull(Event.checkpoint)),
          ),
        ),
      )
    if ((row?.total ?? 0) >= installation.dailyLimit) return false
    await tx.update(Event).set({ status: "running" }).where(eq(Event.id, event.id))
    return true
  })
}
export async function pruneSlackEvents() {
  await db.delete(State).where(lt(State.expiresAt, new Date()))
  await db.delete(Event).where(and(eq(Event.status, "context"), lt(Event.createdAt, new Date(Date.now() - 1_800_000))))
  await db.update(Event).set({ status: "expired", payload: JSON.stringify({ type: "expired" }), checkpoint: null })
    .where(and(inArray(Event.status, ["web_review", "web_sending", "web_sent"]), lt(Event.createdAt, new Date(Date.now() - 3_600_000))))
  await db
    .update(Event)
    .set({ status: "expired", payload: JSON.stringify({ type: "expired" }) })
    .where(and(eq(Event.status, "awaiting_link"), lt(Event.createdAt, new Date(Date.now() - 900_000))))
  await db
    .delete(Event)
    .where(
      and(
        inArray(Event.status, ["done", "failed", "expired", "feedback_positive", "feedback_negative"]),
        lt(Event.createdAt, new Date(Date.now() - 7 * 86_400_000)),
      ),
    )
}
export async function latestSlackContext(event: EventRow) {
  const rows = await db.$primary
    .select({ payload: Event.payload })
    .from(Event)
    .where(
      and(
        eq(Event.connectionId, event.connectionId),
        eq(Event.slackUserId, event.slackUserId),
        eq(Event.status, "context"),
        gt(Event.createdAt, new Date(Date.now() - 30 * 60_000)),
      ),
    )
    .orderBy(desc(Event.createdAt))
    .limit(1)
  return rows[0]?.payload ?? null
}

export async function slackAssistantMetrics(connectionId: DenTypeId<"externalMcpConnection">) {
  const rows = await db
    .select({ status: Event.status, checkpoint: Event.checkpoint, createdAt: Event.createdAt })
    .from(Event)
    .where(and(eq(Event.connectionId, connectionId), gt(Event.createdAt, new Date(Date.now() - 86_400_000))))
    .orderBy(desc(Event.createdAt))
    .limit(1000)
  const firstText: number[] = [],
    final: number[] = []
  let completed = 0
  for (const row of rows) {
    const cp = z
      .object({ firstTextAt: z.number().optional(), completedAt: z.number().optional() })
      .safeParse(row.checkpoint ? JSON.parse(row.checkpoint) : {})
    if (!cp.success) continue
    if (cp.data.firstTextAt) firstText.push(cp.data.firstTextAt - row.createdAt.getTime())
    if (cp.data.completedAt) {
      final.push(cp.data.completedAt - row.createdAt.getTime())
      completed++
    }
  }
  const median = (values: number[]) =>
    values.length ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)] : null
  return {
    completed,
    failed: rows.filter((r) => r.status === "failed").length,
    active: rows.filter((r) => r.status === "running" || r.status === "watching").length,
    awaitingConnection: rows.filter((r) => r.status === "awaiting_link" || r.status === "web_review").length,
    helpful: rows.filter((r) => r.status === "feedback_positive").length,
    needsWork: rows.filter((r) => r.status === "feedback_negative").length,
    firstTextMedianMs: median(firstText),
    finalMedianMs: median(final),
    sampledEvents: rows.length,
  }
}
export async function recordSlackFeedback(
  installation: InstallationRow,
  actor: string,
  eventId: string,
  value: "positive" | "negative",
) {
  const source = (
    await db
      .select()
      .from(Event)
      .where(
        and(eq(Event.id, eventId), eq(Event.connectionId, installation.connectionId), eq(Event.slackUserId, actor)),
      )
      .limit(1)
  )[0]
  if (!source) return false
  const id = scopeKey("feedback", source.id, actor)
  await db
    .insert(Event)
    .values({
      id,
      connectionId: installation.connectionId,
      teamId: installation.teamId ?? "",
      slackUserId: actor,
      channelId: source.channelId,
      threadTs: source.threadTs,
      payload: JSON.stringify({ type: "feedback" }),
      status: `feedback_${value}`,
      createdAt: new Date(),
      availableAt: new Date(),
    })
    .onDuplicateKeyUpdate({ set: { status: `feedback_${value}` } })
  return true
}
