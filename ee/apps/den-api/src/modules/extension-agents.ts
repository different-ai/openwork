import { setTimeout as delay } from "node:timers/promises"
import { and, eq, lt } from "@openwork-ee/den-db/drizzle"
import { PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import type { PersonalAgentChatTurn } from "@openwork/types/den/personal-agents"
import { personalAgentAccess, personalAgentAccessRows, type PersonalAgentAccess } from "../personal-agents/access.js"
import { listStandingChat, sendStandingChat } from "../personal-agents/standing-chat.js"
import { InstallationError } from "./extension-registry.js"

type Actor = { organizationId: string; memberId: string; userId: string }
type Agent = { id: string; name: string; paused: boolean; summary: string }

export async function listExtensionAgents(actor: Actor, signal: AbortSignal): Promise<Agent[]> {
  const agents: Agent[] = []
  const pageSize = 100
  let cursor: typeof PersonalAgentTable.$inferSelect.id | undefined
  while (true) {
    signal.throwIfAborted()
    const rows = await personalAgentAccessRows(actor, and(
      eq(PersonalAgentTable.state, "active"),
      cursor ? lt(PersonalAgentTable.id, cursor) : undefined,
    ), pageSize, true)
    for (const { agent } of rows) {
      agents.push({ id: agent.id, name: agent.name, paused: agent.paused_at !== null, summary: "" })
    }
    cursor = rows.at(-1)?.agent.id
    if (rows.length < pageSize || !cursor) return agents
  }
}

async function waitForTurn(actor: Actor, access: PersonalAgentAccess, turn: PersonalAgentChatTurn, signal: AbortSignal) {
  if (turn.status !== "running" || signal.aborted) return turn
  const controller = new AbortController()
  const lifetime = AbortSignal.any([signal, controller.signal])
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
    return await Promise.race([delay(20_000, turn, { signal: lifetime }), poll()])
  } catch (error) {
    if (lifetime.aborted) return turn
    throw error
  } finally {
    controller.abort()
  }
}

export async function askExtensionAgent(input: {
  actor: Actor
  agentId: string
  message: string
  clientMessageId: string
  signal: AbortSignal
}) {
  const { actor, agentId, signal } = input
  signal.throwIfAborted()
  if (!isDenTypeId("personalAgent", agentId)) throw new InstallationError(409, "agent_unavailable")
  const [row] = await personalAgentAccessRows(actor, eq(PersonalAgentTable.id, agentId), 1, true)
  if (!row || row.agent.id !== agentId || row.agent.state !== "active") throw new InstallationError(409, "agent_unavailable")
  const access = await personalAgentAccess(actor, agentId, true)
  if (!access || access.state !== "active") throw new InstallationError(409, "agent_unavailable")
  if (access.pausedAt !== null) throw new InstallationError(409, "agent_paused")

  signal.throwIfAborted()
  const sent = await sendStandingChat(actor, access, {
    clientMessageId: input.clientMessageId,
    message: input.message,
  }).catch((error: unknown) => ({ error, turn: undefined }))
  if (!sent.turn) {
    const code = sent.error instanceof Error ? sent.error.message : sent.error
    if (code === "personal_agent_paused") throw new InstallationError(409, "agent_paused")
    if (code === "personal_agent_chat_busy") throw new InstallationError(409, "agent_busy")
    throw new InstallationError(503, "agent_unavailable")
  }

  const turn = await waitForTurn(actor, access, sent.turn, signal)
  return { op: "ask" as const, agentId, agentName: row.agent.name, turnId: turn.id, status: turn.status, reply: turn.reply, error: turn.error }
}
