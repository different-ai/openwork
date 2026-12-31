import { createHash, randomUUID } from "node:crypto"
import { and, eq, gt, inArray, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, AuthVerificationTable as tickets, AutomationRunnerTable as runners, ComputerDisconnectionTable, ComputerGrantTable, RemoteDeviceTable as devices } from "@openwork-ee/den-db/schema"
import { createDenTypeId, typeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { COMPUTER_SHELL_RUNNER_CAPABILITY, REMOTE_SESSION_ONLY_RUNNER_CAPABILITY } from "@openwork/types/automations"
import { CLOUD_CHAT_SOURCE_ID } from "@openwork/types/den/computers"
import { z } from "zod"
import { readAgentPermissionRulesForMember } from "../agent-permissions.js"
import { automationOwnerUserId } from "../automations/authority.js"
import { automationRunnerRowId } from "../automations/repository.js"
import { deviceDisconnectionJoin, findDisconnection } from "../computer-disconnect.js"
import { db } from "../db.js"
import { getOrganizationFeatures } from "../features.js"
import { recordRemoteDeviceEvent } from "../remote-device-events.js"
import { sessionRunnerService } from "../routes/session-runners/service.js"
import { pairSchema } from "./terminal-enrollment.js"
import { organizationAllowsComputerWork } from "./policy.js"
import { nativeChatAllowed, terminalAllowed } from "./terminal-policy.js"
import { readComputerAccess, replaceComputerAccess, runnerComputer } from "./store.js"

const source = z.union([typeId.schema("remoteDevice"), z.literal("cloud"), z.literal("all")])
const actorSchema = z.object({
  organizationId: typeId.schema("organization"), memberId: typeId.schema("member"), userId: typeId.schema("user"),
})
export type Owner = z.infer<typeof actorSchema>
const scopes = z.array(source).max(64)
export const approvalSchema = z.strictObject({
  challenge: z.string().regex(/^[a-f0-9]{64}$/),
  label: pairSchema.shape.label, platform: z.enum(["darwin", "linux", "win32"]),
  sandbox: z.boolean(), temporary: z.boolean(), sources: scopes.min(1),
})
export const changeSchema = z.strictObject({
  deviceId: typeId.schema("remoteDevice"), action: z.enum(["allow", "revoke", "unenroll"]), source: source.optional(),
})
const registration = actorSchema.extend({
  installId: z.uuid(), label: approvalSchema.shape.label, platform: approvalSchema.shape.platform,
  deviceId: typeId.schema("remoteDevice").optional(), sandbox: z.boolean(), temporary: z.boolean(),
  sources: scopes, except: scopes, revision: z.uuid(),
})
type Registration = z.infer<typeof registration>
type DeviceId = DenTypeId<"remoteDevice">
const prefix = "headless-computer:"
const maxDatabaseTimestamp = sql`FROM_UNIXTIME(2147483647)`
const temporaryLease = () => new Date(Date.now() + 90_000)
const identifier = (owner: Owner) => `${prefix}${owner.organizationId}:${owner.memberId}`
const ticketId = (challenge: string) => createHash("sha256").update(prefix + challenge).digest("hex")
const active = () => gt(tickets.expiresAt, new Date())
const scope = (owner: Registration) => ({
  organizationId: owner.organizationId, ownerMemberId: owner.memberId, runnerId: owner.installId,
})

export function changeSources(current: Pick<Registration, "sources" | "except">, action: "allow" | "revoke", id: z.infer<typeof source>) {
  const sources = new Set(current.sources)
  const except = new Set(current.except)
  if (id === "all") return { sources: action === "allow" ? ["all" as const] : [], except: [] }
  if (action === "allow") {
    except.delete(id)
    if (!sources.has("all")) sources.add(id)
  } else {
    sources.delete(id)
    if (sources.has("all")) except.add(id)
  }
  return { sources: [...sources], except: [...except] }
}

export function resolveSources(grant: Pick<Registration, "sources" | "except" | "deviceId" | "sandbox">, ids: DeviceId[], cloud: boolean) {
  const allowed = (id: DeviceId | "cloud") => !grant.except.includes(id) && (grant.sources.includes("all") || grant.sources.includes(id))
  const desktops = ids.filter(id => id !== grant.deviceId && id !== CLOUD_CHAT_SOURCE_ID && allowed(id))
  return {
    native: grant.sandbox ? [] : desktops,
    sandbox: [...(cloud && allowed("cloud") ? [CLOUD_CHAT_SOURCE_ID] : []), ...(grant.sandbox ? desktops : [])],
  }
}

export async function enrollableSources(owner: Owner) {
  const flags = await getOrganizationFeatures(owner.organizationId, { userId: owner.userId })
  const rows = await db.$primary.select({ id: devices.id, label: devices.label }).from(devices)
    .innerJoin(runners, and(eq(runners.id, devices.externalId), eq(runners.organization_id, owner.organizationId), eq(runners.owner_member_id, owner.memberId)))
    .leftJoin(ComputerDisconnectionTable, deviceDisconnectionJoin).where(and(
    eq(devices.organizationId, owner.organizationId), eq(devices.ownerMemberId, owner.memberId),
    eq(devices.kind, "desktop"), eq(devices.provider, "openwork_desktop"), isNull(devices.removedAt), isNull(ComputerDisconnectionTable.id),
    sql`${runners.app_version} <> 'headless'`,
  )).orderBy(devices.id)
  return { devices: rows, cloud: flags.cloudChats, enabled: flags.computers && flags.computerTerminals }
}

export async function approveHost(owner: Owner, input: z.infer<typeof approvalSchema>) {
  const choices = await enrollableSources(owner)
  const ids = choices.devices.map(d => d.id)
  if (!choices.enabled || !await organizationAllowsComputerWork(owner.organizationId) ||
      input.sources.some(id => id === "cloud" ? !choices.cloud : id !== "all" && !ids.includes(id))) return false
  if (new Set(input.sources).size !== input.sources.length || (input.sources.includes("all") && (!choices.cloud || input.sources.length !== 1))) return false
  if (!input.sandbox && input.sources.some(id => id !== "cloud") &&
      (!await terminalAllowed(owner.organizationId) || !await nativeChatAllowed(owner))) return false
  const grant = registration.parse({ ...actorSchema.parse(owner), ...input, except: [], installId: randomUUID(), revision: randomUUID() })
  const id = ticketId(input.challenge)
  const value = JSON.stringify(grant)
  return db.transaction(async tx => {
    await tx.insert(tickets).values({
      id, identifier: identifier(owner), value, expiresAt: new Date(Date.now() + 5 * 60_000),
    }).onDuplicateKeyUpdate({ set: { id: sql`${tickets.id}` } })
    const [row] = await tx.select({ value: tickets.value }).from(tickets).where(eq(tickets.id, id)).for("update")
    return row?.value === value
  })
}

export async function registrations(owner: Owner) {
  const rows = await db.$primary.select({ value: tickets.value }).from(tickets).where(and(eq(tickets.identifier, identifier(owner)), active()))
  const hosts = new Map(rows.flatMap(row => {
    const grant = registration.parse(JSON.parse(row.value))
    return grant.deviceId && grant.userId === owner.userId ? [[grant.deviceId, grant] as const] : []
  }))
  if (!hosts.size) return []
  const current = await db.$primary.select({ id: devices.id, label: devices.label }).from(devices)
    .leftJoin(ComputerDisconnectionTable, deviceDisconnectionJoin).where(and(
      eq(devices.organizationId, owner.organizationId), eq(devices.ownerMemberId, owner.memberId),
      inArray(devices.id, [...hosts.keys()]), isNull(devices.removedAt), isNull(ComputerDisconnectionTable.id),
    ))
  return current.flatMap(({ id, label }) => {
    const g = hosts.get(id)
    return g ? [{ id, label, sandbox: g.sandbox, temporary: g.temporary, sources: g.sources, except: g.except, revision: g.revision }] : []
  })
}

export async function changeHost(owner: Owner, input: z.infer<typeof changeSchema>) {
  const id = input.source
  const choices = await enrollableSources(owner)
  if (input.action === "allow" && (!choices.enabled || (id === "cloud" || id === "all" ? !choices.cloud : !choices.devices.some(d => d.id === id)))) return false
  const nativeAllowed = input.action !== "allow" || id === "cloud" || (await nativeChatAllowed(owner) && await terminalAllowed(owner.organizationId))
  return db.transaction(async tx => {
    const rows = await tx.select().from(tickets).where(and(eq(tickets.identifier, identifier(owner)), active())).for("update")
    for (const row of rows) {
      const grant = registration.parse(JSON.parse(row.value))
      if (grant.deviceId !== input.deviceId || grant.userId !== owner.userId) continue
      if (!grant.sandbox && !nativeAllowed) return false
      const target = and(eq(ComputerGrantTable.organizationId, owner.organizationId), eq(ComputerGrantTable.targetDeviceId, grant.deviceId))
      if (input.action === "unenroll") {
        await tx.update(tickets).set({ identifier: "retired-computer", value: "", expiresAt: new Date(Date.now() + 300_000) }).where(eq(tickets.id, row.id))
        await tx.update(devices).set({ removedAt: new Date() }).where(and(eq(devices.id, grant.deviceId), eq(devices.ownerMemberId, owner.memberId), eq(devices.organizationId, owner.organizationId)))
        await tx.delete(ComputerGrantTable).where(target)
      } else {
        if (!id || id === grant.deviceId) return false
        const next = registration.safeParse({ ...grant, ...changeSources(grant, input.action, id), revision: randomUUID() })
        if (!next.success) return false
        await tx.update(tickets).set({ value: JSON.stringify(next.data) }).where(eq(tickets.id, row.id))
        if (input.action === "revoke") {
          await tx.delete(ComputerGrantTable).where(and(target, isNull(ComputerGrantTable.revokedAt),
            id === "all" ? undefined : eq(ComputerGrantTable.sourceKey, id === "cloud" ? CLOUD_CHAT_SOURCE_ID : id)))
        }
      }
      return true
    }
    return false
  })
}

export const proofPattern = /^Enrollment ([a-f0-9]{64})$/

function hostDevice(grant: Registration, runnerId: string, id: DeviceId) {
  return and(eq(devices.id, id), eq(devices.organizationId, grant.organizationId), eq(devices.ownerMemberId, grant.memberId),
    eq(devices.externalId, runnerId), eq(devices.kind, "desktop"), eq(devices.provider, "openwork_desktop"), isNull(devices.removedAt))
}

export async function verifiedHost(proof: string) {
  const id = ticketId(createHash("sha256").update(proof).digest("hex"))
  const [row] = await db.$primary.select().from(tickets).where(and(eq(tickets.id, id), active())).limit(1)
  if (!row || !row.identifier.startsWith(prefix)) return null
  const grant = registration.parse(JSON.parse(row.value))
  if (row.identifier !== identifier(grant) || await automationOwnerUserId(scope(grant)) !== grant.userId ||
    await findDisconnection(grant.organizationId, grant.memberId, grant.installId)) return null
  const flags = await getOrganizationFeatures(grant.organizationId, { userId: grant.userId })
  if (!flags.computers || !flags.computerTerminals) return null
  const runner = { ...actorSchema.parse(grant), runnerId: automationRunnerRowId(scope(grant)), enrollment: { id: row.id, value: row.value } }
  if (grant.deviceId) {
    const [device] = await db.$primary.select({ label: devices.label }).from(devices).where(hostDevice(grant, runner.runnerId, grant.deviceId))
    if (!device) return null
    grant.label = device.label
  }
  return { grant, runner, row, flags }
}

export type VerifiedHost = NonNullable<Awaited<ReturnType<typeof verifiedHost>>>

function hostRunner(grant: Registration, id: string, now: Date): typeof runners.$inferInsert {
  return {
    id, organization_id: grant.organizationId, owner_member_id: grant.memberId, install_id: grant.installId,
    concurrency: 1, protocol_version: 1, supported_execution_targets: ["desktop"],
    capabilities: [REMOTE_SESSION_ONLY_RUNNER_CAPABILITY, COMPUTER_SHELL_RUNNER_CAPABILITY],
    app_version: "headless", platform: grant.platform, last_seen_at: now, created_at: now, updated_at: now,
  }
}

async function restorePrunedRunner({ grant, runner, row }: VerifiedHost, deviceId: DeviceId) {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(tickets).where(and(eq(tickets.id, row.id), active())).for("update")
    if (current?.value !== row.value) return false
    const [device] = await tx.select({ id: devices.id }).from(devices)
      .where(hostDevice(grant, runner.runnerId, deviceId)).for("update")
    if (!device || await findDisconnection(grant.organizationId, grant.memberId, grant.installId, tx)) return false
    await tx.insert(runners).values(hostRunner(grant, runner.runnerId, new Date()))
      .onDuplicateKeyUpdate({ set: { id: sql`${runners.id}` } })
    return true
  })
}

async function activateHost({ grant, runner, row }: VerifiedHost) {
  const deviceId = createDenTypeId("remoteDevice")
  const value = JSON.stringify({ ...grant, deviceId })
  const activated = await db.transaction(async tx => {
    const [current] = await tx.select().from(tickets).where(and(eq(tickets.id, row.id), active())).for("update")
    if (current?.value !== row.value) return false
    const now = new Date()
    const { organizationId, memberId, platform, label } = grant
    await tx.insert(runners).values(hostRunner(grant, runner.runnerId, now))
    await tx.insert(devices).values({
      id: deviceId, organizationId, ownerMemberId: memberId, kind: "desktop", provider: "openwork_desktop",
      source: "desktop_app", externalId: runner.runnerId, platform, label, appVersion: "headless", state: "ready", lastSeenAt: now,
    })
    await recordRemoteDeviceEvent(tx, {
      organizationId, deviceId, actorId: memberId, actor: "device", type: "registered", now,
      message: "Enrolled a computer from the command line",
    })
    await tx.update(tickets).set({ value, expiresAt: grant.temporary ? temporaryLease() : maxDatabaseTimestamp }).where(eq(tickets.id, row.id))
    return true
  })
  if (!activated) return false
  grant.deviceId = deviceId
  runner.enrollment.value = value
  return true
}

export async function refreshHost(host: VerifiedHost, activate: boolean) {
  const { grant, runner, row, flags } = host
  if (activate && grant.deviceId) return null
  const identity = scope(grant)
  if (!grant.deviceId && !activate) {
    const [user] = await db.$primary.select({ email: AuthUserTable.email }).from(AuthUserTable).where(eq(AuthUserTable.id, grant.userId))
    if (!user) return null
    const { devices } = await enrollableSources(grant)
    const names = grant.sources.map(id => devices.find(d => d.id === id)?.label ?? id)
    return { pending: true, owner: user.email, label: grant.label, platform: grant.platform, temporary: grant.temporary, sandbox: grant.sandbox, sources: grant.sources, names }
  }
  const { devices: desktops } = await enrollableSources(grant)
  const permission = resolveSources(grant, desktops.map(d => d.id), flags.cloudChats)
  if (permission.native.length && (!await nativeChatAllowed(grant) || !await terminalAllowed(grant.organizationId))) return null
  if (permission.sandbox.length && (!await sandboxAllowed(host) || !await organizationAllowsComputerWork(grant.organizationId))) return null
  if (!grant.deviceId && !await activateHost(host)) return null
  let device = await runnerComputer(runner)
  if (!device && grant.deviceId && !grant.temporary && await restorePrunedRunner(host, grant.deviceId)) device = await runnerComputer(runner)
  if (!device || device.id !== grant.deviceId) return null
  const grants = permission.sandbox.map(id => {
    const folders = [id === CLOUD_CHAT_SOURCE_ID ? "/shared" : "/workspace"]
    return { source: { kind: "computer" as const, id }, folders, writableFolders: folders }
  })
  const previous = await readComputerAccess(device)
  if (grants.length && !previous.organizationAllows) return null
  if (previous.grants.some(p => !p.revokedAt && !grants.some(g => p.source.kind === "computer" && p.source.id === g.source.id)) || grants.some(g => !previous.grants.some(p =>
    p.source.kind === "computer" && p.source.id === g.source.id && p.folders[0] === g.folders[0]))) {
    if (await replaceComputerAccess(device, runner, { choice: grants.length ? "allow" : "off", grants }) !== true) return null
  }
  if (!activate && grant.temporary && row.expiresAt.getTime() < Date.now() + 60_000) {
    const saved = await db.transaction(async tx => {
      const [current] = await tx.select().from(tickets).where(and(eq(tickets.id, row.id), active())).for("update")
      if (current?.value !== row.value) return false
      await tx.update(tickets).set({ expiresAt: temporaryLease() }).where(eq(tickets.id, row.id))
      return true
    })
    if (!saved) return null
  }
  await sessionRunnerService.touchDesktopRunner(identity)
  return { computerId: device.id, label: device.label, ...permission, revision: grant.revision }
}

export async function sandboxAllowed({ grant, flags }: VerifiedHost) {
  if (grant.platform === "win32" && !flags.windowsLocalSandbox) return false
  const rules = await readAgentPermissionRulesForMember({ organizationId: grant.organizationId, orgMemberId: grant.memberId })
  return !rules.some(rule => ["shell", "edit", "external_directory", "private_value_terminal"].includes(rule.action) && rule.effect !== "allow")
}
