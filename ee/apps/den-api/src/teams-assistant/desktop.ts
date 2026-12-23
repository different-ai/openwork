import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { executeRemoteSessionCapability } from "../mcp/remote-session-capabilities.js"
import type { TeamsActor } from "./identity.js"
import { teamsThreadKey, type TeamsTurn } from "./protocol.js"
import type { TeamsStore } from "./store.js"

type DesktopInput = {
  turn: TeamsTurn
  actor: TeamsActor
  store: TeamsStore
  progress: (text: string) => Promise<void>
  signal: AbortSignal
}

type DesktopDeps = {
  execute: typeof executeRemoteSessionCapability
  waitMs: number
  pollMs: number
}

const RECEIPT_TTL_SECONDS = 86_400
const RESULT_LIMIT = 4_000
const RESULT_SUFFIX = "…\n\nSee the full reply in OpenWork on your desktop."
const UNAVAILABLE = "I couldn't check this desktop task. Open OpenWork on your desktop to check it."
const ACCESS_ERRORS = new Set(["remote_access_off", "session_access_denied", "computer_disconnected"])
const START_ERRORS = new Set([
  ...ACCESS_ERRORS, "desktop_offline", "openwork_unreachable", "openwork_web_access_required",
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function object(value: unknown) {
  return isRecord(value) ? value : undefined
}

function messageFor(payload: Record<string, unknown> | undefined, codes: ReadonlySet<string>, fallback: string): string {
  return typeof payload?.error === "string" && codes.has(payload.error) && typeof payload.message === "string"
    ? payload.message
    : fallback
}

function receiptKey(turn: TeamsTurn, actor: TeamsActor): string {
  const scope = JSON.stringify([actor.organizationId, actor.userId, actor.memberId, teamsThreadKey(turn), turn.id])
  return `desktop:${createHash("sha256").update(scope).digest("hex")}`
}

export function createTeamsDesktopRunner(deps: DesktopDeps) {
  return async function runDesktop({ turn, actor, store, progress, signal }: DesktopInput): Promise<string> {
    if (!turn.personal) return "To start a desktop task, send /desktop followed by your request in a private chat with OpenWork."
    const command = /^\/desktop(?:\s+([\s\S]*))?$/.exec(turn.text.trim())
    const prompt = command?.[1]?.trim()
    if (turn.action || !prompt) return "Use /desktop followed by the task you want to run."
    if (prompt.length > 100_000) return "That desktop request is too long. Shorten it and try again."

    const scope = { organizationId: normalizeDenTypeId("organization", actor.organizationId), userId: actor.userId, signal }
    const key = receiptKey(turn, actor)
    signal.throwIfAborted()
    let commandId = await store.get(key)
    signal.throwIfAborted()
    if (!commandId) {
      const result = await deps.execute({
        ...scope,
        action: "create",
        hasWriteScope: true,
        body: { target: "desktop", title: "Teams desktop task", prompt, idempotencyKey: key },
      })
      const payload = result.structuredContent
      if (result.isError || payload?.target !== "desktop" || payload.state !== "queued" || typeof payload.commandId !== "string" || !payload.commandId) {
        signal.throwIfAborted()
        return messageFor(payload, START_ERRORS, "I couldn't confirm that your desktop task was queued. Check OpenWork on your desktop before trying again.")
      }
      commandId = payload.commandId
      await store.put(key, commandId, RECEIPT_TTL_SECONDS)
    }
    signal.throwIfAborted()

    const deadline = performance.now() + deps.waitMs
    let announced = false
    for (;;) {
      signal.throwIfAborted()
      const result = await deps.execute({ ...scope, action: "read", hasWriteScope: false, body: { commandId } })
      signal.throwIfAborted()
      const payload = result.structuredContent
      if (result.isError || payload?.target !== "desktop" || payload.commandId !== commandId) {
        return messageFor(payload, ACCESS_ERRORS, UNAVAILABLE)
      }
      if (payload.state === "expired" || (payload.state === "pending" && typeof payload.expiresAt === "number" && payload.expiresAt <= Date.now())) {
        return "No desktop started this task before it expired. Open OpenWork on your desktop and try again."
      }
      if (payload.state === "failed") {
        return "Your desktop couldn't start the task. Open OpenWork on your desktop to check what happened."
      }
      const session = payload.state === "delivered" ? object(payload.session) : undefined
      if (session?.status === "idle") {
        const text = typeof session.finalText === "string" ? session.finalText.trim() : ""
        if (!text) return "Your desktop finished the task without a text reply. Open OpenWork on your desktop to see the session."
        if (text.length > RESULT_LIMIT) return text.slice(0, RESULT_LIMIT - RESULT_SUFFIX.length).replace(/[\uD800-\uDBFF]$/, "") + RESULT_SUFFIX
        return text
      }
      if (session?.status === "waiting") {
        return session.waitingFor === "permission"
          ? "Your desktop task needs approval. Review it in OpenWork on your desktop."
          : "Your desktop task is waiting for your input. Open it in OpenWork on your desktop to continue."
      }
      if (session?.status === "error") {
        return "Your desktop task stopped with an error. Open OpenWork on your desktop to check what happened."
      }
      if (payload.state !== "pending" && payload.state !== "claimed" && payload.state !== "delivered") return UNAVAILABLE
      if (performance.now() >= deadline) {
        return payload.state === "delivered"
          ? "Your desktop picked up the task, but it hasn't finished yet. Follow it in OpenWork on your desktop."
          : "Your desktop task is queued. Check OpenWork on your desktop for its progress and result."
      }
      if (!announced) {
        await progress("I sent the task to your desktop. I'll check for a reply for a short time. To stop the task itself, open OpenWork on your desktop.")
        announced = true
      }
      signal.throwIfAborted()
      await delay(Math.min(deps.pollMs, Math.max(0, deadline - performance.now())), undefined, { signal })
    }
  }
}

export const runTeamsDesktop = createTeamsDesktopRunner({
  execute: async (input) => (await import("../mcp/remote-session-capabilities.js")).executeRemoteSessionCapability(input),
  waitMs: 25_000,
  pollMs: 2_000,
})
