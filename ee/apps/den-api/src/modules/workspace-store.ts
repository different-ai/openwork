import { createHash } from "node:crypto"
import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, or } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable, ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces,
  ExtensionWorkspaceMemberTable as members, ExtensionWorkspaceGuestTable as guests, MemberTable,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionAssigned } from "@openwork/types/extensions"
import {
  workspaceRole, workspaceState, type WorkspaceOperation, type WorkspaceResult, type WorkspaceState,
} from "@openwork/types/extension-workspace"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { InstallationError } from "./extension-registry.js"
import { capacity, conflict, denied, scoped, type Access, type Resource, type Tx } from "./workspace-access.js"

const maxWorkspaces = 200
const maxMembers = 100
const maxGuests = 16
export const presenceMs = 30_000

export async function index(tx: Tx, access: Access): Promise<WorkspaceResult> {
  const rows = await tx.select({
    id: spaces.workspaceId, name: spaces.name, revision: spaces.revision, role: members.role,
  }).from(members).innerJoin(spaces, and(eq(spaces.organizationId, members.organizationId),
    eq(spaces.extensionId, members.extensionId), eq(spaces.workspaceId, members.workspaceId)))
    .where(and(eq(members.organizationId, access.organizationId), eq(members.extensionId, access.extensionId),
      eq(members.memberId, access.memberId))).orderBy(desc(spaces.updatedAt), asc(spaces.workspaceId)).limit(maxWorkspaces)
  return { kind: "index", spaces: rows.map(row => ({ ...row, role: workspaceRole.parse(row.role) })) }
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
  const rows = await tx.select({ memberId: members.memberId, name: AuthUserTable.name, role: members.role, seenAt: members.seenAt })
    .from(members).innerJoin(MemberTable, and(eq(MemberTable.id, members.memberId),
      eq(MemberTable.organizationId, room.organizationId), isNotNull(MemberTable.joinedAt),
      isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false)))
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(scoped(members, room.scope)).orderBy(asc(members.memberId)).limit(maxMembers)
  return rows.filter(row => extensionAssigned(room.audience, row.memberId))
    .map(row => ({ ...row, role: workspaceRole.parse(row.role) }))
}

export async function sync(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "sync" }>): Promise<WorkspaceResult> {
  const { revision, name, workspaceId: id } = room.space
  const present = room.allowed("workspace.presence")
  const now = Date.now()
  if (present && input.present && (!room.seenAt || room.seenAt.getTime() < now - presenceMs / 3)) {
    await tx.update(members).set({ seenAt: new Date(now) }).where(and(scoped(members, room.scope),
      eq(members.memberId, room.memberId)))
  }
  const current = await people(tx, room)
  const online = present ? current.flatMap(item => item.seenAt && item.seenAt.getTime() > now - presenceMs ? [item.memberId] : []) : []
  const state = workspaceState.parse(room.space.state)
  const links = room.admin && room.allowed("workspace.guests")
    ? await tx.select().from(guests).where(and(scoped(guests, room.scope), gt(guests.expiresAt, new Date(now)),
      eq(guests.releaseRevision, room.releaseRevision))).limit(maxGuests) : []
  const roster = current.map(({ memberId, name, role }) => ({ memberId, name, role }))
  const pending = room.allowed("workspace.agent") && state.pending && Date.parse(state.pending.expiresAt) > now ? state.pending : null
  const cursor = createHash("sha256").update(JSON.stringify([
    revision, roster, online, room.externalSharing, links.map(link => link.id), pending?.id,
  ])).digest("hex")
  if (input.cursor === cursor) return { kind: "sync", revision, online, cursor }
  return { kind: "sync", revision, online, cursor, snapshot: {
    id, name, revision, role: room.role, rows: state.rows,
    turns: room.allowed("workspace.agent") ? state.turns : [],
    pending, members: roster,
    externalSharing: room.admin && room.externalSharing,
    guests: links.map(({ id, email, collection, expiresAt }) => ({
      id, email, collection, expiresAt: expiresAt.toISOString(), url: new URL("/shared-workspace?id=" + id, env.webUrl).href,
    })),
  } }
}

async function share(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "share" }>) {
  const [member] = await tx.select({ id: MemberTable.id, userId: MemberTable.userId, email: AuthUserTable.email })
    .from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), eq(AuthUserTable.email, input.email),
      isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false))).limit(1).for("share")
  if (!member?.userId || member.email.toLowerCase() !== input.email || member.id === room.memberId ||
    !extensionAssigned(room.audience, member.id) || !await organizationFeatureEnabled(room.organizationId, "openworkModules",
      { userId: member.userId, database: tx, lock: "share" })) throw new InstallationError(400, "member_unavailable")
  const [total] = await tx.select({ value: count() }).from(members).where(scoped(members, room.scope))
  if (total.value >= maxMembers) {
    const [prior] = await tx.select().from(members).where(and(scoped(members, room.scope), eq(members.memberId, member.id)))
    if (!prior) capacity()
  }
  await tx.insert(members).values({ ...room.scope, memberId: member.id, role: input.role })
    .onDuplicateKeyUpdate({ set: { role: input.role, seenAt: null } })
}

async function invite(tx: Tx, room: Resource, input: Extract<WorkspaceOperation, { op: "invite" }>) {
  const [internal] = await tx.select({ id: MemberTable.id }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), eq(AuthUserTable.email, input.email)))
    .limit(1).for("share")
  if (internal) throw new InstallationError(400, "external_email_required")
  const now = new Date()
  await tx.delete(guests).where(and(scoped(guests, room.scope),
    or(lt(guests.expiresAt, now), lt(guests.releaseRevision, room.releaseRevision))))
  const existing = await tx.select().from(guests).where(scoped(guests, room.scope)).limit(maxGuests)
  if (existing.some(item => item.collection === input.collection && item.email === input.email)) conflict()
  if (existing.length >= maxGuests) capacity()
  await tx.insert(guests).values({
    ...room.scope, id: crypto.randomUUID(), email: input.email, collection: input.collection,
    releaseRevision: room.releaseRevision, expiresAt: new Date(now.getTime() + 7 * 86_400_000),
  })
}

export async function save(tx: Tx, room: Resource, state: WorkspaceState): Promise<WorkspaceResult> {
  const revision = room.space.revision + 1
  if (revision > 0xffff_ffff || Buffer.byteLength(JSON.stringify(state)) > 512 * 1024 || !workspaceState.safeParse(state).success) capacity()
  await tx.update(spaces).set({ state, revision }).where(scoped(spaces, room.scope))
  return { kind: "saved", id: room.scope.workspaceId, revision }
}

export async function change(tx: Tx, room: Resource, input: WorkspaceOperation): Promise<WorkspaceResult> {
  const state = workspaceState.parse(room.space.state)
  switch (input.op) {
    case "put": case "remove": {
      const index = state.rows.findIndex(row => row.id === input.id)
      const previous = state.rows[index]
      if ((previous?.revision ?? 0) !== input.expected || previous && previous.collection !== input.collection) conflict()
      if (input.op === "remove") state.rows.splice(index, 1)
      else {
        const next: WorkspaceState["rows"][number] = {
          id: input.id, collection: input.collection, revision: room.space.revision + 1,
          data: input.data, by: room.memberId, origin: "member",
        }
        if (previous) state.rows[index] = next
        else state.rows.push(next)
      }
      break
    }
    case "share":
      await share(tx, room, input)
      break
    case "revoke":
      if (input.memberId === room.memberId) denied()
      await tx.delete(members).where(and(scoped(members, room.scope), eq(members.memberId, normalizeDenTypeId("member", input.memberId))))
      break
    case "invite":
      if (!state.rows.some(row => row.collection === input.collection)) throw new InstallationError(400, "empty_collection")
      await invite(tx, room, input)
      break
    case "withdraw":
      await tx.delete(guests).where(and(scoped(guests, room.scope), eq(guests.id, input.id)))
      break
    case "stop":
      if (!state.pending || state.pending.id !== input.turnId) conflict()
      if (!room.admin && state.pending.by !== room.memberId) denied()
      break
    case "delete":
      await tx.delete(guests).where(scoped(guests, room.scope))
      await tx.delete(members).where(scoped(members, room.scope))
      await tx.delete(spaces).where(scoped(spaces, room.scope))
      return { kind: "saved", id: room.space.workspaceId, revision: room.space.revision }
    default: denied()
  }
  state.pending = null
  return save(tx, room, state)
}
