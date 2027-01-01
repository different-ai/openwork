import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { and, asc, eq, inArray, lt } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentRevisionTable, PersonalAgentSlackChannelTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { PersonalAgentChatTurn } from "@openwork/types/den/personal-agents"
import { db } from "../db.js"
import { canManagePersonalAgent, personalAgentAccess, personalAgentAccessRows, type PersonalAgentAccess } from "./access.js"
import { extractAgentSummary } from "./slack-channel-router.js"
import { listStandingChat, sendStandingChat } from "./standing-chat.js"

export const MAX_AGENT_ASK_DEPTH = 3

export type TeammateAgent = { id: string; name: string; summary: string; paused: boolean; slackChannels: string[] }

export type AskAgentOutcome =
  | { ok: true; agentId: string; agentName: string; turnId: string; status: "succeeded" | "running" | "failed"; reply: string | null; error: string | null }
  | { ok: false; error: "agent_not_found" | "agent_ambiguous" | "self_call_forbidden" | "cycle_detected" | "depth_exceeded" | "agent_paused" | "agent_busy" | "agent_unavailable"; message: string }

type Actor = { organizationId: string; memberId: string; userId: string }
type AccessibleEntry = { agent: typeof PersonalAgentTable.$inferSelect; role: PersonalAgentAccess["role"] }
type AskAgentError = Extract<AskAgentOutcome, { ok: false }>

const activeAskChains = new Map<string, readonly string[]>()
const notFound = { ok: false, error: "agent_not_found", message: "No accessible agent matches that name or id." } satisfies AskAgentError
const paused = { ok: false, error: "agent_paused", message: "That agent is currently paused." } satisfies AskAgentError

async function accessibleAgents(actor: Actor): Promise<AccessibleEntry[]> {
  const entries: AccessibleEntry[] = []
  const pageSize = 100
  let cursor: AccessibleEntry["agent"]["id"] | undefined
  while (true) {
    const rows = await personalAgentAccessRows(actor, and(
      eq(PersonalAgentTable.state, "active"),
      cursor ? lt(PersonalAgentTable.id, cursor) : undefined,
    ), pageSize, true)
    for (const row of rows) entries.push({ agent: row.agent, role: row.role })
    cursor = rows.at(-1)?.agent.id
    if (rows.length < pageSize || !cursor) return entries
  }
}

export function activeAgentAskChain(turnId: string | undefined): readonly string[] | undefined {
  return turnId ? activeAskChains.get(turnId) : undefined
}

export async function listTeammateAgents(actor: Actor, options?: { excludeAgentId?: string; includePaused?: boolean }): Promise<TeammateAgent[]> {
  const entries = (await accessibleAgents(actor)).filter(({ agent }) =>
    agent.state === "active" && agent.id !== options?.excludeAgentId && (options?.includePaused || agent.paused_at === null))
  if (entries.length === 0) return []

  const manageableIds = entries.filter(({ role }) => canManagePersonalAgent(role)).map(({ agent }) => agent.id)
  const bindings = PersonalAgentSlackChannelTable
  const revisions = PersonalAgentRevisionTable
  const [channels, briefs] = await Promise.all([
    manageableIds.length > 0
      ? db.$primary.select({ agentId: bindings.agent_id, name: bindings.channel_name, id: bindings.slack_channel_id })
        .from(bindings).where(and(
          eq(bindings.organization_id, normalizeDenTypeId("organization", actor.organizationId)),
          inArray(bindings.agent_id, manageableIds),
        )).orderBy(asc(bindings.created_at), asc(bindings.id))
      : Promise.resolve([]),
    db.$primary.select({ id: revisions.id, brief: revisions.brief }).from(revisions)
      .where(inArray(revisions.id, entries.map(({ agent }) => agent.current_revision_id))),
  ])
  const channelsByAgent = new Map<string, string[]>()
  for (const channel of channels) {
    const name = channel.name ? `#${channel.name}` : channel.id
    const existing = channelsByAgent.get(channel.agentId)
    if (existing) existing.push(name)
    else channelsByAgent.set(channel.agentId, [name])
  }
  const briefByRevision = new Map(briefs.map(({ id, brief }) => [id, brief]))
  return entries.map(({ agent, role }) => ({
    id: agent.id,
    name: agent.name,
    summary: extractAgentSummary(briefByRevision.get(agent.current_revision_id) ?? ""),
    paused: agent.paused_at !== null,
    slackChannels: canManagePersonalAgent(role) ? (channelsByAgent.get(agent.id) ?? []) : [],
  }))
}

function sendError(error: unknown): AskAgentError {
  const code = error instanceof Error ? error.message : error
  if (code === "personal_agent_paused") return paused
  if (code === "personal_agent_chat_busy") return { ok: false, error: "agent_busy", message: "That agent is already working on a message." }
  return { ok: false, error: "agent_unavailable", message: "That agent could not receive the message." }
}

function resolveTarget(entries: readonly AccessibleEntry[], rawTarget: string) {
  const trimmed = rawTarget.trim().replace(/^@+/, "").trim()
  if (!trimmed) return []
  const exactId = entries.find(({ agent }) => agent.id === trimmed)
  if (exactId) return [exactId.agent]
  const lowered = trimmed.toLowerCase()
  const exactName = entries.filter(({ agent }) => agent.name.toLowerCase() === lowered).map(({ agent }) => agent)
  if (exactName.length > 0) return exactName
  const firstWord = entries.filter(({ agent }) => agent.name.toLowerCase().split(/\s+/)[0] === lowered).map(({ agent }) => agent)
  if (firstWord.length > 0) return firstWord
  return []
}

async function waitForTurn(actor: Actor, access: PersonalAgentAccess, turn: PersonalAgentChatTurn, waitMs: number, signal?: AbortSignal): Promise<PersonalAgentChatTurn> {
  if (turn.status !== "running" || !(waitMs > 0) || signal?.aborted) return turn
  const controller = new AbortController()
  const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const poll = async () => {
    while (!lifetime.aborted) {
      await delay(500, undefined, { signal: lifetime })
      if (lifetime.aborted) break
      const result = await listStandingChat(actor, access).catch(() => null)
      if (lifetime.aborted) break
      const updated = result?.turns.find((entry) => entry.id === turn.id)
      if (updated && updated.status !== "running") return updated
    }
    return turn
  }
  try {
    return await Promise.race([delay(waitMs, turn, { signal: lifetime }), poll()])
  } catch (error) {
    if (lifetime.aborted) return turn
    throw error
  } finally {
    controller.abort()
  }
}

export async function askTeammateAgent(input: {
  actor: Actor
  target: string
  message: string
  callerAgentId?: string
  callerAgentName?: string
  callerTurnId?: string
  chain?: readonly string[]
  requestId?: string
  waitMs?: number
  signal?: AbortSignal
}): Promise<AskAgentOutcome> {
  const inherited = input.chain ?? activeAgentAskChain(input.callerTurnId)
  const chain = inherited
    ? (input.callerAgentId && !inherited.includes(input.callerAgentId) ? [...inherited, input.callerAgentId] : [...inherited])
    : (input.callerAgentId ? [input.callerAgentId] : [])
  if (chain.length >= MAX_AGENT_ASK_DEPTH) {
    return { ok: false, error: "depth_exceeded", message: "Reached the maximum agent-to-agent handoff depth (3). Report back to the person." }
  }

  const entries = await accessibleAgents(input.actor)
  const matches = resolveTarget(entries, input.target)
  if (matches.length > 1) {
    const names = matches.map((agent) => `${agent.name} (${agent.id})`).join(", ")
    return { ok: false, error: "agent_ambiguous", message: `More than one agent matches: ${names}. Pass an exact id.` }
  }
  const [target] = matches
  if (!target) return notFound
  if (target.id === input.callerAgentId) return { ok: false, error: "self_call_forbidden", message: "An agent cannot ask itself." }
  if (chain.includes(target.id)) return { ok: false, error: "cycle_detected", message: "That agent is already earlier in this handoff chain." }

  const { organizationId, memberId } = input.actor
  const access = await personalAgentAccess({ organizationId, memberId }, target.id, true)
  if (!access || access.state !== "active") return notFound
  if (access.pausedAt !== null) return paused

  const framedMessage = input.callerAgentName ? `[Message from teammate agent ${input.callerAgentName}]\n${input.message}` : input.message
  const sent = await sendStandingChat(input.actor, access, {
    clientMessageId: input.requestId ?? `ask_${randomUUID()}`,
    message: framedMessage,
  }).catch((error: unknown) => ({ error, turn: undefined }))
  if (!sent.turn) return sendError(sent.error)

  const nextChain = [...chain, target.id]
  activeAskChains.set(sent.turn.id, nextChain)
  try {
    const current = await waitForTurn(input.actor, access, sent.turn, Math.min(input.waitMs ?? 20_000, 25_000), input.signal)
    return { ok: true, agentId: target.id, agentName: target.name, turnId: current.id, status: current.status, reply: current.reply, error: current.error }
  } finally {
    activeAskChains.delete(sent.turn.id)
  }
}
