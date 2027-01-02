import { and, eq, gt, lt, lte, or } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, ExtensionWorkspaceGuestTable as guests, MemberTable } from "@openwork-ee/den-db/schema"
import { appGrant, inSharedCollection, workspaceState, type WorkspaceOperation, type WorkspaceResult } from "@openwork/types/extension-workspace"
import { InstallationError } from "./extension-registry.js"
import { authorize, capacity, conflict, denied, scoped, type Resource, type Tx } from "./workspace-access.js"
import { appPage, collectionPage } from "./workspace-projection.js"

export const maxGuests = 16
type Invite = Extract<WorkspaceOperation, { op: "invite" | "inviteApp" }>
type Existing = Extract<WorkspaceOperation, { op: "guestAccess" }>

async function requireExternal(tx: Tx, room: Resource, email: string) {
  const [internal] = await tx.select({ id: MemberTable.id }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, room.organizationId), eq(AuthUserTable.email, email)))
    .limit(1).for("share")
  if (internal) throw new InstallationError(400, "external_email_required")
}

async function proposed(tx: Tx, room: Resource, input: Invite, now: Date) {
  await requireExternal(tx, room, input.email)
  if (input.op === "invite" && !workspaceState.parse(room.space.state).rows.some(row => inSharedCollection(row, input.collection))) {
    throw new InstallationError(400, "empty_collection")
  }
  const links = await tx.select({ id: guests.id, email: guests.email, collection: guests.collection }).from(guests)
    .where(and(scoped(guests, room.scope), gt(guests.expiresAt, now), eq(guests.releaseRevision, room.releaseRevision))).limit(maxGuests)
  const collection = input.op === "inviteApp" ? "@app" : input.collection
  const replace = links.find(link => link.email === input.email && link.collection === collection)?.id
  if (!replace && links.length >= maxGuests) capacity()
  const days = input.op === "inviteApp" ? Number.parseInt(input.expiresIn, 10) : 7
  return { email: input.email, collection, replace, expiresAt: new Date(now.getTime() + days * 86_400_000) }
}

async function existing(tx: Tx, room: Resource, input: Existing, now: Date, write: boolean) {
  const key = and(scoped(guests, room.scope), eq(guests.id, input.id), gt(guests.expiresAt, now),
    eq(guests.releaseRevision, room.releaseRevision), eq(guests.collection, "@app"))
  const query = tx.select({ email: guests.email, expiresAt: guests.expiresAt, application: guests.application })
    .from(guests).where(key).limit(1)
  const [link] = await (write ? query.for("update") : query.for("share"))
  if (!link?.application) denied()
  await requireExternal(tx, room, link.email)
  const grant = appGrant.parse(link.application)
  if (grant.digest !== room.digest) denied()
  return { key, grant, email: link.email, expiresAt: link.expiresAt }
}

export async function previewGuest(tx: Tx, room: Resource, request: Extract<WorkspaceOperation, { op: "previewGuest" }>): Promise<WorkspaceResult> {
  const input = { ...request.invitation, workspaceId: request.workspaceId, revision: request.revision }
  authorize(room, input)
  const now = new Date()
  const plan = input.op === "guestAccess" ? await existing(tx, room, input, now, false) : await proposed(tx, room, input, now)
  const [sponsor] = await tx.select({ name: AuthUserTable.name }).from(AuthUserTable).where(eq(AuthUserTable.id, room.userId)).limit(1)
  if (!sponsor) denied()
  const ended = await tx.select({ id: guests.id }).from(guests).where(and(scoped(guests, room.scope),
    gt(guests.expiresAt, now), lt(guests.releaseRevision, room.releaseRevision))).limit(maxGuests)
  const { name, revision } = room.space
  const state = workspaceState.parse(room.space.state)
  const page = input.op === "invite" ? collectionPage(name, input.collection, state)
    : appPage(name, input.resources, state, room.allowed("workspace.write"))
  return { kind: "guestPreview", preview: {
    mode: input.op === "invite" ? "collection" : "app", sponsor: { name: sponsor.name, memberId: room.memberId },
    email: plan.email, expiresAt: plan.expiresAt.toISOString(), ended: ended.length,
    ...("replace" in plan && plan.replace ? { replace: plan.replace } : {}), revision, page,
  } }
}

export async function saveInvitation(tx: Tx, room: Resource, input: Invite | Existing) {
  const now = new Date()
  if (input.op === "guestAccess") {
    const { key, grant } = await existing(tx, room, input, now, true)
    await tx.update(guests).set({ application: { ...grant, resources: input.resources } }).where(key)
    return
  }
  const { collection, replace, expiresAt } = await proposed(tx, room, input, now)
  if (replace !== input.replace) conflict()
  await tx.delete(guests).where(and(scoped(guests, room.scope),
    or(lte(guests.expiresAt, now), lt(guests.releaseRevision, room.releaseRevision), replace ? eq(guests.id, replace) : undefined)))
  await tx.insert(guests).values({
    ...room.scope, id: crypto.randomUUID(), email: input.email, collection, expiresAt,
    application: input.op === "inviteApp"
      ? appGrant.parse({ resources: input.resources, digest: room.digest, actor: crypto.randomUUID() }) : null,
    releaseRevision: room.releaseRevision,
  })
}
