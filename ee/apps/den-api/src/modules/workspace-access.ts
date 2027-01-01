import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { lockFeatureForMutation } from "@openwork-ee/den-db/organization-features"
import {
  ExtensionInstallationsTable as installs, ExtensionWorkspaceTable as spaces,
  ExtensionWorkspaceMemberTable as members, ExtensionWorkspaceGuestTable as guests, ExtensionWorkspaceTeamTable as teams, MemberTable,
} from "@openwork-ee/den-db/schema"
import { extensionAssigned, extensionManifest, type ExtensionManifest } from "@openwork/types/extensions"
import { teamGrants } from "./workspace-teams.js"
import { permits, rights, roleRules, resourceRules, workspaceRole, type WorkspaceOperation } from "@openwork/types/extension-workspace"
import { permitsStandardProcessing } from "@openwork/types/den/managed-models-policy"
import { backendActions } from "./extension-backend.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { roleIncludesPrivileged } from "../organization-member-guards.js"
import { checkMemberPermission } from "../permissions/check.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { checkFreshPrivilegedSession } from "../privileged-session.js"
import { activeSession, atPin, InstallationError, type Principal, type Reference } from "./extension-registry.js"
import { normalizeActor } from "./registry.js"

export type Tx = Parameters<typeof lockFeatureForMutation>[0]
export type Scope = Pick<typeof spaces.$inferSelect, "organizationId" | "extensionId" | "workspaceId">
export type WorkspacePermission = NonNullable<ExtensionManifest["workspacePermissions"]>[number]
export type Access = Awaited<ReturnType<typeof workspaceAccess>>
export type Resource = Awaited<ReturnType<typeof resource>>

export function denied(): never {
  throw new InstallationError(403, "workspace_denied")
}

export function conflict(): never {
  throw new InstallationError(409, "workspace_changed")
}

export function capacity(): never {
  throw new InstallationError(409, "workspace_full")
}

export function scoped(table: typeof spaces | typeof members | typeof guests | typeof teams, scope: Scope) {
  return and(eq(table.organizationId, scope.organizationId), eq(table.extensionId, scope.extensionId),
    eq(table.workspaceId, scope.workspaceId))
}

export function requireBindings(manifest: ExtensionManifest, organizationId: string) {
  try {
    backendActions(manifest, organizationId)
  } catch {
    denied()
  }
}

export async function workspaceAccess(tx: Tx, principal: Principal, ref: Reference, write: boolean) {
  const actor = normalizeActor(principal.actor)
  const { organizationId, userId, memberId } = actor
  const session = await activeSession(principal, tx)
  const enabled = write
    ? await lockFeatureForMutation(tx, organizationId, userId, "openworkModules", env.features)
    : await organizationFeatureEnabled(organizationId, "openworkModules", { userId, database: tx, lock: "share" })
  if (!enabled) denied()
  const [member] = await tx.select({ role: MemberTable.role }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId), eq(MemberTable.userId, userId),
    isNotNull(MemberTable.joinedAt), isNull(MemberTable.removedAt), eq(MemberTable.isSetupAgent, false),
  )).limit(1).for("share")
  if (!member) denied()
  const [pin] = await tx.select({ manifest: installs.manifest, audience: installs.audience })
    .from(installs).where(and(atPin(actor, ref), isNotNull(installs.client))).limit(1).for("share")
  if (!pin || !extensionAssigned(pin.audience, memberId)) denied()
  const manifest = extensionManifest.parse(pin.manifest)
  const allowed = (key: WorkspacePermission) => manifest.workspacePermissions?.includes(key) === true
  if (manifest.id !== ref.id || !allowed("workspace.read")) denied()
  requireBindings(manifest, organizationId)
  const privileged = roleIncludesPrivileged(member.role) && allowed("workspace.guests")
  const grants = manifest.requiredPermissions.length || privileged
    ? await resolvePermissionsForMember({ ...actor, database: tx }) : undefined
  if (manifest.requiredPermissions.some(key =>
    !grants || !checkMemberPermission(session, grants, key, { maxAgeMs: session.maxAgeMs }).ok)) denied()
  const externalSharing = !process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID && privileged && permitsStandardProcessing(session.session.metadata) && grants?.has("agent_permissions.manage") === true
    && await organizationFeatureEnabled(organizationId, "openworkModules", { database: tx, lock: "share" })
  const canViewTeams = async () => checkMemberPermission(session, grants ?? await resolvePermissionsForMember({ ...actor, database: tx }),
    "teams.view", { maxAgeMs: session.maxAgeMs }).ok
  return { ...actor, extensionId: ref.id, audience: pin.audience, allowed, externalSharing, canViewTeams, required: manifest.requiredPermissions,
    fresh: checkFreshPrivilegedSession(session, session.maxAgeMs).ok, releaseRevision: ref.revision, digest: ref.digest }
}

export async function resource(tx: Tx, access: Access, workspaceId: string, write: boolean, heartbeat: boolean) {
  const { organizationId, extensionId, memberId } = access
  const scope = { organizationId, extensionId, workspaceId }
  const query = tx.select().from(spaces).where(scoped(spaces, scope)).limit(1)
  const [space] = await (write ? query.for("update") : query.for("share"))
  if (!space) denied()
  const { role, rules, seenAt } = await memberGrant(tx, scope, memberId, heartbeat && access.allowed("workspace.presence"), false)
  if (!rules.length) denied()
  const admin = role === "admin"
  const edit = permits(rules, ["data"], "update") && access.allowed("workspace.write")
  const { chat, ask } = conversationAccess(access, rules)
  const extract = ask && access.allowed("workspace.write")
  return { ...access, scope, space, role, rules, admin, edit, ask, chat, extract, seenAt }
}

export function conversationAccess(access: Access, rules: ReturnType<typeof roleRules>) {
  const chat = access.allowed("workspace.agent") && permits(rules, ["conversation"], "read")
  return { chat, ask: chat && permits(rules, ["agent"], "use") }
}

export async function memberGrant(tx: Tx, scope: Scope, memberId: Access["memberId"], heartbeat: boolean, showTeams: boolean) {
  const member = tx.select({ role: members.role, seenAt: members.seenAt, rules: members.rules }).from(members)
    .where(and(scoped(members, scope), eq(members.memberId, memberId))).limit(1)
  const [grant] = await (heartbeat ? member.for("update") : member.for("share"))
  const blocked = grant?.role === "blocked"
  const inherited = !grant || grant.role === "team"
  const groups = inherited || showTeams ? await teamGrants(tx, scope, memberId) : { names: [], rules: [] }
  const role = inherited || blocked ? "limited" : workspaceRole.parse(grant.role)
  const rules = blocked ? [] : inherited ? groups.rules
    : roleRules(role, role === "limited" ? resourceRules.parse(grant.rules) : undefined)
  const source = blocked ? "blocked" : !inherited ? "direct" : rules.length ? "teams" : "none"
  return { role, rules, source, teams: showTeams ? groups.names : [], seenAt: grant?.seenAt ?? null } as const
}

export function authorize(room: Resource, input: WorkspaceOperation) {
  switch (input.op) {
    case "put": case "remove":
      if (!room.allowed("workspace.write")) denied()
      break
    case "people": case "teamOptions": case "explain": case "share": case "revoke": case "grant": case "team": case "agentAccess":
      if (!room.admin || !room.allowed("workspace.share")) denied()
      break
    case "invite": case "inviteApp": case "guestAccess":
      if (input.op !== "invite") {
        if (!room.allowed("workspace.app")) denied()
        if (!room.allowed("workspace.write") && input.resources.some(rule =>
          rights(rule.access).some(action => action !== "read"))) denied()
      }
      if (!room.admin || !room.externalSharing) denied()
      if (!room.fresh) throw new InstallationError(403, "reauth_required")
      break
    case "withdraw":
      if (!room.admin || !room.allowed("workspace.guests")) denied()
      break
    case "delete":
      if (!room.admin || !room.edit) denied()
      break
    case "models": case "send": case "stop":
      if (!room.ask || (input.op === "send" && input.collect &&
        (!room.extract || !permits(room.rules, ["data", input.collect], "create")))) denied()
      break
  }
  if ("revision" in input && input.revision !== room.space.revision) conflict()
}
