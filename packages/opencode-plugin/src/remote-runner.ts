import { createHash, randomUUID } from "node:crypto"
import { realpath } from "node:fs/promises"
import { hostname } from "node:os"
import {
  createRemoteSessionTransport, createSessionRunner, emptyJournal, parseJournal, serializeJournal,
  RemoteSessionHttpError,
  type Journal, type SessionRunner,
} from "../../remote-sessions/src/index.ts"
import { INTEGRATION_ID, readCredentialMetadata } from "./auth.ts"
import { DenAuthError, DenRequestError, denRequest, denRequestWithHeaders, isAllowedApiBaseUrl, isRecord, readMe, type DenSession, type Fetch } from "./den.ts"
import { createNativeOpenCodeAdapter, nativeWorkspace } from "./native-opencode.ts"
export { hasNativeSessionHost } from "./native-opencode.ts"
import type { NativePluginContext } from "./opencode.ts"
import { acquireRunnerOwnership, type RunnerOwnership } from "./runner-ownership.ts"

const CAPABILITIES = ["remote_session_v1", "remote_session_control_v1", "remote_session_only_v1", "remote_session_recovery_v1"]
const ANSWER_CAPABILITIES = [...CAPABILITIES, "remote_session_answer_v1"]
const RENEW_MS = 30 * 60_000
const INVENTORY_MS = 60_000
const POLL_MS = 3000
const ATTENTION_PEEK_MS = 500
const WORK_WAIT_MS = 20_000
const WORK_TIMEOUT_MS = WORK_WAIT_MS + 10_000

type Schedule = (callback: () => void, delayMs: number) => () => void
const scheduleTimer: Schedule = (callback, delay) => {
  const timer = setTimeout(callback, delay)
  timer.unref?.()
  return () => clearTimeout(timer)
}

function hash(value: string): string { return createHash("sha256").update(value).digest("hex").slice(0, 32) }
function hostRead<T>(read: () => Promise<T>, signal: AbortSignal, timeoutMs = 10_000): Promise<T> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  bounded.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(bounded.reason)
    bounded.addEventListener("abort", abort, { once: true })
    Promise.resolve().then(() => { bounded.throwIfAborted(); return read() })
      .then(resolve, reject).finally(() => bounded.removeEventListener("abort", abort))
  })
}

function platform(): "darwin" | "linux" | "win32" {
  if (process.platform !== "darwin" && process.platform !== "linux" && process.platform !== "win32") {
    throw new Error("Remote OpenCode sessions require macOS, Linux, or Windows.")
  }
  return process.platform
}

interface Account {
  identity: string
  session: DenSession
  credentialExpiresAt: number
}
function attentionTargets(journal: Journal) {
  return journal.commands.flatMap(({ phase, receipt, reportRetirement, reportedProgress: progress }) => {
    if (phase !== "delivered" || reportRetirement !== null || !receipt || (progress && progress.status !== "running" && progress.status !== "waiting")) return []
    const waiting = progress?.waitingFor === "permission"
    return [{ sessionID: receipt.sessionId, waiting, requestId: waiting ? progress.pending?.requestId : undefined }]
  })
}
interface Active {
  attention: ReturnType<typeof attentionTargets>
  account: Account
  runnerId: string
  workspaceId: string
  runner: SessionRunner
  token: string | null
  tokenExpiresAt: number
  registeredAt: number
  inventoryAt: number
}

export interface RemoteRunnerStatus {
  state: "waiting" | "connected" | "retrying" | "closed"
  phase: "credentials" | "registration" | "inventory" | "recovery" | "work"
  failures: number
  observedAt: number
  error: string | null
}

export interface RemoteRunnerController {
  inspectStatus(): RemoteRunnerStatus
  start(): void
  credentialsChanged(): void
  close(): Promise<void>
  poll(): Promise<void>
}

export function createRemoteRunnerController(input: {
  ctx: NativePluginContext
  apiBaseUrl: string
  label?: string
  fetch?: Fetch
  now?: () => number
  random?: () => number
  schedule?: Schedule
  scheduleWatch?: Schedule
  acquireOwnership?: (directory: string) => Promise<RunnerOwnership | null>
}): RemoteRunnerController {
  const { ctx } = input
  const now = input.now ?? Date.now
  const random = input.random ?? Math.random
  const fetcher = input.fetch ?? ((url, init) => fetch(url, init))
  const schedule = input.schedule ?? scheduleTimer
  const scheduleWatch = input.scheduleWatch ?? scheduleTimer
  let stopIdleWatch: (() => Promise<void>) | undefined
  let peeking = false
  let attempted = new Set<string>()
  let disposed = false
  let started = false
  let active: Active | null = null
  let verifiedMember: { key: string; userId: string } | null = null
  let ownership: RunnerOwnership | null = null
  let directory: string | null = null
  let cancelTimer: (() => void) | null = null
  let operation: AbortController | null = null
  let flight: Promise<void> | null = null
  let queued = false
  let failures = 0
  let phase: RemoteRunnerStatus["phase"] = "credentials"
  let status: RemoteRunnerStatus = { state: "waiting", phase, failures: 0, observedAt: now(), error: null }
  const statusKey = `remoteSessions/status/${hash(ctx.location.directory)}`
  const recordStatus = async (state: RemoteRunnerStatus["state"], error: string | null = null) => {
    status = { state, phase, failures, observedAt: now(), error }
    await hostRead(() => ctx.storage.set(statusKey, { ...status }), AbortSignal.timeout(1000)).catch(() => {})
  }

  async function account(signal: AbortSignal): Promise<Account | null> {
    const connection = await hostRead(() => ctx.integration.connection.active(INTEGRATION_ID), signal)
    signal.throwIfAborted()
    if (!connection || connection.type !== "credential" || connection.status?.status === "needs_auth") return null
    const credential = await hostRead(() => ctx.integration.connection.resolve(connection), signal)
    signal.throwIfAborted()
    if (!credential || credential.type !== "oauth" || !Number.isFinite(credential.expires) || credential.expires <= now()) return null
    const metadata = readCredentialMetadata(credential, input.apiBaseUrl)
    if (!metadata.orgId || !isAllowedApiBaseUrl(metadata.apiBaseUrl)) return null
    const session = { apiBaseUrl: metadata.apiBaseUrl, orgId: metadata.orgId, token: credential.access }
    const key = hash(JSON.stringify([session.apiBaseUrl, session.orgId, session.token]))
    if (verifiedMember?.key !== key) {
      verifiedMember = null
      const me = await hostRead(() => readMe((url, init) => fetcher(url, {
        ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }), session), signal)
      signal.throwIfAborted()
      if (!me.userId) throw new Error("OpenWork returned an invalid authenticated member.")
      verifiedMember = { key, userId: me.userId }
    }
    return {
      identity: hash(JSON.stringify([session.apiBaseUrl, session.orgId, verifiedMember.userId, connection.id])),
      session,
      credentialExpiresAt: credential.expires,
    }
  }

  async function initialize(value: Account, signal: AbortSignal): Promise<Active | null> {
    directory ??= await realpath(ctx.location.directory)
    signal.throwIfAborted()
    ownership ??= await (input.acquireOwnership ?? acquireRunnerOwnership)(directory)
    if (!ownership) return null
    signal.throwIfAborted()
    const directoryKey = hash(directory)
    let installation = await ctx.storage.get("remoteSessions/installation")
    if (typeof installation !== "string" || !installation) {
      installation = randomUUID()
      await ctx.storage.set("remoteSessions/installation", installation)
    }
    const identityKey = `remoteSessions/runner/${hash(JSON.stringify([directoryKey, value.identity]))}`
    let runnerId = await ctx.storage.get(identityKey)
    if (typeof runnerId !== "string" || !/^oc_runner_[a-f0-9]{32}$/.test(runnerId)) {
      runnerId = `oc_runner_${hash(JSON.stringify([installation, directory, value.identity]))}`
      await ctx.storage.set(identityKey, runnerId)
    }
    if (typeof runnerId !== "string") throw new Error("Runner identity is unavailable.")
    const workspaceId = `oc_workspace_${directoryKey}`
    const prefix = `remoteSessions/${hash(JSON.stringify([value.identity, runnerId, directory]))}`
    const journalKey = `${prefix}/journal`
    const native = createNativeOpenCodeAdapter({ ctx, directory, workspaceId, storagePrefix: prefix, now })
    const state: Active = {
      account: value, runnerId, workspaceId, runner: createSessionRunner({
        adapter: native,
        store: {
          async load() {
            const stored = await ctx.storage.get(journalKey)
            return stored === undefined ? emptyJournal() : parseJournal(stored)
          },
          async save(journal) {
            await ctx.storage.set(journalKey, JSON.parse(serializeJournal(journal)))
            state.attention = attentionTargets(journal)
          },
        },
        transport: createRemoteSessionTransport({ baseUrl: value.session.apiBaseUrl,
          token: () => disposed || active !== state || state.account.credentialExpiresAt <= now() || state.tokenExpiresAt <= now() ? null : state.token,
          fetch: (url, init) => fetcher(String(url), init), timeoutMs: 10_000 }),
        now,
      }),
      attention: [], token: null, tokenExpiresAt: 0, registeredAt: 0, inventoryAt: 0,
    }
    state.attention = attentionTargets(await state.runner.inspect())
    signal.throwIfAborted()
    return state
  }

  async function register(state: Active, signal: AbortSignal): Promise<void> {
    const mint = (capabilities: string[]) => hostRead(() => denRequest(fetcher, state.account.session, "/v1/session-runners/token", { method: "POST", signal,
      body: { runnerId: state.runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"],
        capabilities, platform: platform(), appVersion: ctx.app.version, concurrency: 1 } }), signal)
    let response: unknown
    try { response = await mint(ANSWER_CAPABILITIES) }
    catch (error) {
      if (!(error instanceof DenRequestError) || error.status !== 400) throw error
      response = await mint(CAPABILITIES)
    }
    signal.throwIfAborted()
    if (!isRecord(response) || typeof response.token !== "string" || response.token.length < 32
      || response.token.length > 512 || /[\r\n]/.test(response.token)
      || typeof response.expiresAt !== "number" || !Number.isFinite(response.expiresAt) || response.expiresAt <= now()) {
      throw new Error("OpenWork returned an invalid session-runner registration.")
    }
    state.token = response.token
    state.tokenExpiresAt = response.expiresAt
    state.registeredAt = now()
    state.inventoryAt = 0
  }

  async function runnerRequest(state: Active, path: string, signal: AbortSignal, body?: unknown, timeoutMs = 10_000) {
    const token = state.token
    if (!token || state.tokenExpiresAt <= now()) throw new RemoteSessionHttpError(401)
    return hostRead(() => denRequestWithHeaders(fetcher, { ...state.account.session, token }, path,
      { signal, timeoutMs, ...(body === undefined ? {} : { method: "PUT", body }) }), signal, timeoutMs)
  }

  function watchLocal(state: Active, parent: AbortSignal, workWait?: AbortController) {
    const scope = new AbortController()
    const signal = AbortSignal.any([parent, scope.signal])
    let due = workWait ? now() + POLL_MS : Infinity
    let cancel: (() => void) | undefined
    let reconcile: Promise<void> | undefined
    function observe() {
      if (signal.aborted || reconcile) return
      cancel?.()
      reconcile = state.runner.reconcile(signal).catch(error => {
        if (!signal.aborted) { workWait?.abort(error); scope.abort() }
      }).finally(() => { reconcile = undefined; arm() })
    }
    async function peek() {
      peeking = true
      try {
        for (const target of state.attention) {
          const first = (await ctx.permission.list({ sessionID: target.sessionID }, { signal }))[0]
          if (signal.aborted) return
          if (ctx.permission.reply ? first?.id !== target.requestId : Boolean(first) !== target.waiting) {
            observe()
            return
          }
        }
      } finally { peeking = false }
    }
    function arm() {
      if (signal.aborted || reconcile) return
      const delay = Math.min(state.attention.length ? ATTENTION_PEEK_MS : Infinity, Math.max(0, due - now()))
      if (Number.isFinite(delay)) cancel = scheduleWatch(() => {
        if (signal.aborted) return
        if (now() >= due) { due = now() + POLL_MS; observe() }
        else if (state.attention.length && !peeking && !reconcile) void peek().catch(() => {})
        arm()
      }, delay)
    }
    arm()
    signal.addEventListener("abort", () => cancel?.(), { once: true })
    return async () => { scope.abort(); await reconcile }
  }

  async function readWork(state: Active, signal: AbortSignal) {
    const wait = new AbortController()
    const waiting = AbortSignal.any([signal, wait.signal])
    const stop = watchLocal(state, waiting, wait)
    try {
      return await runnerRequest(state, `/v1/session-runners/work?waitMs=${WORK_WAIT_MS}`, waiting, undefined, WORK_TIMEOUT_MS)
    } finally { await stop() }
  }

  async function cycle(signal: AbortSignal) {
    const previous = attempted
    attempted = new Set<string>()
    phase = "credentials"
    let value: Account | null
    try { value = await account(signal) }
    catch (error) {
      if (!signal.aborted) active = null
      throw error
    }
    if (!value) { active = null; return }
    signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(2_147_483_647, value.credentialExpiresAt - now())))])
    if (active && active.account.identity !== value.identity) active = null
    if (!active) active = await initialize(value, signal)
    const state = active
    if (!state) return
    state.account = value
    signal.throwIfAborted()
    if (!state.token || state.tokenExpiresAt <= now() + 2 * 60_000 || now() - state.registeredAt >= RENEW_MS) {
      phase = "registration"
      await register(state, signal)
    }
    const transport = createRemoteSessionTransport({ baseUrl: value.session.apiBaseUrl, token: () => state.token,
      fetch: (url, init) => fetcher(String(url), init), timeoutMs: 10_000 })
    if (state.inventoryAt === 0 || now() - state.inventoryAt >= INVENTORY_MS) {
      phase = "inventory"
      const workspace = await hostRead(() => nativeWorkspace(ctx, state.workspaceId, signal), signal)
      const { body: published } = await runnerRequest(state, "/v1/session-runners/inventory", signal, {
        computer: { label: (input.label?.trim() || hostname() || "OpenCode").slice(0, 120), platform: platform(), appVersion: ctx.app.version },
        workspaces: [workspace],
      })
      signal.throwIfAborted()
      if (!isRecord(published) || published.ok !== true || typeof published.updatedAt !== "number" || !Number.isFinite(published.updatedAt)) {
        throw new Error("OpenWork returned an invalid inventory acknowledgement.")
      }
      state.inventoryAt = now()
    }
    phase = "recovery"
    await state.runner.reconcile(signal)
    const journal = await state.runner.inspect()
    if (journal.commands.length >= 200 || journal.requests.length >= 200) {
      await state.runner.prune({ retainCommands: 128, retainRequests: 128 })
    }
    phase = "work"
    const { body: response, headers } = await readWork(state, signal)
    signal.throwIfAborted()
    if (!isRecord(response) || !Array.isArray(response.items) || response.items.length > 10) throw new Error("Invalid session-runner work response.")
    for (const item of response.items) {
      signal.throwIfAborted()
      if (!isRecord(item)) throw new Error("Invalid session-runner work item.")
      try {
        if (item.kind === "remote_session_create" && typeof item.commandId === "string") {
          attempted.add(item.commandId)
          await state.runner.accept(await transport.claimCommand(item.commandId, signal), signal)
        } else if (item.kind === "remote_session_request" && typeof item.requestId === "string") {
          attempted.add(item.requestId)
          await state.runner.execute(await transport.claimRequest(item.requestId, signal), signal)
        } else {
          throw new Error("Unexpected session-runner work kind.")
        }
      } catch (error) {
        if (error instanceof RemoteSessionHttpError && error.status === 409) continue
        throw error
      }
    }
    await state.runner.reconcile(signal)
    const held = headers.get("X-OpenWork-Work-Wait") === "1"
    const repeated = held && [...attempted].some(id => previous.has(id))
    if (started && (!held || repeated) && state.attention.length) stopIdleWatch = watchLocal(state, signal)
    return repeated ? "cooldown" : held ? "immediate" : "normal"
  }

  function poll(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (flight) { queued = true; return flight }
    cancelTimer?.()
    cancelTimer = null
    const controller = new AbortController()
    operation = controller
    const stopped = stopIdleWatch?.()
    stopIdleWatch = undefined
    let cadence: Awaited<ReturnType<typeof cycle>>
    flight = Promise.resolve(stopped).then(() => cycle(controller.signal)).then(async result => {
      cadence = result
      failures = 0
      await recordStatus(active ? "connected" : "waiting")
    }).catch(async error => {
      if (!controller.signal.aborted) {
        failures++
        if (error instanceof DenAuthError || error instanceof RemoteSessionHttpError && (error.status === 401 || error.status === 403)
          || error instanceof DenRequestError && (error.status === 403 || error.status === 404)) active = null
        await recordStatus("retrying", `${phase}_failed`)
      }
    }).finally(() => {
      flight = null
      if (operation === controller) operation = null
      if (disposed || !started) return
      const immediate = cadence === "immediate" || (queued && (cadence !== "cooldown" || controller.signal.aborted))
      const delay = immediate ? 0 : Math.round((failures ? Math.min(30_000, POLL_MS * 2 ** Math.min(failures, 4)) : POLL_MS) * (0.8 + random() * 0.4))
      queued = false
      cancelTimer = schedule(() => { void poll() }, delay)
    })
    return flight
  }

  return {
    inspectStatus() { return { ...status } },
    start() { if (started || disposed) return; started = true; void poll() },
    poll,
    credentialsChanged() {
      if (disposed) return
      operation?.abort(new Error("OpenWork credentials changed."))
      queued = true
      if (!flight) void poll()
    },
    async close() {
      if (disposed) return
      disposed = true
      started = false
      cancelTimer?.()
      operation?.abort(new Error("The OpenWork plugin unloaded."))
      await stopIdleWatch?.()
      stopIdleWatch = undefined
      await flight
      active = null
      await ownership?.release()
      ownership = null
      await recordStatus("closed")
    },
  }
}
