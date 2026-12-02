import { randomUUID } from "node:crypto"
import { and, eq, inArray, ne } from "@openwork-ee/den-db/drizzle"
import { AutomationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { automationService } from "../automations/service.js"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { env } from "../env.js"
import {
  formatListenerFilter,
  generateListenerSecret,
  listenerFilterMatches,
  listenerProviderSchema,
  parseListenerFilter,
  suppliedListenerSecretSchema,
  LISTENER_MAX_EVENT_CHARS,
  LISTENER_MAX_PER_MEMBER,
  LISTENER_ANY_EVENT,
  type ListenerProvider,
} from "./protocol.js"
import {
  acceptDelivery,
  deleteListener,
  findOwnedListener,
  insertListener,
  listDeliveries,
  listListeners,
  setListenerSecret,
  type ListenerRow,
} from "./repository.js"

export type ListenerScope = { organizationId: string; ownerMemberId: string; userId?: string }
export type ListenerTargetInput = { automationId: string } | { agentId: string }
export type ListenerRefusal = { ok: false; status: 400 | 404 | 409 | 429 | 503; error: string; message: string }

const refuse = (status: ListenerRefusal["status"], error: string, message: string): ListenerRefusal => ({ ok: false, status, error, message })
const notFound = () => refuse(404, "listener_not_found", "There is no listener with this id among your listeners.")

function ids(scope: ListenerScope) {
  return {
    organizationId: normalizeDenTypeId("organization", scope.organizationId),
    ownerMemberId: normalizeDenTypeId("member", scope.ownerMemberId),
  }
}

export function listenerWebhookUrl(listenerId: string): string | null {
  if (!env.apiPublicUrl) return null
  const url = new URL(env.apiPublicUrl)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null
  return `${url.origin}/v1/listeners/webhooks/${listenerId}`
}

async function resolveTarget(scope: ListenerScope, target: ListenerTargetInput) {
  const owner = ids(scope)
  let automationId: string
  if ("agentId" in target) {
    if (!isDenTypeId("personalAgent", target.agentId)) return refuse(404, "agent_not_found", "There is no agent with this id among your agents.")
    const routines = await db.$primary.select({ id: AutomationTable.id }).from(AutomationTable).where(and(
      eq(AutomationTable.organization_id, owner.organizationId), eq(AutomationTable.owner_member_id, owner.ownerMemberId),
      eq(AutomationTable.agent_id, normalizeDenTypeId("personalAgent", target.agentId)), ne(AutomationTable.state, "archived"),
    )).limit(2)
    if (routines.length === 0) return refuse(409, "agent_has_no_routine", "This agent has no routine to run, or it is not yours. Give it a routine first, then point the listener at the agent.")
    if (routines.length > 1 || !routines[0]) return refuse(409, "agent_has_several_routines", "This agent has more than one routine. Point the listener at one of them with automation:<id>.")
    automationId = routines[0].id
  } else {
    automationId = target.automationId
  }
  const current = await automationService.get(scope, automationId)
  if (!current || current.automation.state === "archived") return refuse(404, "automation_not_found", "There is no Automation with this id among your Automations.")
  if (current.revision.schedule.kind === "event" && !await organizationFeatureEnabled(scope.organizationId, "eventOnlyAgentRoutines", { userId: scope.userId })) return refuse(404, "feature_disabled", "Event-only routines are turned off.")
  if ((current.revision.executionTarget ?? "desktop") !== "cloud") return refuse(409, "listener_target_not_cloud", "A listener can only run an Automation that runs in OpenWork Cloud, because events arrive while your computer may be off.")
  if (current.revision.action?.kind !== "agent") return refuse(409, "listener_target_not_agent", "A listener can only run an Automation that gives an agent instructions.")
  return { ok: true as const, automationId: normalizeDenTypeId("automation", current.automation.id) }
}

async function targetNames(rows: readonly ListenerRow[]) {
  const wanted = [...new Set(rows.map((row) => row.automation_id))]
  if (wanted.length === 0) return new Map<string, { name: string; agentId: string | null; state: string }>()
  const found = await db.$primary.select({ id: AutomationTable.id, name: AutomationTable.name, agentId: AutomationTable.agent_id, state: AutomationTable.state })
    .from(AutomationTable).where(inArray(AutomationTable.id, wanted))
  return new Map(found.map((row) => [row.id, { name: row.name, agentId: row.agentId, state: row.state }]))
}

function view(row: ListenerRow, targets: Awaited<ReturnType<typeof targetNames>>) {
  const target = targets.get(row.automation_id)
  return {
    id: row.id,
    name: row.name,
    provider: listenerProviderSchema.catch("custom").parse(row.provider),
    event: row.event_name,
    filter: formatListenerFilter(row.filter),
    target: {
      automationId: row.automation_id,
      name: target?.name ?? null,
      agentId: target?.agentId ?? null,
      available: Boolean(target) && target?.state !== "archived",
    },
    url: listenerWebhookUrl(row.id),
    hasSecret: Boolean(row.secret),
    lastEventAt: row.last_event_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  }
}

export type ListenerView = ReturnType<typeof view>

export async function listListenerViews(scope: ListenerScope): Promise<ListenerView[]> {
  const owner = ids(scope)
  const rows = await listListeners(owner.organizationId, owner.ownerMemberId)
  const targets = await targetNames(rows)
  return rows.map((row) => view(row, targets))
}

export async function createListener(scope: ListenerScope, input: {
  name: string
  provider: ListenerProvider
  event: string
  filter?: string
  target: ListenerTargetInput
}): Promise<{ ok: true; listener: ListenerView; secret: string | null } | ListenerRefusal> {
  if (!listenerWebhookUrl("lsn")) return refuse(503, "listener_address_unavailable", "This OpenWork server has no public HTTPS address, so services cannot send it events.")
  const filter = input.filter === undefined ? null : parseListenerFilter(input.filter)
  if (filter && !filter.ok) return refuse(400, "invalid_filter", filter.message)
  const target = await resolveTarget(scope, input.target)
  if (!target.ok) return target
  const secret = generateListenerSecret(input.provider)
  const owner = ids(scope)
  const created = await insertListener({
    ...owner, name: input.name, provider: input.provider, eventName: input.event,
    filter: filter?.clauses ?? null, automationId: target.automationId, secret,
  })
  if (created.kind === "name_taken") return refuse(409, "listener_name_taken", `You already have a listener named ${input.name}. Remove it first or pick another name.`)
  if (created.kind === "limit") return refuse(409, "listener_limit", `You can have at most ${LISTENER_MAX_PER_MEMBER} listeners. Remove one first.`)
  return { ok: true, listener: view(created.listener, await targetNames([created.listener])), secret }
}

async function owned(scope: ListenerScope, listenerId: string) {
  if (!isDenTypeId("listener", listenerId)) return null
  const owner = ids(scope)
  return findOwnedListener(owner.organizationId, owner.ownerMemberId, normalizeDenTypeId("listener", listenerId))
}

export async function removeListener(scope: ListenerScope, listenerId: string): Promise<{ ok: true } | ListenerRefusal> {
  if (!isDenTypeId("listener", listenerId)) return notFound()
  const owner = ids(scope)
  return await deleteListener(owner.organizationId, owner.ownerMemberId, normalizeDenTypeId("listener", listenerId)) ? { ok: true } : notFound()
}

export async function setSecret(scope: ListenerScope, listenerId: string, supplied: string | undefined): Promise<{ ok: true; secret: string | null } | ListenerRefusal> {
  const listener = await owned(scope, listenerId)
  if (!listener) return notFound()
  const provider = listenerProviderSchema.catch("custom").parse(listener.provider)
  if (provider === "stripe") {
    const parsed = suppliedListenerSecretSchema.safeParse(supplied)
    if (!parsed.success) return refuse(400, "invalid_secret", "Paste the signing secret Stripe shows for this endpoint. It starts with whsec_.")
    await setListenerSecret(listener.id, parsed.data)
    return { ok: true, secret: null }
  }
  if (supplied !== undefined) return refuse(400, "secret_is_generated", "OpenWork generates the signing secret for this kind of listener. Send no secret to get a new one.")
  const secret = generateListenerSecret(provider)
  if (!secret) return refuse(400, "invalid_secret", "This listener needs a signing secret.")
  await setListenerSecret(listener.id, secret)
  return { ok: true, secret }
}

export async function testListener(scope: ListenerScope, listenerId: string, input: { event?: string; data?: unknown }): Promise<
  { ok: true; result: "queued" | "filtered" | "event_mismatch"; event: string } | ListenerRefusal
> {
  const listener = await owned(scope, listenerId)
  if (!listener) return notFound()
  const name = input.event ?? (listener.event_name === LISTENER_ANY_EVENT ? "test" : listener.event_name)
  if (listener.event_name !== LISTENER_ANY_EVENT && listener.event_name !== name) return { ok: true, result: "event_mismatch", event: name }
  const data = input.data ?? { test: true }
  if (!listenerFilterMatches(listener.filter, data)) return { ok: true, result: "filtered", event: name }
  const payload = JSON.stringify(data)
  if (payload.length > LISTENER_MAX_EVENT_CHARS) return refuse(400, "event_too_large", `Test data can be at most ${LISTENER_MAX_EVENT_CHARS} characters.`)
  const accepted = await acceptDelivery(listener, { id: `test:${randomUUID()}`, name, data }, payload)
  if (accepted === "busy") return refuse(429, "listener_busy", "This listener already has many events waiting. Try again when they have run.")
  if (accepted === "gone") return notFound()
  return { ok: true, result: "queued", event: name }
}

export async function listenerDeliveries(scope: ListenerScope, listenerId: string) {
  const listener = await owned(scope, listenerId)
  if (!listener) return null
  const rows = await listDeliveries(listener.id)
  return rows.map((row) => ({
    id: row.id, event: row.eventName, status: row.status, attempts: row.attempts,
    runId: row.runId, error: row.error, receivedAt: row.createdAt.toISOString(),
  }))
}
