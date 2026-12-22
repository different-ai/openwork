import { appLogger } from "../observability/logger.js"
import { answerActivity, progressActivity } from "./cards.js"
import type { TeamsConfig } from "./config.js"
import { registerTeamsControl } from "./controls.js"
import type { resolveTeamsActor, TeamsActor } from "./identity.js"
import { teamsThreadKey, type TeamsTurn } from "./protocol.js"
import type { runTeamsTurn } from "./runner.js"
import type { TeamsStore } from "./store.js"
import type { createTeamsTransport } from "./transport.js"

export type TeamsWorkerDeps = {
  config: TeamsConfig
  store: TeamsStore
  transport: ReturnType<typeof createTeamsTransport>
  resolve: typeof resolveTeamsActor
  run: typeof runTeamsTurn
}

const CONCURRENCY = 2
const MAX_ATTEMPTS = 3
const CLAIM_INTERVAL_MS = 1_000
const STOP_INTERVAL_MS = 1_000
const RENEW_INTERVAL_MS = 15_000
const RUN_TIMEOUT_MS = 60 * 60_000
const CHECKPOINT_TTL_SECONDS = 60 * 60
const STOPPED = Symbol("teams_turn_stopped")
const LEASE_LOST = Symbol("teams_lease_lost")
const ACCESS_LOST = Symbol("teams_access_lost")
const TIMED_OUT = Symbol("teams_turn_timed_out")

function actorKey(actor: TeamsActor): string {
  return JSON.stringify([actor.organizationId, actor.memberId, actor.userId])
}

function savedAnswer(raw: string | null, principal: string): string | undefined {
  if (raw === null) return undefined
  const value: unknown = JSON.parse(raw)
  if (!Array.isArray(value) || typeof value[0] !== "string" || typeof value[1] !== "string") {
    throw new Error("Invalid Teams answer checkpoint.")
  }
  if (value[0] !== principal) throw ACCESS_LOST
  return value[1]
}

async function processTurn(
  turn: TeamsTurn,
  deps: TeamsWorkerDeps,
  ownership?: { signal: AbortSignal; check: () => Promise<void>; lastAttempt: boolean },
): Promise<void> {
  if (turn.action) return
  const { config, store, transport, resolve, run } = deps
  const turnKey = `${teamsThreadKey(turn)}:${turn.id}`
  const statusKey = `status:${turnKey}`
  const answerKey = `answer:${turnKey}`
  const stopKey = `stop:${turnKey}`
  const actor = await resolve(config, turn)
  if (!actor) return
  const principal = actorKey(actor)
  const controller = new AbortController()
  const signal = ownership ? AbortSignal.any([controller.signal, ownership.signal]) : controller.signal
  let statusId = await store.get(statusKey)
  let stopCheck: Promise<void> | undefined
  let acceptingProgress = true
  let deliveringAnswer = false
  let progress = Promise.resolve()

  function checkStop(): Promise<void> {
    stopCheck ??= (async () => {
      if (await store.get(stopKey) === "1") controller.abort(STOPPED)
    })().finally(() => { stopCheck = undefined })
    return stopCheck
  }

  async function guard(final = false): Promise<TeamsActor> {
    if (!final) {
      await checkStop()
      signal.throwIfAborted()
    }
    await ownership?.check()
    const current = await resolve(config, turn)
    if (!current || actorKey(current) !== principal) {
      controller.abort(ACCESS_LOST)
      throw ACCESS_LOST
    }
    ownership?.signal.throwIfAborted()
    if (!final) signal.throwIfAborted()
    return current
  }

  async function deliver(activity: Record<string, unknown>, final = false, existingOnly = false) {
    if (existingOnly && !statusId) return
    await guard(final)
    if (statusId) {
      await transport.update(turn, statusId, activity)
    } else {
      statusId = await transport.reply(turn, activity)
      await ownership?.check()
      await store.put(statusKey, statusId, CHECKPOINT_TTL_SECONDS)
    }
  }

  const stopTimer = setInterval(() => {
    if (!signal.aborted) void checkStop().catch(() => appLogger.warn("teams_worker_stop_check_failed"))
  }, STOP_INTERVAL_MS).unref()
  const runTimer = setTimeout(() => controller.abort(TIMED_OUT), RUN_TIMEOUT_MS).unref()
  try {
    await guard()
    let answer = savedAnswer(await store.get(answerKey), principal)
    if (answer === undefined) {
      await registerTeamsControl(turn, actor, store)
      if (!statusId) await deliver(progressActivity("Working on it…", turn.id))
      const current = await guard()
      try {
        answer = await run({
          turn,
          actor: current,
          store,
          signal,
          progress: (text: string) => {
            if (!acceptingProgress || signal.aborted) return Promise.resolve()
            const delivery = progress.then(async () => {
              if (acceptingProgress && !signal.aborted) await deliver(progressActivity(text, turn.id))
            })
            progress = delivery.catch(() => appLogger.warn("teams_worker_progress_failed"))
            return progress
          },
        })
      } finally {
        acceptingProgress = false
        await progress
      }
      await guard()
      answer = answer.slice(0, 4_001)
      await store.put(answerKey, JSON.stringify([principal, answer]), CHECKPOINT_TTL_SECONDS)
    }
    deliveringAnswer = true
    await deliver(answerActivity(answer))
  } catch (error) {
    if (ownership?.signal.aborted) throw ownership.signal.reason
    if (error === ACCESS_LOST || signal.reason === ACCESS_LOST) return
    if (signal.reason === STOPPED) {
      const desktop = turn.personal && /^\/desktop(?:\s|$)/.test(turn.text)
      await deliver(answerActivity(desktop ? "Stopped waiting. The task may still be running on your desktop." : "Stopped."), true, true)
    } else if (ownership?.lastAttempt && !deliveringAnswer) {
      await deliver(answerActivity("OpenWork couldn’t finish this request. Try asking again."), true, true)
      appLogger.warn("teams_worker_attempts_exhausted")
    } else {
      throw error
    }
  } finally {
    clearInterval(stopTimer)
    clearTimeout(runTimer)
  }
}

export async function processTeamsTurn(turn: TeamsTurn, deps: TeamsWorkerDeps): Promise<void> {
  return processTurn(turn, deps)
}

async function processClaim(claim: NonNullable<Awaited<ReturnType<TeamsStore["claim"]>>>, deps: TeamsWorkerDeps) {
  const { turn, lease, attempt } = claim
  const controller = new AbortController()
  let renewal: Promise<void> | undefined
  function check(): Promise<void> {
    controller.signal.throwIfAborted()
    renewal ??= (async () => {
      try {
        if (!(await deps.store.renew(lease))) throw LEASE_LOST
      } catch {
        controller.abort(LEASE_LOST)
        throw LEASE_LOST
      }
    })().finally(() => { renewal = undefined })
    return renewal
  }
  const heartbeat = setInterval(() => {
    if (!controller.signal.aborted) void check().catch(() => appLogger.warn("teams_worker_lease_lost"))
  }, RENEW_INTERVAL_MS).unref()
  let retry = false
  try {
    await check()
    if (attempt <= MAX_ATTEMPTS) {
      await processTurn(turn, deps, { signal: controller.signal, check, lastAttempt: attempt === MAX_ATTEMPTS })
    }
  } catch {
    retry = attempt < MAX_ATTEMPTS
    appLogger.warn("teams_worker_turn_failed", { attempt, retry })
  } finally {
    clearInterval(heartbeat)
  }
  if (controller.signal.aborted) return
  await check()
  await deps.store.finish(lease, retry)
}

export function startTeamsWorker(deps: TeamsWorkerDeps): () => void {
  let stopped = false
  let polling = false
  let active = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(delay: number) {
    if (stopped || polling || timer || active >= CONCURRENCY) return
    timer = setTimeout(() => {
      timer = undefined
      void poll()
    }, delay).unref()
  }

  async function poll() {
    polling = true
    try {
      while (!stopped && active < CONCURRENCY) {
        const claim = await deps.store.claim()
        if (!claim) break
        if (stopped) {
          await deps.store.finish(claim.lease, true)
          break
        }
        active++
        void processClaim(claim, deps)
          .catch(() => appLogger.warn("teams_worker_settlement_failed"))
          .finally(() => {
            active--
            schedule(CLAIM_INTERVAL_MS)
          })
      }
    } catch {
      appLogger.warn("teams_worker_claim_failed")
    } finally {
      polling = false
      schedule(CLAIM_INTERVAL_MS)
    }
  }

  schedule(0)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
