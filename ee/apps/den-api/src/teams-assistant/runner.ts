import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { defaultHeadlessRunnerDeps } from "../headless-runner/client.js"
import { createSlackRunner, type SlackRunner } from "../slack-assistant/headless.js"
import { watchTeamsBackground } from "./background.js"
import type { TeamsActor } from "./identity.js"
import { teamsThreadKey, type TeamsTurn } from "./protocol.js"
import type { TeamsStore } from "./store.js"

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
const POLL_MS = 1_000
const STOPPED = Symbol("teams_turn_stopped")

export async function runTeamsTurn(input: {
  turn: TeamsTurn
  actor: TeamsActor
  store: TeamsStore
  progress: (text: string) => Promise<void>
  signal: AbortSignal
}): Promise<string> {
  const { turn, actor, store, progress, signal } = input
  const thread = teamsThreadKey(turn)
  const scope = [thread, actor.organizationId, actor.memberId, actor.userId]
  const sessionKey = `session:${createHash("sha256").update(JSON.stringify(scope)).digest("hex")}`
  const messageId = `teams_${createHash("sha256").update(JSON.stringify([...scope, turn.id])).digest("hex")}`
  const stopKey = `stop:${thread}:${turn.id}`
  const checkStop = async () => {
    signal.throwIfAborted()
    if ((await store.get(stopKey)) === "1") throw STOPPED
    signal.throwIfAborted()
  }

  const member = { userId: actor.userId, organizationId: actor.organizationId }
  const runner = createSlackRunner(member, defaultHeadlessRunnerDeps(process.env, { memberId: actor.memberId }))
  const title = turn.personal ? "Microsoft Teams chat" : "Microsoft Teams thread"
  const settings = {
    instructions: turn.personal
      ? "You are OpenWork replying in a private Microsoft Teams chat. Keep replies concise and use Markdown."
      : "You are OpenWork replying in a shared Microsoft Teams conversation. Keep replies concise and use Markdown. Do not fetch or disclose private member data here; ask the requester to continue in a private chat instead.",
    reactions: false,
    tasks: true,
  }
  const createSession = async () => {
    const created = await runner.create({ title, settings })
    if (!created.ok) throw new Error(created.error)
    await store.put(sessionKey, created.sessionId, SESSION_TTL_SECONDS)
    return created.sessionId
  }
  const send = (sessionId: string) => runner.send({
    sessionId,
    messageId,
    prompt: turn.text,
    settings,
    modelAccessRequired: true,
    resolveModel: async () => {
      const { organizationCloudModelSelection } = await import("../workbot/model.js")
      return (await organizationCloudModelSelection(actor)) ?? undefined
    },
  })

  const children = new Set<string>()
  let submittedSessionId: string | undefined
  try {
    await checkStop()
    const savedSessionId = await store.get(sessionKey)
    let sessionId = savedSessionId ?? await createSession()
    await checkStop()
    submittedSessionId = sessionId
    let sent = await send(sessionId)
    await checkStop()
    if (!sent.ok && sent.error === "unknown_session" && savedSessionId) {
      sessionId = await createSession()
      await checkStop()
      submittedSessionId = sessionId
      sent = await send(sessionId)
      await checkStop()
    }
    if (!sent.ok) throw new Error(sent.error)
    if (sessionId === savedSessionId) await store.put(sessionKey, sessionId, SESSION_TTL_SECONDS)

    let failures = 0
    let lastProgress = Date.now()
    for (;;) {
      await checkStop()
      const read = await runner.read({ sessionId, messageId })
      if (read.ok) for (const task of read.snapshot.tasks) children.add(task.id)
      await checkStop()
      if (!read.ok) {
        if (!read.retryable || ++failures >= 5) throw new Error(read.error)
      } else {
        failures = 0
        const { snapshot } = read
        if (snapshot.status === "busy" && Date.now() - lastProgress >= 15_000) {
          const count = snapshot.steps.filter((step) => step.status === "completed").length
          await progress(count ? `Still working. Completed ${count} ${count === 1 ? "step" : "steps"}.` : "Still working on your request.")
          lastProgress = Date.now()
        }
        if (snapshot.status === "idle") {
          if (snapshot.terminalError) throw new Error(snapshot.terminalError.code)
          const answer = snapshot.finalAssistantText.trim() || "Done."
          if (!snapshot.tasks.length) return answer
          const backgroundRunner: SlackRunner = {
            ...runner,
            background: async (ids) => {
              const outcome = await runner.background(ids)
              if (outcome.ok) for (const task of [...outcome.tasks, ...outcome.reports]) children.add(task.id)
              return outcome
            },
          }
          const watch = new AbortController()
          const watchSignal = AbortSignal.any([signal, watch.signal])
          const monitor = (async () => {
            try {
              while (!watchSignal.aborted) {
                await checkStop()
                await delay(POLL_MS, undefined, { signal: watchSignal })
              }
            } catch (error) {
              if (!watchSignal.aborted) watch.abort(error)
            }
          })()
          try {
            const background = await watchTeamsBackground({ runner: backgroundRunner, sessionId, messageId, progress, signal: watchSignal })
            await checkStop()
            return [answer, background.trim()].filter(Boolean).join("\n\n")
          } finally {
            watch.abort()
            await monitor
          }
        }
      }
      await delay(read.ok ? POLL_MS : read.retryAfterMs ?? POLL_MS, undefined, { signal })
    }
  } catch (error) {
    const sessionId = submittedSessionId
    if (sessionId && (error === STOPPED || signal.aborted)) {
      await Promise.allSettled([messageId, ...children].map((id) => runner.stop({ sessionId, messageId: id })))
    }
    signal.throwIfAborted()
    if (error === STOPPED) return "Stopped."
    throw error
  }
}
