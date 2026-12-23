import { and, desc, eq, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentChatTurnTable, PersonalAgentConversationTable, PersonalAgentRevisionTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { personalAgentChatMemoryInstructions } from "@openwork/automations"
import { conversationReferenceInstructions, conversationReferencesPrompt, readConversationReferencesPrompt } from "@openwork/types/conversation-references"
import type {
  PersonalAgentChatTurn,
  PersonalAgentDesktopActionRequest,
  PersonalAgentDesktopViewerRequest,
  PersonalAgentDesktopViewerResponse,
  SendPersonalAgentChatMessage,
} from "@openwork/types/den/personal-agents"
import { personalAgentImageSchema } from "@openwork/types/den/personal-agents"
import { readStandingChatInput, storeStandingChatInput } from "./standing-chat-input.js"
import { db } from "../db.js"
import { runnerDrive } from "../drives/runner.js"
import { markFeaturesUsed } from "../feature-usage.js"
import { getOrganizationFeatures, organizationFeatureEnabled } from "../features.js"
import { createHeadlessRunnerClient, defaultHeadlessRunnerDeps, type RunnerResult } from "../headless-runner/client.js"
import { revokeHeadlessResumeGrantsForTurn } from "../headless-runner/resume-grant-revocation.js"
import { resumeGrantForTurn } from "../headless-runner/resume-grants.js"
import { mintHeadlessRunMcpToken } from "../mcp/headless-run-token-mint.js"
import { PreferenceRefusal, resolveExperiencePreference } from "../model-preferences/resolve.js"
import { personalAgentSpend } from "./spend.js"
import { readOrganizationWrittenToolRules } from "../tool-permissions/rules.js"
import { cloudAgentGatewayAccess } from "../workbot/gateway-model.js"
import { personalAgentChatTurnScope } from "../mcp/workbot-turn-limits.js"
import { organizationCloudModelSelection } from "../workbot/model.js"
import type { PersonalAgentAccess, PersonalAgentCaller } from "./access.js"
import { personalAgentComputerEnabledForAgent, personalAgentComputerOn } from "./connector-access.js"
import { readPersonalAgentNotes } from "./memory.js"
import { PERSONAL_AGENT_CHAT_MAX_RUNTIME_MS, personalAgentChatDispatchContext } from "./permissions-dispatch.js"
import { standingChatDesktopActivity } from "./standing-chat-desktop.js"
import { handBackStandingChatDesktop, openStandingChatDesktopSession, viewerStopsTurn } from "./standing-chat-desktop-control.js"
import { standingChatOutputs } from "./standing-chat-outputs.js"
import { standingChatParts } from "./standing-chat-parts.js"

const conversations = PersonalAgentConversationTable
const turns = PersonalAgentChatTurnTable
const HISTORY_LIMIT = 100
const unavailable = "personal_agent_chat_unavailable"
const failed = "personal_agent_chat_failed"

type ChatTurn = typeof turns.$inferSelect
type Actor = PersonalAgentCaller & { userId: string }

function view(turn: ChatTurn): PersonalAgentChatTurn {
  const stored = readStandingChatInput(turn.message)
  const parsed = readConversationReferencesPrompt(stored.text)
  return {
    id: turn.id,
    clientMessageId: turn.client_message_id,
    message: parsed.text,
    ...(stored.attachments.length ? { attachments: stored.attachments } : {}),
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

async function settle(actor: Actor, turn: ChatTurn, outcome: { status: "failed" | "succeeded"; reply: string | null; error: string | null }) {
  await db.update(turns).set({ ...outcome, finished_at: new Date() }).where(and(eq(turns.id, turn.id), eq(turns.status, "running")))
  await revokeHeadlessResumeGrantsForTurn({ ...actor, sessionId: sessionId(turn.conversation_id), messageId: turn.id })
  const [stored] = await db.$primary.select().from(turns).where(eq(turns.id, turn.id)).limit(1)
  return stored ?? turn
}

function runnerRefusedResumeGrant(sent: RunnerResult<unknown>) {
  return !sent.ok && sent.status === 400 && sent.error === "invalid_agent_chat_turn"
}

async function refresh(actor: Actor, turn: ChatTurn) {
  if (turn.status !== "running") return turn
  const client = runner(actor)
  const session = sessionId(turn.conversation_id)
  const read = await client?.readSession(session, { messageId: turn.id, limit: 1, outputs: "none", expectedOwner: runnerOwner(actor) }).catch(() => null)
  if (read?.ok) {
    const status = read.value.turns.find((entry) => entry.messageId === turn.id)?.status
    if (status === "completed") return settle(actor, turn, { status: "succeeded", reply: read.value.finalAssistantText, error: null })
    if (status === "failed" || status === "aborted" || status === "interrupted") {
      return settle(actor, turn, { status: "failed", reply: null, error: failed })
    }
  }
  if (Date.now() - turn.created_at.getTime() < PERSONAL_AGENT_CHAT_MAX_RUNTIME_MS) return turn
  await client?.abort(session, turn.id).catch(() => null)
  return settle(actor, turn, { status: "failed", reply: null, error: unavailable })
}

async function refreshActive(actor: Actor, agent: PersonalAgentAccess) {
  const [active] = await db.$primary.select({ turn: turns }).from(conversations)
    .innerJoin(turns, eq(turns.conversation_id, conversations.id))
    .where(and(conversationScope(actor, agent), eq(turns.status, "running"))).limit(1)
  if (active) await refresh(actor, active.turn)
}

export async function standingChatSession(actor: Actor, agent: PersonalAgentAccess) {
  const [conversation] = await db.$primary.select({ id: conversations.id }).from(conversations).where(conversationScope(actor, agent)).limit(1)
  return conversation ? sessionId(conversation.id) : null
}

export async function uploadStandingChatImage(actor: Actor, agent: PersonalAgentAccess, input: { name: string; mediaType: string; bytes: ArrayBuffer }) {
  const client = runner(actor)
  if (!client || !await organizationFeatureEnabled(actor.organizationId, "personalAgents", { userId: actor.userId })) return null
  const session = await ensureStandingChatConversation(actor, agent)
  if (!session) return null
  const prepared = await client.putSession(session, { profile: "agent_chat", owner: runnerOwner(actor), driveFolder: await runnerDrive(actor, agent.agentId), files: true, strict: true })
  if (!prepared.ok) return null
  const uploaded = await client.uploadFile(session, input)
  if (!uploaded.ok) return null
  const parsed = personalAgentImageSchema.safeParse({ id: uploaded.value.id, name: uploaded.value.name, mediaType: uploaded.value.mediaType, size: uploaded.value.size })
  return parsed.success ? parsed.data : null
}

export async function downloadStandingChatFile(actor: Actor, agent: PersonalAgentAccess, fileId: string) {
  const session = await standingChatSession(actor, agent)
  if (!session) return null
  return runner(actor)?.downloadFile(session, fileId) ?? null
}

export async function readStandingChatFilePreview(actor: Actor, agent: PersonalAgentAccess, fileId: string) {
  const session = await standingChatSession(actor, agent)
  if (!session) return null
  return runner(actor)?.previewManifest(session, fileId) ?? null
}

export async function downloadStandingChatFilePreviewPage(actor: Actor, agent: PersonalAgentAccess, fileId: string, page: number) {
  const session = await standingChatSession(actor, agent)
  if (!session) return null
  return runner(actor)?.previewPage(session, fileId, page) ?? null
}

const DESKTOP_VIEWS = ["browser", "computer"] as const

async function ensureStandingChatConversation(actor: Actor, agent: PersonalAgentAccess) {
  const id = createDenTypeId("personalAgentChat")
  await db.insert(conversations).values({
    id,
    organization_id: normalizeDenTypeId("organization", actor.organizationId),
    agent_id: normalizeDenTypeId("personalAgent", agent.agentId),
    member_id: normalizeDenTypeId("member", actor.memberId),
  }).onDuplicateKeyUpdate({ set: { id: sql`${conversations.id}` } })
  const [conversation] = await db.$primary.select({ id: conversations.id }).from(conversations).where(conversationScope(actor, agent)).limit(1)
  return conversation ? sessionId(conversation.id) : null
}

async function standingChatComputerAllowed(actor: Actor, agent: PersonalAgentAccess) {
  if (agent.pausedAt !== null) return false
  const [row] = await db.$primary.select({
    legacyConnectorAccess: PersonalAgentTable.legacy_connector_access,
    neverConnectionIds: PersonalAgentTable.never_connection_ids,
  }).from(PersonalAgentTable).where(eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", agent.agentId))).limit(1)
  if (!row) return false
  return personalAgentComputerEnabledForAgent({
    organizationId: actor.organizationId,
    agentId: agent.agentId,
    memberId: actor.memberId,
    legacyConnectorAccess: row.legacyConnectorAccess,
    neverConnectionIds: row.neverConnectionIds ?? [],
  })
}

export async function stopStandingChatTurn(actor: Actor, agent: PersonalAgentAccess): Promise<boolean> {
  const session = await standingChatSession(actor, agent)
  if (!session) return false
  const client = runner(actor)
  if (!client) return false
  const [active] = await db.$primary.select({ turn: turns }).from(conversations)
    .innerJoin(turns, eq(turns.conversation_id, conversations.id))
    .where(and(conversationScope(actor, agent), eq(turns.status, "running"))).limit(1)
  await client.abort(session, active?.turn.id).catch(() => null)
  if (active) await settle(actor, active.turn, { status: "failed", reply: null, error: "stopped" })
  return true
}

export async function openStandingChatDesktopViewer(
  actor: Actor,
  agent: PersonalAgentAccess,
  input: PersonalAgentDesktopViewerRequest & { origin: string },
): Promise<{ ok: true; data: PersonalAgentDesktopViewerResponse } | { ok: false; status: 403 | 409; error: string }> {
  if (!await standingChatComputerAllowed(actor, agent)) {
    return { ok: false, status: 403, error: "computer_disabled" }
  }
  const client = runner(actor)
  if (!client) return { ok: false, status: 409, error: "desktop_unavailable" }
  const session = await ensureStandingChatConversation(actor, agent)
  if (!session) return { ok: false, status: 409, error: "desktop_unavailable" }
  const { personalAgents, runnerDurableEngine } = await getOrganizationFeatures(actor.organizationId, { userId: actor.userId })
  const prepared = await client.putSession(session, {
    profile: "agent_chat",
    ...(personalAgents && runnerDurableEngine ? { engine: "pi-durable" } : {}),
    owner: runnerOwner(actor),
    driveFolder: await runnerDrive(actor, agent.agentId),
    computer: true,
    desktop: true,
    desktopViews: [...DESKTOP_VIEWS],
    ...(personalAgents ? { files: true } : {}),
    strict: true,
  })
  if (!prepared.ok) return { ok: false, status: 409, error: prepared.error }
  if (viewerStopsTurn(input)) await stopStandingChatTurn(actor, agent)
  const result = await openStandingChatDesktopSession(client, session, runnerOwner(actor), input)
  return result.ok ? result : { ok: false, status: 409, error: result.error }
}

export async function runStandingChatDesktopAction(
  actor: Actor,
  agent: PersonalAgentAccess,
  action: PersonalAgentDesktopActionRequest["action"],
): Promise<{ ok: true } | { ok: false; status: 403 | 409; error: string }> {
  if (!await standingChatComputerAllowed(actor, agent)) {
    return { ok: false, status: 403, error: "computer_disabled" }
  }
  const client = runner(actor)
  if (!client) return { ok: false, status: 409, error: "desktop_unavailable" }
  const session = await ensureStandingChatConversation(actor, agent)
  if (!session) return { ok: false, status: 409, error: "desktop_unavailable" }
  if (action === "pause" || action === "rebuild") await stopStandingChatTurn(actor, agent)
  let result = await client.desktopAction(session, action)
  if (!result.ok && result.error === "desktop_outdated" && action === "resume") {
    result = await client.desktopAction(session, "rebuild")
  }
  if (!result.ok) return { ok: false, status: 409, error: result.error }
  return { ok: true }
}

export async function listStandingChat(actor: Actor, agent: PersonalAgentAccess) {
  await refreshActive(actor, agent)
  const rows = await db.$primary.select({ turn: turns }).from(conversations)
    .innerJoin(turns, eq(turns.conversation_id, conversations.id))
    .where(conversationScope(actor, agent)).orderBy(desc(turns.created_at), desc(turns.id)).limit(HISTORY_LIMIT)
  const latest = rows[0]?.turn
  if (!latest) return { turns: [] }
  const personalAgentsEnabled = await organizationFeatureEnabled(actor.organizationId, "personalAgents", { userId: actor.userId })
  const artifactsEnabled = personalAgentsEnabled
  const desktopEnabled = personalAgentsEnabled
  const client = runner(actor)
  const session = sessionId(latest.conversation_id)
  const [snapshot, savedFiles] = await Promise.all([
    client?.readSession(session, {
      turns: HISTORY_LIMIT, limit: 500, outputs: "none", expectedOwner: runnerOwner(actor),
    }).catch(() => null),
    artifactsEnabled ? client?.listFiles(session).catch(() => null) : Promise.resolve(null),
  ])
  const turnIds = new Set(rows.map(({ turn }) => turn.id))
  const snapshotMessages = snapshot?.ok ? snapshot.value.messages : []
  const parts = snapshot?.ok ? standingChatParts(turnIds, snapshotMessages) : null
  const outputs = artifactsEnabled
    ? standingChatOutputs(
      rows.map(({ turn }) => ({ id: turn.id, status: turn.status, createdAt: turn.created_at, finishedAt: turn.finished_at })),
      snapshotMessages,
      savedFiles?.ok ? savedFiles.value : [],
    )
    : null
  const desktop = desktopEnabled
    ? standingChatDesktopActivity(
      rows.map(({ turn }) => ({ id: turn.id, status: turn.status })),
      snapshotMessages,
    )
    : null
  return {
    turns: rows.reverse().map(({ turn }) => {
      const turnOutputs = outputs?.get(turn.id)
      const turnDesktop = desktop?.get(turn.id)
      return {
        ...view(turn),
        parts: parts?.get(turn.id),
        ...(turnOutputs && turnOutputs.length > 0 ? { outputs: turnOutputs } : {}),
        ...(turnDesktop ? { desktop: turnDesktop } : {}),
      }
    }),
  }
}

export async function sendStandingChat(actor: Actor, agent: PersonalAgentAccess, input: SendPersonalAgentChatMessage) {
  await refreshActive(actor, agent)
  const { conversationMentions: conversationMentionsEnabled, personalAgents, runnerDurableEngine } = await getOrganizationFeatures(actor.organizationId, { userId: actor.userId })
  const artifactsEnabled = personalAgents
  const desktopEnabled = personalAgents
  const durableEngineEnabled = personalAgents && runnerDurableEngine
  const references = conversationMentionsEnabled && input.references?.length ? input.references : []
  const attachments = input.attachments ?? []
  if (attachments.length) {
    const session = await standingChatSession(actor, agent)
    const listed = session ? await runner(actor)?.listFiles(session) : null
    if (!listed?.ok || attachments.some(image => !listed.value.some(file =>
      file.source === "user" && file.id === image.id && file.name === image.name && file.mediaType === image.mediaType && file.size === image.size))) {
      return { error: "personal_agent_chat_invalid_attachment" }
    }
  }
  const storedMessage = storeStandingChatInput(conversationReferencesPrompt(input.message, references), attachments)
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
  if (!client) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
  let dispatched = false
  try {
    const session = sessionId(turn.conversation_id)
    const [definition] = await db.$primary.select({
      name: PersonalAgentTable.name, brief: PersonalAgentRevisionTable.brief,
      ownerBudgetMicros: PersonalAgentRevisionTable.monthly_budget_micros, adminBudgetMicros: PersonalAgentTable.admin_monthly_budget_micros,
    })
      .from(PersonalAgentTable).innerJoin(PersonalAgentRevisionTable, eq(PersonalAgentRevisionTable.id, PersonalAgentTable.current_revision_id))
      .where(and(eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", agent.agentId)), isNull(PersonalAgentTable.paused_at), eq(PersonalAgentTable.state, "active"))).limit(1)
    if (!definition) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
    const [organizationRules, notes, spend] = await Promise.all([
      readOrganizationWrittenToolRules(actor.organizationId, { fresh: true }),
      readPersonalAgentNotes(agent),
      personalAgentSpend(actor.organizationId, [{
        agentId: agent.agentId, ownerBudgetMicros: definition.ownerBudgetMicros, adminBudgetMicros: definition.adminBudgetMicros,
      }]),
    ])
    if (spend.get(agent.agentId)?.overBudget) {
      return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: "personal_agent_chat_budget_exhausted" })) }
    }
    const mentionGuidance = conversationMentionsEnabled ? `\n\n${conversationReferenceInstructions({ personalAgent: true })}` : ""
    const artifactGuidance = artifactsEnabled
      ? "\n\nFiles and interactive artifacts: to hand the person a file (report, CSV, Markdown note, standalone HTML page), write it with write_file and call save_file, or write files to /workspace/out when Computer is on. To build or update a reusable interactive OpenWork artifact, use prepare_app, create_app, read_app, and update_app (or open an existing artifact found via search_capabilities). Files and artifacts appear as preview cards directly under your reply and open beside the chat."
      : ""
    const computerOn = await personalAgentComputerOn({ scopes: new Set([personalAgentChatTurnScope(turn.id)]), organizationId: actor.organizationId, memberId: actor.memberId })
    const desktopOn = desktopEnabled && computerOn
    const prepared = await client.putSession(session, {
      title: definition.name,
      instructions: `You are ${definition.name}. You are speaking privately with the current member. Follow the organization rules and then the agent brief below. Never claim a connector action completed unless the tool confirms it. Speak in plain words: name apps, tools and skills by their human titles (for example "List issues" in Linear or "Sales overview"), never raw identifiers like linear_list_issues, plugin:..., or skill:.... If a tool or skill needs approval, say in one short sentence what you asked to use; OpenWork continues automatically as soon as the person approves.\n\nYour agent id is ${agent.agentId}. Your routines and requests are OpenWork tools that take it as the path id: a routine is what you do on a schedule, so when the member asks you to do something regularly, add or change a routine with those tools rather than describing one. You can have several routines. Before you add one, list the routines you already have so you do not repeat one, and search for the connected apps it needs; ask for access to any that are off, so the routine can do its work. Skills are granted one by one under Skills: when a skill fits, search for it, and if it appears in offTools under Skills, ask for that exact skill with request_agent_connector_access. Your name and brief are yours to keep current: when the member tells you what you are for, or your brief says you have no job yet, change your own name and brief with agent_update_self so later chats and runs start from it. You do not need a routine to help: answer and do one-off work in this chat. Computer is a connector too: a Linux computer of your own for work that needs real programs, files or code. When it is on you have the bash and look tools; when it is off, ask for it like any other connector.${artifactGuidance}${mentionGuidance}\n\nOrganization rules:\n${organizationRules}\n\nAgent brief:\n${definition.brief}\n\n${personalAgentChatMemoryInstructions(notes)}`,
      profile: "agent_chat",
      ...(durableEngineEnabled ? { engine: "pi-durable" } : {}),
      ...(artifactsEnabled ? { files: true } : {}),
      computer: computerOn,
      ...(desktopOn ? { desktop: true, desktopViews: [...DESKTOP_VIEWS] } : {}),
      owner: runnerOwner(actor),
      driveFolder: await runnerDrive(actor, agent.agentId),
      strict: true,
    })
    const context = prepared.ok && await personalAgentChatDispatchContext(turn.id, actor.organizationId, actor.memberId, actor.userId)
    if (!prepared.ok || !context || context.paused) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
    const preference = await resolveExperiencePreference(actor, "agent-chat")
    const model = preference === null ? await organizationCloudModelSelection(actor) : preference.model
    if (!model) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
    const modelAccess = await cloudAgentGatewayAccess(actor, model)
    if (!modelAccess) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
    if (input.handBack && desktopOn) await handBackStandingChatDesktop(client, session)
    const scopes = [personalAgentChatTurnScope(turn.id)]
    const { token } = await mintHeadlessRunMcpToken({ ...actor, scopes })
    const resume = await resumeGrantForTurn({
      ...actor, sessionId: session, messageId: turn.id, scopes, model, authorizedModel: modelAccess.model ?? model,
      ttlMs: PERSONAL_AGENT_CHAT_MAX_RUNTIME_MS, authorizedAt: new Date(),
    })
    dispatched = true
    const chatTurn = { sessionId: session, messageId: turn.id, prompt: readStandingChatInput(turn.message).text, attachments: attachments.map(image => image.id), model, modelAccess, agentChatToken: token }
    let sent = await client.sendAgentChatTurn({ ...chatTurn, ...(resume ? { resumeGrant: resume.grant } : {}) })
    if (resume && runnerRefusedResumeGrant(sent)) {
      await revokeHeadlessResumeGrantsForTurn({ ...actor, sessionId: session, messageId: turn.id })
      sent = await client.sendAgentChatTurn(chatTurn)
    }
    if (!sent.ok && sent.status < 500) return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: unavailable })) }
    if (sent.ok && durableEngineEnabled && prepared.value.engine === "pi-durable") {
      markFeaturesUsed({ organizationId: actor.organizationId, memberId: actor.memberId, keys: ["runnerDurableEngine"] })
    }
  } catch (error) {
    if (!dispatched) {
      const reason = error instanceof PreferenceRefusal ? `personal_agent_chat_model_${error.reason}` : unavailable
      return { turn: view(await settle(actor, turn, { status: "failed", reply: null, error: reason })) }
    }
  }
  return { turn: view(turn) }
}
