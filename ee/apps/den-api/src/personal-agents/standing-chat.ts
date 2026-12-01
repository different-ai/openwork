import { and, desc, eq, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentChatTurnTable, PersonalAgentConversationTable, PersonalAgentRevisionTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { conversationReferenceInstructions, conversationReferencesPrompt, readConversationReferencesPrompt } from "@openwork/types/conversation-references"
import type { PersonalAgentChatTurn, SendPersonalAgentChatMessage } from "@openwork/types/den/personal-agents"
import { db } from "../db.js"
import { markFeaturesUsed } from "../feature-usage.js"
import { organizationFeatureEnabled } from "../features.js"
import { createHeadlessRunnerClient, defaultHeadlessRunnerDeps } from "../headless-runner/client.js"
import { mintHeadlessRunMcpToken } from "../mcp/headless-run-token-mint.js"
import { readOrganizationWrittenToolRules } from "../tool-permissions/rules.js"
import { cloudAgentGatewayAccess } from "../workbot/gateway-model.js"
import { personalAgentChatTurnScope } from "../mcp/workbot-turn-limits.js"
import { organizationCloudModelSelection } from "../workbot/model.js"
import type { PersonalAgentAccess, PersonalAgentCaller } from "./access.js"
import { personalAgentComputerOn } from "./connector-access.js"
import { PERSONAL_AGENT_CHAT_TIMEOUT_MS, personalAgentChatDispatchContext } from "./permissions-dispatch.js"
import { standingChatParts } from "./standing-chat-parts.js"

const conversations = PersonalAgentConversationTable
const turns = PersonalAgentChatTurnTable
const HISTORY_LIMIT = 100
const unavailable = "personal_agent_chat_unavailable"
const failed = "personal_agent_chat_failed"

type ChatTurn = typeof turns.$inferSelect
type Actor = PersonalAgentCaller & { userId: string }

function view(turn: ChatTurn): PersonalAgentChatTurn {
  const parsed = readConversationReferencesPrompt(turn.message)
  return {
    id: turn.id,
    clientMessageId: turn.client_message_id,
    message: parsed.text,
    ...(parsed.references.length > 0 ? { references: parsed.references } : {}),
    status: turn.status,
    reply: turn.reply,
    error: turn.error,
    createdAt: turn.created_at.toISOString(),
    finishedAt: turn.finished_at?.toISOString() ?? null,
  }
}

function runner(actor: Actor) {
  const deps = defaultHeadlessRunnerDeps(process.env, { memberId: actor.memberId })
  return deps ? createHeadlessRunnerClient(deps) : null
}

function conversationScope(actor: Actor, agent: PersonalAgentAccess) {
  return and(eq(conversations.organization_id, normalizeDenTypeId("organization", actor.organizationId)),
    eq(conversations.agent_id, normalizeDenTypeId("personalAgent", agent.agentId)),
    eq(conversations.member_id, normalizeDenTypeId("member", actor.memberId)))
}

function sessionId(conversationId: string) {
  return `hs_agent_${conversationId}`
}

function runnerOwner(actor: Actor) {
  return `agent-chat:${actor.organizationId}:${actor.memberId}`
}

async function settle(turn: ChatTurn, outcome: { status: "failed" | "succeeded"; reply: string | null; error: string | null }) {
  await db.update(turns).set({ ...outcome, finished_at: new Date() }).where(and(eq(turns.id, turn.id), eq(turns.status, "running")))
  const [stored] = await db.$primary.select().from(turns).where(eq(turns.id, turn.id)).limit(1)
  return stored ?? turn
}

async function refresh(actor: Actor, turn: ChatTurn) {
  if (turn.status !== "running") return turn
  const client = runner(actor)
  const session = sessionId(turn.conversation_id)
  const read = await client?.readSession(session, { messageId: turn.id, limit: 1, outputs: "none", expectedOwner: runnerOwner(actor) }).catch(() => null)
  if (read?.ok) {
    const status = read.value.turns.find((entry) => entry.messageId === turn.id)?.status
    if (status === "completed") return settle(turn, { status: "succeeded", reply: read.value.finalAssistantText, error: null })
    if (status === "failed" || status === "aborted" || status === "interrupted") {
      return settle(turn, { status: "failed", reply: null, error: failed })
    }
  }
  if (Date.now() - turn.created_at.getTime() < PERSONAL_AGENT_CHAT_TIMEOUT_MS) return turn
  await client?.abort(session, turn.id).catch(() => null)
  return settle(turn, { status: "failed", reply: null, error: unavailable })
}

async function refreshActive(actor: Actor, agent: PersonalAgentAccess) {
  const [active] = await db.$primary.select({ turn: turns }).from(conversations)
    .innerJoin(turns, eq(turns.conversation_id, conversations.id))
    .where(and(conversationScope(actor, agent), eq(turns.status, "running"))).limit(1)
  if (active) await refresh(actor, active.turn)
}

export async function listStandingChat(actor: Actor, agent: PersonalAgentAccess) {
  await refreshActive(actor, agent)
  const rows = await db.$primary.select({ turn: turns }).from(conversations)
    .innerJoin(turns, eq(turns.conversation_id, conversations.id))
    .where(conversationScope(actor, agent)).orderBy(desc(turns.created_at), desc(turns.id)).limit(HISTORY_LIMIT)
  const latest = rows[0]?.turn
  if (!latest) return { turns: [] }
  const snapshot = await runner(actor)?.readSession(sessionId(latest.conversation_id), {
    turns: HISTORY_LIMIT, limit: 500, outputs: "none", expectedOwner: runnerOwner(actor),
  }).catch(() => null)
  const parts = snapshot?.ok ? standingChatParts(new Set(rows.map(({ turn }) => turn.id)), snapshot.value.messages) : null
  return { turns: rows.reverse().map(({ turn }) => ({ ...view(turn), parts: parts?.get(turn.id) })) }
}

export async function sendStandingChat(actor: Actor, agent: PersonalAgentAccess, input: SendPersonalAgentChatMessage) {
  await refreshActive(actor, agent)
  const conversationMentionsEnabled = await organizationFeatureEnabled(actor.organizationId, "conversationMentions", { userId: actor.userId })
  const references = conversationMentionsEnabled && input.references?.length ? input.references : []
  const storedMessage = conversationReferencesPrompt(input.message, references)
  const admitted = await db.transaction(async (tx) => {
    const id = createDenTypeId("personalAgentChat")
    await tx.insert(conversations).values({ id, organization_id: normalizeDenTypeId("organization", actor.organizationId),
      agent_id: normalizeDenTypeId("personalAgent", agent.agentId), member_id: normalizeDenTypeId("member", actor.memberId) })
      .onDuplicateKeyUpdate({ set: { id: sql`${conversations.id}` } })
    const [conversation] = await tx.select({ id: conversations.id }).from(conversations).where(conversationScope(actor, agent)).limit(1).for("update")
    if (!conversation) throw new Error(unavailable)
    const inConversation = eq(turns.conversation_id, conversation.id)
    const [previous] = await tx.select().from(turns).where(and(inConversation, eq(turns.client_message_id, input.clientMessageId))).limit(1).for("update")
    if (previous) {
      if (previous.message !== storedMessage) return { error: "personal_agent_chat_idempotency_conflict" }
      return { turn: previous, created: false }
    }
    if (agent.pausedAt !== null) return { error: "personal_agent_paused" }
    const [active] = await tx.select({ id: turns.id }).from(turns).where(and(inConversation, eq(turns.status, "running"))).limit(1).for("update")
    if (active) return { error: "personal_agent_chat_busy" }
    const now = new Date()
    const turn: ChatTurn = { id: createDenTypeId("personalAgentChatTurn"), conversation_id: conversation.id, client_message_id: input.clientMessageId,
      message: storedMessage, status: "running", reply: null, error: null, finished_at: null, created_at: now, updated_at: now }
    await tx.insert(turns).values(turn)
    return { turn, created: true }
  })
  if (!admitted.turn) return { error: admitted.error }
  if (!admitted.created) return { turn: view(admitted.turn) }
  if (references.length > 0) {
    markFeaturesUsed({ organizationId: actor.organizationId, memberId: actor.memberId, keys: ["conversationMentions"] })
  }
  const { turn } = admitted
  const client = runner(actor)
  if (!client) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
  let dispatched = false
  try {
    const session = sessionId(turn.conversation_id)
    const [definition] = await db.$primary.select({ name: PersonalAgentTable.name, brief: PersonalAgentRevisionTable.brief })
      .from(PersonalAgentTable).innerJoin(PersonalAgentRevisionTable, eq(PersonalAgentRevisionTable.id, PersonalAgentTable.current_revision_id))
      .where(and(eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", agent.agentId)), isNull(PersonalAgentTable.paused_at), eq(PersonalAgentTable.state, "active"))).limit(1)
    const [model, organizationRules] = await Promise.all([
      organizationCloudModelSelection(actor),
      readOrganizationWrittenToolRules(actor.organizationId, { fresh: true }),
    ])
    if (!definition || !model) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
    const mentionGuidance = conversationMentionsEnabled ? `\n\n${conversationReferenceInstructions({ personalAgent: true })}` : ""
    const prepared = await client.putSession(session, {
      title: definition.name,
      instructions: `You are ${definition.name}. You are speaking privately with the current member. Follow the organization rules and then the agent brief below. Never claim a connector action completed unless the tool confirms it. Speak in plain words: name apps, tools and skills by their human titles (for example "List issues" in Linear or "Sales overview"), never raw identifiers like linear_list_issues, plugin:..., or skill:.... If a tool or skill needs approval, say in one short sentence what you asked to use; OpenWork continues automatically as soon as the person approves.\n\nYour agent id is ${agent.agentId}. Your routines, memory and requests are OpenWork tools that take it as the path id: a routine is what you do on a schedule, so when the member asks you to do something regularly, add or change a routine with those tools rather than describing one. You can have several routines. Before you add one, list the routines you already have so you do not repeat one, and search for the connected apps it needs; ask for access to any that are off, so the routine can do its work. Skills are granted one by one under Skills: when a skill fits, search for it, and if it appears in offTools under Skills, ask for that exact skill with request_agent_connector_access. Your name and brief are yours to keep current: when the member tells you what you are for, or your brief says you have no job yet, update your own name and brief with those tools so later chats and runs start from it. You do not need a routine to help: answer and do one-off work in this chat. Computer is a connector too: a Linux computer of your own for work that needs real programs, files or code. When it is on you have the bash and look tools; when it is off, ask for it like any other connector.${mentionGuidance}\n\nOrganization rules:\n${organizationRules}\n\nAgent brief:\n${definition.brief}`,
      profile: "agent_chat",
      computer: await personalAgentComputerOn({ scopes: new Set([personalAgentChatTurnScope(turn.id)]), organizationId: actor.organizationId, memberId: actor.memberId }),
      owner: runnerOwner(actor),
      strict: true,
    })
    const context = prepared.ok && await personalAgentChatDispatchContext(turn.id, actor.organizationId, actor.memberId, actor.userId)
    if (!context || context.paused) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
    const modelAccess = await cloudAgentGatewayAccess(actor, model)
    if (!modelAccess) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
    const { token } = await mintHeadlessRunMcpToken({ ...actor, ttlMs: PERSONAL_AGENT_CHAT_TIMEOUT_MS, scopes: [personalAgentChatTurnScope(turn.id)] })
    dispatched = true
    const sent = await client.sendAgentChatTurn({
      sessionId: session, messageId: turn.id, prompt: turn.message, model, modelAccess, agentChatToken: token,
    })
    if (!sent.ok && sent.status < 500) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
  } catch {
    if (!dispatched) return { turn: view(await settle(turn, { status: "failed", reply: null, error: unavailable })) }
  }
  return { turn: view(turn) }
}
