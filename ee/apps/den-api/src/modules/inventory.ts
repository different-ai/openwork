import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { listMemberComputers } from "../computers/member.js"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { personalAgentAccessRows } from "../personal-agents/access.js"
import type { Actor } from "./registry.js"

const emptyArgs = z.strictObject({})
const agentLimit = 100

type Entry = { id: string; name: string }
type Check = () => Promise<void>

async function readForMember<T>(
  actor: Actor,
  args: unknown,
  signal: AbortSignal,
  check: Check,
  read: () => Promise<T>,
  feature?: "computers" | "personalAgents",
): Promise<T> {
  if (!emptyArgs.safeParse(args).success) throw new Error("module_inventory_invalid_arguments")
  signal.throwIfAborted()
  await check()
  signal.throwIfAborted()
  if (feature && !await organizationFeatureEnabled(actor.organizationId, feature, { userId: actor.userId, database: db.$primary })) {
    throw new Error("module_inventory_feature_disabled")
  }
  signal.throwIfAborted()
  const result = await read()
  signal.throwIfAborted()
  await check()
  signal.throwIfAborted()
  return result
}

export function currentUser(actor: Actor, args: unknown, signal: AbortSignal, check: Check): Promise<Entry> {
  return readForMember(actor, args, signal, check, async () => {
    const [user] = await db.$primary.select({ id: AuthUserTable.id, name: AuthUserTable.name })
      .from(AuthUserTable).where(eq(AuthUserTable.id, normalizeDenTypeId("user", actor.userId))).limit(1)
    if (!user) throw new Error("module_inventory_user_not_found")
    return { id: user.id, name: user.name }
  })
}

export function listComputers(actor: Actor, args: unknown, signal: AbortSignal, check: Check): Promise<{ computers: Entry[] }> {
  return readForMember(actor, args, signal, check, async () => {
    const { computers } = await listMemberComputers({
      organizationId: normalizeDenTypeId("organization", actor.organizationId),
      memberId: normalizeDenTypeId("member", actor.memberId),
    })
    return { computers: computers.filter(({ reach }) => reach.outcome === "allow").map(({ id, label }) => ({ id, name: label })) }
  }, "computers")
}

export function listAgents(actor: Actor, args: unknown, signal: AbortSignal, check: Check): Promise<{ agents: Entry[] }> {
  return readForMember(actor, args, signal, check, async () => {

    const rows = await personalAgentAccessRows({ organizationId: actor.organizationId, memberId: actor.memberId },
      eq(PersonalAgentTable.state, "active"), agentLimit, true)
    return { agents: rows.map(({ agent }) => ({ id: agent.id, name: agent.name })) }
  }, "personalAgents")
}
