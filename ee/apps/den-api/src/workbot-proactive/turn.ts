import { createHash } from "node:crypto"
import {
  ACTIVE_TURN_STATUSES,
  createHeadlessRunnerClient,
  defaultHeadlessRunnerDeps,
  type HeadlessRunnerActor,
  type HeadlessRunnerClient,
  type RunnerMessage,
} from "../headless-runner/client.js"

export type AgentTurnUsage = { inputTokens: number; cachedInputTokens: number; outputTokens: number } | null

export type AgentRawTurnResult = { kind: "answered"; text: string; usage: AgentTurnUsage } | { kind: "unavailable"; code: string }

export type AgentTurnDeps = {
  client: HeadlessRunnerClient | null
  sleep: (ms: number) => Promise<void>
  now: () => number
  pollMs: number
  deadlineMs: number
}

const TOKEN_TTL_MS = 15 * 60_000
const MAX_READ_FAILURES = 5

export function defaultAgentTurnDeps(): AgentTurnDeps {
  const runner = defaultHeadlessRunnerDeps()
  return {
    client: runner ? createHeadlessRunnerClient(runner) : null,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    pollMs: 2_000,
    deadlineMs: 5 * 60_000,
  }
}

export function agentSessionId(organizationId: string, memberId: string) {
  return `hs_agent_${createHash("sha256").update(`agent:${organizationId}:${memberId}`).digest("hex").slice(0, 40)}`
}

export function agentMessageId(memberId: string, wakeAt: number) {
  return `wa_${createHash("sha256").update(`agent:${memberId}:${wakeAt}`).digest("hex").slice(0, 32)}`
}

function progressSaveFailed(messages: RunnerMessage[]) {
  const paths = new Map<string, string>()
  const failed = new Set<string>()
  for (const message of messages) {
    if (message.role === "assistant") {
      paths.clear()
      for (const call of message.toolCalls) {
        if (call.name !== "write_file" && call.name !== "edit_file") continue
        if (typeof call.input.path !== "string") continue
        const path = call.input.path.split(/[\\/]/).filter(part => part && part !== ".").join("/")
        if (path.startsWith("memory/")) paths.set(call.id, path)
      }
    } else if (message.role === "tool") {
      const path = paths.get(message.callId)
      if (!path) continue
      if (message.isError) failed.add(path)
      else failed.delete(path)
    }
  }
  return failed.size > 0
}

export async function runAgentSessionTurn(
  input: { actor: HeadlessRunnerActor; sessionId: string; instructions: string; model: string; prompt: string; messageId: string; scopes?: readonly string[] },
  deps: AgentTurnDeps,
): Promise<AgentRawTurnResult> {
  const client = deps.client
  if (!client) return { kind: "unavailable", code: "runner_not_configured" }
  const session = await client
    .putSession(input.sessionId, { title: "Your agent", instructions: input.instructions, repeats: { maxWaitingMs: 60_000, maxIdenticalFailures: 2 } })
    .catch(() => null)
  if (!session?.ok) return { kind: "unavailable", code: session?.error ?? "runner_unreachable" }
  const send = () => client
    .sendTurn(input.actor, {
      sessionId: input.sessionId,
      messageId: input.messageId,
      prompt: input.prompt,
      model: input.model,
      mcpReadOnly: true,
      ...(input.scopes?.length ? { mcpScopes: input.scopes } : {}),
      ttlMs: TOKEN_TTL_MS,
      execution: "steps",
    })
    .catch(() => null)
  const sent = await send()
  if (!sent?.ok) return { kind: "unavailable", code: sent?.error ?? "runner_unreachable" }
  const deadline = deps.now() + deps.deadlineMs
  let failures = 0
  while (deps.now() < deadline) {
    await deps.sleep(deps.pollMs)
    const read = await client.readSession(input.sessionId, { messageId: input.messageId, limit: 200, outputs: "none" }).catch(() => null)
    if (!read?.ok) {
      failures += 1
      if (failures >= MAX_READ_FAILURES) return { kind: "unavailable", code: "runner_read_failed" }
      continue
    }
    failures = 0
    const turn = read.value.turns.find((entry) => entry.messageId === input.messageId)
    if (!turn || ACTIVE_TURN_STATUSES.has(turn.status)) continue
    if (turn.status === "interrupted") {
      const resumed = await send()
      if (!resumed?.ok) return { kind: "unavailable", code: resumed?.error ?? "runner_unreachable" }
      continue
    }
    if (turn.status !== "completed") return { kind: "unavailable", code: turn.error ?? `turn_${turn.status}` }
    if (progressSaveFailed(read.value.messages)) return { kind: "unavailable", code: "agent_progress_save_failed" }
    const answer = read.value.messages.filter((message) => message.role === "assistant" && message.toolCalls.length === 0).at(-1)
    return { kind: "answered", text: answer?.role === "assistant" ? answer.text : read.value.finalAssistantText, usage: turn.usage ?? null }
  }
  await client.abort(input.sessionId, input.messageId).catch(() => null)
  return { kind: "unavailable", code: "timed_out" }
}
