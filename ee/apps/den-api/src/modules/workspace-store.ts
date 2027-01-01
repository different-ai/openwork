import { createHash } from "node:crypto"
import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, ne, or } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable, ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces,
  ExtensionWorkspaceMemberTable as members, ExtensionWorkspaceGuestTable as guests, ExtensionWorkspaceTeamTable as teams, MemberTable, TeamMemberTable, TeamTable,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionAssigned } from "@openwork/types/extensions"
import {
  appGrant, permits, resourceRules, workspaceRole, workspaceState, type WorkspaceOperation, type WorkspaceResult, type WorkspaceState,
} from "@openwork/types/extension-workspace"
import { env } from "../env.js"
import { changeRecord, forgetUnusedSources, projection } from "./workspace-records.js"
import { activeTeams, setTeam, teamGrants, teamSpaces } from "./workspace-teams.js"
import { organizationFeatureEnabled } from "../features.js"
import { InstallationError } from "./extension-registry.js"
import { capacity, conflict, denied, scoped, type Access, type Resource, type Tx } from "./workspace-access.js"

const maxWorkspaces = 200
const maxMembers = 100
const directMember = () => and(ne(members.role, "blocked"), ne(members.role, "team"))
const maxGuests = 16
const maxPeople = 500
export const presenceMs = 30_000

export async function index(tx: Tx, access: Access): Promise<WorkspaceResult> {
  const rows = await tx.select({
    id: spaces.workspaceId, name: spaces.name, revision: spaces.revision, role: members.role,
  }).from(members).innerJoin(spaces, and(eq(spaces.organizationId, members.organizationId),
    eq(spaces.extensionId, members.extensionId), eq(spaces.workspaceId, members.workspaceId)))
    .where(and(eq(members.organizationId, access.organizationId), eq(members.extensionId, access.extensionId),
      eq(members.memberId, access.memberId), ne(members.role, "team"))).orderBy(desc(spaces.updatedAt), asc(spaces.workspaceId)).limit(maxWorkspaces)
  const shared = new Map((await teamSpaces(tx, access)).map(row => [row.id, { ...row, role: workspaceRole.parse("limited") }]))
  for (const row of rows) {
    if (row.role === "blocked") shared.delete(row.id)
    else shared.set(row.id, { ...row, role: workspaceRole.parse(row.role) })
  }
  return { kind: "index", spaces: [...shared.values()] }
}

export async function create(tx: Tx, access: Access, input: Extract<WorkspaceOperation, { op: "create" }>) {
  if (!access.allowed("workspace.write")) denied()
  const { organizationId, extensionId, memberId } = access
  await tx.select({ id: installs.extensionId }).from(installs).where(and(
    eq(installs.organizationId, organizationId), eq(installs.extensionId, extensionId),
  )).for("update")
  const [total] = await tx.select({ value: count() }).from(spaces)
    .where(and(eq(spaces.organizationId, organizationId), eq(spaces.extensionId, extensionId)))
  if (total.value >= maxWorkspaces) capacity()
  const scope = { organizationId, extensionId, workspaceId: input.workspaceId }
  const [prior] = await tx.select({ id: spaces.workspaceId }).from(spaces).where(scoped(spaces, scope)).limit(1)
  if (prior) conflict()
  await tx.insert(spaces).values({ ...scope, name: input.name, revision: 1, state: { rows: [], turns: [], pending: null } })
  await tx.insert(members).values({ ...scope, memberId, role: "admin" })
  return { kind: "saved", id: input.workspaceId, revision: 1 } as const
}

export async function people(tx: Tx, room: Resource) {
  const rows = await tx.select({ memberId: members.memberId, name: AuthUserTable.name, role: members.role, seenAt: members.seenAt, rules: members.rules })
    .from(members).innerJoin(MemberTable, and(eq(MemberTable.id, members.memberId),
      eq(MemberTable.organizationId, room.organizationId), isNotNull(MemberTable.joinedAt),
      isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(scoped(members, room.scope), directMember())).orderBy(asc(members.memberId)).limit(maxMembers)
  const indirect = await tx.selectDistinct({ memberId: MemberTable.id, name: AuthUserTable.name, seenAt: members.seenAt }).from(teams)
    .innerJoin(TeamTable, and(eq(TeamTable.id, teams.teamId), eq(TeamTable.organizationId, room.organizationId)))
    .innerJoin(TeamMemberTable, eq(TeamMemberTable.teamId, TeamTable.id))
    .innerJoin(MemberTable, and(eq(MemberTable.id, TeamMemberTable.orgMembershipId), eq(MemberTable.organizationId, room.organizationId),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .leftJoin(members, and(scoped(members, room.scope), eq(members.memberId, MemberTable.id)))
    .where(and(scoped(teams, room.scope), or(isNull(members.role), eq(members.role, "team"))))
    .orderBy(asc(MemberTable.id)).limit(maxMembers)
  const all = [...rows, ...indirect.map(row => ({ ...row, role: "limited", rules: null }))]
  return all.filter(row => extensionAssigned(room.audience, row.memberId)).slice(0, maxMembers)
    .map(row => ({ ...row, role: workspaceRole.parse(row.role) }))
}

export async function directory(tx: Tx, room: Resource): Promise<WorkspaceResult> {
  const rows = await tx.select({ memberId: MemberTable.id, name: AuthUserTable.name, email: AuthUserTable.email })
    .from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), ne(MemberTable.id, normalizeDenTypeId("member", room.memberId)),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .orderBy(asc(AuthUserTable.name), asc(MemberTable.id)).limit(maxPeople)
  return { kind: "people", people: rows.map(row => ({ ...row, assigned: extensionAssigned(room.audience, row.memberId) })) }
}

export async function sync(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "sync" }>): Promise<WorkspaceResult> {
  const { revision, name, workspaceId: id } = room.space
  const rosterAccess = permits(room.rules, ["people"], "read")
  const present = rosterAccess && room.allowed("workspace.presence")
  const now = Date.now()
  if (present && input.present && (!room.seenAt || room.seenAt.getTime() < now - presenceMs / 3)) {
    const seenAt = new Date(now)
    await tx.insert(members).values({ ...room.scope, memberId: room.memberId, role: "team", seenAt })
      .onDuplicateKeyUpdate({ set: { seenAt } })
  }
  const current = rosterAccess ? await people(tx, room) : []
  const online = present ? current.flatMap(item => item.seenAt && item.seenAt.getTime() > now - presenceMs ? [item.memberId] : []) : []
  const state = workspaceState.parse(room.space.state)
  const links = room.admin && room.allowed("workspace.guests")
    ? await tx.select().from(guests).where(and(scoped(guests, room.scope), gt(guests.expiresAt, new Date(now)),
      eq(guests.releaseRevision, room.releaseRevision))).limit(maxGuests) : []
  const roster = current.map(({ memberId, name, role, rules }) => ({ memberId, name, role,
    ...(room.admin && rules ? { resources: resourceRules.parse(rules) } : {}) }))
  const projected = projection(state, room.rules)
  const pending = room.chat ? projected.pending : null
  const cursor = createHash("sha256").update(JSON.stringify([
    revision, room.rules, roster, online, room.externalSharing, links.map(link => link.id), pending?.id,
  ])).digest("hex")
  if (input.cursor === cursor) return { kind: "sync", revision, online, cursor }
  return { kind: "sync", revision, online, cursor, snapshot: {
    id, name, revision, role: room.role, rows: projected.rows, resources: room.rules,
    ...(room.admin && { teams: await activeTeams(tx, room.scope), agentAccess: state.agentRules }),
    turns: room.chat ? projected.turns : [],
    pending, members: roster,
    externalSharing: room.admin && room.externalSharing,
    guests: links.map(({ id, email, collection, expiresAt, application }) => ({
      id, email, collection, expiresAt: expiresAt.toISOString(),
      ...(application != null && { resources: appGrant.parse(application).resources }),
      url: new URL((application ? "/shared-app?id=" : "/shared-workspace?id=") + id, env.webUrl).href,
    })),
  } }
}

async function share(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "share" | "grant" }>) {
  const [member] = await tx.select({ id: MemberTable.id, userId: MemberTable.userId, email: AuthUserTable.email })
    .from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), eq(AuthUserTable.email, input.email),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false))).limit(1).for("share")
  if (!member?.userId || member.email.toLowerCase() !== input.email || member.id === room.memberId ||
    !extensionAssigned(room.audience, member.id) || !await organizationFeatureEnabled(room.organizationId, "openworkModules",
      { userId: member.userId, database: tx, lock: "share" })) throw new InstallationError(400, "member_unavailable")
  const [total] = await tx.select({ value: count() }).from(members).where(and(scoped(members, room.scope), directMember()))
  if (total.value >= maxMembers) {
    const [prior] = await tx.select().from(members).where(and(scoped(members, room.scope), directMember(), eq(members.memberId, member.id)))
    if (!prior) capacity()
  }
  const values = input.op === "share" ? { role: input.role, rules: null } : { role: "limited", rules: input.resources }
  await tx.insert(members).values({ ...room.scope, memberId: member.id, ...values })
    .onDuplicateKeyUpdate({ set: { ...values, seenAt: null } })
}

async function invite(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "invite" | "inviteApp" }>) {
  const [internal] = await tx.select({ id: MemberTable.id }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), eq(AuthUserTable.email, input.email)))
    .limit(1).for("share")
  if (internal) throw new InstallationError(400, "external_email_required")
  const now = new Date()
  await tx.delete(guests).where(and(scoped(guests, room.scope),
    or(lt(guests.expiresAt, now), lt(guests.releaseRevision, room.releaseRevision))))
  const existing = await tx.select().from(guests).where(scoped(guests, room.scope)).limit(maxGuests)
  const collection = input.op === "inviteApp" ? "@app" : input.collection
  if (existing.some(item => item.collection === collection && item.email === input.email)) conflict()
  if (existing.length >= maxGuests) capacity()
  await tx.insert(guests).values({
    ...room.scope, id: crypto.randomUUID(), email: input.email, collection,
    application: input.op === "inviteApp"
      ? appGrant.parse({ resources: input.resources, digest: room.digest, actor: crypto.randomUUID() }) : null,
    releaseRevision: room.releaseRevision,
    expiresAt: new Date(now.getTime() + (input.op === "inviteApp" ? Number.parseInt(input.expiresIn, 10) : 7) * 86_400_000),
  })
}

export async function save(tx: Tx, room: Pick<Resource, "space" | "scope">, state: WorkspaceState): Promise<WorkspaceResult> {
  forgetUnusedSources(state)
  const revision = room.space.revision + 1
  if (revision > 0xffff_ffff || Buffer.byteLength(JSON.stringify(state)) > 512 * 1024 || !workspaceState.safeParse(state).success) capacity()
  await tx.update(spaces).set({ state, revision }).where(scoped(spaces, room.scope))
  return { kind: "saved", id: room.scope.workspaceId, revision }
}

export async function change(tx: Tx, room: Resource, input: WorkspaceOperation): Promise<WorkspaceResult> {
  const state = workspaceState.parse(room.space.state)
  switch (input.op) {
    case "put": case "remove":
      changeRecord(state, room.rules, room.memberId, room.space.revision, input)
      return save(tx, room, state)
    case "share": case "grant":
      await share(tx, room, input)
      break
    case "team":
      await setTeam(tx, room, input)
      break
    case "agentAccess":
      state.agentRules = input.resources ?? undefined
      break
    case "revoke": {
      if (input.memberId === room.memberId) denied()
      const memberId = normalizeDenTypeId("member", input.memberId)
      if ((await teamGrants(tx, room.scope, memberId)).rules.length) {
        await tx.insert(members).values({ ...room.scope, memberId, role: "blocked" })
          .onDuplicateKeyUpdate({ set: { role: "blocked", rules: null, seenAt: null } })
      } else {
        await tx.delete(members).where(and(scoped(members, room.scope), eq(members.memberId, memberId)))
      }
      break
    }
    case "invite": case "inviteApp":
      if (input.op === "invite" && !state.rows.some(row => !row.parent && row.collection === input.collection)) {
        throw new InstallationError(400, "empty_collection")
      }
      await invite(tx, room, input)
      break
    case "guestAccess": {
      const key = and(scoped(guests, room.scope), eq(guests.id, input.id), gt(guests.expiresAt, new Date()),
        eq(guests.releaseRevision, room.releaseRevision), eq(guests.collection, "@app"))
      const [link] = await tx.select({ grant: guests.application }).from(guests).where(key).limit(1).for("update")
      if (!link?.grant) denied()
      const grant = appGrant.parse(link.grant)
      if (grant.digest !== room.digest) denied()
      await tx.update(guests).set({ application: { ...grant, resources: input.resources } }).where(key)
      break
    }
    case "withdraw":
      await tx.delete(guests).where(and(scoped(guests, room.scope), eq(guests.id, input.id)))
      break
    case "stop":
      if (!state.pending || state.pending.id !== input.turnId) conflict()
      if (!room.admin && state.pending.by !== room.memberId) denied()
      break
    case "delete":
      await tx.delete(teams).where(scoped(teams, room.scope))
      await tx.delete(guests).where(scoped(guests, room.scope))
      await tx.delete(members).where(scoped(members, room.scope))
      await tx.delete(spaces).where(scoped(spaces, room.scope))
      return { kind: "saved", id: room.space.workspaceId, revision: room.space.revision }
    default: denied()
  }
  state.pending = null
  return save(tx, room, state)
}
