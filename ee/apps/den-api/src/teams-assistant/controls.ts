import { createHash } from "node:crypto"
import type { TeamsActor } from "./identity.js"
import { teamsThreadKey, type TeamsTurn } from "./protocol.js"
import type { TeamsStore } from "./store.js"

const controlTtlSeconds = 3600

function activeKey(turn: TeamsTurn, actor: TeamsActor, turnId: string): string {
  const scope = JSON.stringify([
    turn.tenantId, turn.aadId, turn.conversationId, turn.personal,
    actor.organizationId, actor.memberId, actor.userId, turnId,
  ])
  return `active:${createHash("sha256").update(scope).digest("hex")}`
}

export async function registerTeamsControl(turn: TeamsTurn, actor: TeamsActor, store: TeamsStore): Promise<void> {
  if (turn.action) return
  await store.put(activeKey(turn, actor, turn.id), teamsThreadKey(turn), controlTtlSeconds)
}

export async function handleTeamsControl(turn: TeamsTurn, actor: TeamsActor, store: TeamsStore): Promise<void> {
  const action = turn.action
  if (action?.kind !== "stop") return
  const originalThreadKey = await store.get(activeKey(turn, actor, action.turnId))
  if (!originalThreadKey || !/^[0-9a-f]{64}$/.test(originalThreadKey)) return
  await store.put(`stop:${originalThreadKey}:${action.turnId}`, "1", controlTtlSeconds)
}
