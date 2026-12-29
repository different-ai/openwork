import { createHash, randomBytes } from "node:crypto"
import { and, eq, gt, isNull, lt } from "@openwork-ee/den-db/drizzle"
import { AuthVerificationTable as tickets, MemberTable as members, RemoteDeviceTable as devices } from "@openwork-ee/den-db/schema"
import { createDenTypeId, typeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { recordRemoteDeviceEvent } from "../remote-device-events.js"

const owner = z.object({
  organizationId: typeId.schema("organization"),
  memberId: typeId.schema("member"),
  userId: typeId.schema("user"),
})
export const pairSchema = z.strictObject({
  label: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+$/u),
  sourceId: typeId.schema("remoteDevice").optional(),
})
export const enrollSchema = z.strictObject({ platform: z.enum(["win32", "linux", "darwin"]) })
const grantSchema = owner.extend({
  ...pairSchema.shape, deviceId: typeId.schema("remoteDevice"), renewWhileRunning: z.boolean().optional(),
})
const HOST_LEASE_MS = 15 * 60_000
const LEGACY_LIMIT_MS = 8 * 60 * 60_000
type Grant = z.infer<typeof grantSchema>
type Purpose = "pair" | "host"

function ticket(purpose: Purpose, secret: string) {
  const identifier = `computer-terminal:${purpose}`
  return { identifier, id: createHash("sha256").update(`${identifier}:${secret}`).digest("hex") }
}

function match(purpose: Purpose, secret: string) {
  const { id, identifier } = ticket(purpose, secret)
  return and(eq(tickets.id, id), eq(tickets.identifier, identifier), gt(tickets.expiresAt, new Date()))
}

export const enrollment = {
  async issue(actor: z.infer<typeof owner>, input: z.infer<typeof pairSchema>) {
    const code = randomBytes(16).toString("hex")
    const grant: Grant = { ...owner.parse(actor), ...input, deviceId: createDenTypeId("remoteDevice") }
    await db.insert(tickets).values({
      ...ticket("pair", code), value: JSON.stringify(grant), expiresAt: new Date(Date.now() + 5 * 60_000),
    })
    return { code, computerId: grant.deviceId }
  },

  async lookup(purpose: Purpose, secret: string) {
    const [row] = await db.$primary.select({ value: tickets.value }).from(tickets).where(match(purpose, secret)).limit(1)
    if (!row) return null
    const grant = grantSchema.parse(JSON.parse(row.value))
    const [active] = await db.$primary.select({ id: members.id }).from(members).where(and(
      eq(members.id, grant.memberId), eq(members.organizationId, grant.organizationId),
      eq(members.userId, grant.userId), isNull(members.removedAt),
    )).limit(1)
    return active ? grant : null
  },

  async redeem(code: string, grant: Grant, platform: z.infer<typeof enrollSchema>["platform"], renewWhileRunning: boolean) {
    const token = randomBytes(32).toString("hex")
    const { deviceId, organizationId, memberId, label, sourceId } = grant
    return db.transaction(async tx => {
      const [row] = await tx.select().from(tickets).where(match("pair", code)).limit(1).for("update")
      if (!row || grantSchema.parse(JSON.parse(row.value)).deviceId !== deviceId || row.expiresAt.getTime() <= Date.now()) return null
      const now = new Date()
      await tx.delete(tickets).where(eq(tickets.id, row.id))
      await tx.insert(tickets).values({
        ...ticket("host", token), value: JSON.stringify({ ...grant, renewWhileRunning }),
        expiresAt: new Date(now.getTime() + (renewWhileRunning ? HOST_LEASE_MS : LEGACY_LIMIT_MS)),
      })
      await tx.insert(devices).values({
        id: deviceId, organizationId, ownerMemberId: memberId, label, platform,
        kind: "desktop", provider: "openwork_desktop", source: "desktop_app",
        externalId: `terminal:${deviceId}`, state: "ready", lastSeenAt: now,
      })
      await recordRemoteDeviceEvent(tx, {
        organizationId, deviceId, actorId: memberId, actor: "device", type: "registered", now,
        message: "Paired a terminal without signing in on the computer",
      })
      return { token, computerId: deviceId, label, sourceId, memberId, organizationId, renewWhileRunning }
    })
  },

  async heartbeat(grant: Grant, token: string, stop: boolean) {
    if (stop) {
      await db.delete(tickets).where(match("host", token))
      return
    }
    if (grant.renewWhileRunning) {
      await db.update(tickets).set({ expiresAt: new Date(Date.now() + HOST_LEASE_MS) }).where(and(
        match("host", token), lt(tickets.expiresAt, new Date(Date.now() + HOST_LEASE_MS / 2)),
      ))
    }
    await db.update(devices).set({ lastSeenAt: new Date() }).where(and(
      eq(devices.id, grant.deviceId), eq(devices.organizationId, grant.organizationId),
      eq(devices.ownerMemberId, grant.memberId), isNull(devices.removedAt),
      lt(devices.lastSeenAt, new Date(Date.now() - 30_000)),
    ))
  },
}
