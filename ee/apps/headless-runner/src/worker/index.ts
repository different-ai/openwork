import "./http.js"
import { createHmac, timingSafeEqual } from "node:crypto"
import { cellTransfer, dropUserObjects } from "@openwork-ee/cell-host/transfer"
import { Hono, type Context } from "hono"
import { routePath } from "hono/route"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { loadConfig, type Config } from "../config.js"
import { createErrorReporter, type ErrorReporter } from "../error-reporting.js"
import { READY_MESSAGE } from "../events.js"
import { scopedCatalogResponse } from "../model-catalog.js"
import { createRuntime, gatewayModelCatalog, type StepHost } from "../runtime.js"
import { PI_ENGINE, type PiWake } from "../pi/contract.js"
import { SELF_RESUMED_ERRORS } from "../self-resume.js"
import { LazyEngine } from "../pi/lazy.js"
import type { SqlDriver } from "../sql.js"
import { createModelProbe, modelProbeResponse, type ModelProbe } from "../model-probe.js"
import { Store } from "../store.js"
import { CellsStore } from "../cells-store.js"
import { CellCallError, INTERNAL_PATHS, SESSION_CELL_ID, SessionCells, sessionCellName, type CellIdentity, type InternalPath } from "../cells.js"
import { localMemory } from "../memory.js"
import { serviceHealthResponse } from "../service-health.js"
import { cellIdsResponse } from "../cell-ids.js"
import { computerDetailResponse, computerFleetResponse } from "../computer-fleet.js"
import type { PiCellStorageQueue } from "./pi-host.js"
import { durableObjectSql } from "./sql.js"
import { CELL_UNAVAILABLE, CELL_UNAVAILABLE_RETRY_SECONDS, cellRouteFailure, rethrowCellFetchError, type CellRouteFailure } from "./route-failure.js"
import {
  MOVE_HEADERS, MOVE_MARKER_KEY, MOVE_MAX_BYTES, MOVE_RETRY_SECONDS, MOVE_TIMEOUT_MS, acceptsGeneration, bearerMatches, forwardTarget,
  moveControl, moveControlMethod, moveSettings, moveStep, peerRequest, readMoveMarker, reclaimed, releaseGeneration, withoutMoveHeaders,
  type MoveMarker, type MoveSettings,
} from "./cell-move.js"

const WORKBOT_OWNER = /^wb:[a-f0-9]{40}$/
const OWNER_HEADER = "x-openwork-headless-owner"
const CELL_HEADER = "x-openwork-headless-cell"
const FROM_HEADER = "x-openwork-headless-from"
const INTERNAL_HEADER = "x-openwork-headless-internal"
const SPLIT_PAUSE_VAR = "HEADLESS_TEST_SPLIT_PAUSE_MS"
export type CellEnv = { HEADLESS_CELL: DurableObjectNamespace; [key: string]: unknown }
const ownerSchema = z.string().min(1).max(200)
const SESSION_ID = /^hs_[A-Za-z0-9_-]{8,96}$/
const SESSION_PATH = /^\/v1\/sessions\/([^/]+)(?:\/|$)/
const configCache = new WeakMap<object, Config>()

function configFor(env: CellEnv) {
  const existing = configCache.get(env)
  if (existing) return existing
  const vars = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
  const config = loadConfig(vars)
  if (config.files.kind !== "off" && config.files.kind !== "s3") throw new Error("cells_require_s3_files")
  configCache.set(env, config)
  return config
}

type Cell = { kind: "owner"; owner: string } | { kind: "session"; sessionId: string } | { kind: "service" }
const cellName = (cell: Cell) => (cell.kind === "owner" ? `owner:${cell.owner}` : cell.kind === "session" ? `session:${cell.sessionId}` : "service")
function parseCell(name: string): Cell | null {
  if (name === "service") return { kind: "service" }
  if (name.startsWith("owner:")) {
    const owner = ownerSchema.safeParse(name.slice("owner:".length))
    return owner.success ? { kind: "owner", owner: owner.data } : null
  }
  if (name.startsWith("session:") && SESSION_ID.test(name.slice("session:".length))) return { kind: "session", sessionId: name.slice("session:".length) }
  return null
}

const json = (body: unknown, status: number, headers?: Record<string, string>) => Response.json(body, { status, headers })

function internalProof(apiToken: string, from: string, to: string) {
  return createHmac("sha256", apiToken).update(`openwork-headless-cell-call\n${from}\n${to}`).digest("hex")
}
function sameSecret(left: string, right: string) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

const CELL_NAME_KEY = "cell"
const RESUME_ALARM_MS = 30_000
const PI_HEARTBEAT_MS = 10_000

type Runtime = Awaited<ReturnType<typeof createRuntime>>
const SOCKET_PING = "ping"
const SOCKET_PONG = "pong"

function closeSocket(socket: WebSocket, code: number) {
  try {
    socket.close(code >= 3000 && code <= 4999 ? code : 1000)
  } catch {
  }
}

class CellStore extends Store {
  constructor(db: SqlDriver, private readonly hasLoadedEngine: () => boolean) {
    super(db)
  }

  override hasActiveTurns(): boolean {
    if (!this.hasLoadedEngine()) return super.hasActiveTurns()
    return this.db.prepare(`SELECT 1 FROM turns JOIN sessions ON sessions.id = turns.session_id
      WHERE turns.status IN ('queued', 'running') AND (CASE WHEN json_valid(sessions.options) THEN json_extract(sessions.options, '$.engine') END) IS NOT ? LIMIT 1`).get(PI_ENGINE) !== undefined
  }
}

type PullResult = { state: "active"; gen: number; digest: string | null } | { state: "busy" } | { state: "failed"; error: string; retained?: boolean }
const HOST_TABLES = /^(?:_cf_|_litestream_|sqlite_)/i
const moving = () => json({ error: "cell_moving" }, 503, { "Retry-After": String(MOVE_RETRY_SECONDS), "Cache-Control": "no-store" })

export class HeadlessCell {
  private active: CellRuntime | null
  private inFlight = 0

  constructor(private readonly ctx: DurableObjectState, private readonly env: CellEnv) {
    this.active = env.HEADLESS_STAGE_FLEET || this.marker()?.state === "moved" ? null : new CellRuntime(ctx, env)
  }

  private runtime() {
    return this.active ??= new CellRuntime(this.ctx, this.env)
  }

  private marker(): MoveMarker | null {
    return readMoveMarker(this.ctx.storage.kv.get(MOVE_MARKER_KEY))
  }

  private setMarker(next: MoveMarker) {
    this.ctx.storage.kv.put(MOVE_MARKER_KEY, next)
  }

  private pristine() {
    const sql = this.ctx.storage.sql
    for (const { name } of sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").toArray()) {
      if (HOST_TABLES.test(name)) continue
      const table = `"${name.replaceAll('"', '""')}"`
      const where = name === "meta" ? " WHERE key <> 'schema_version'" : ""
      if (sql.exec(`SELECT 1 FROM ${table}${where} LIMIT 1`).toArray().length) return false
    }
    for (const [key] of Array.from(this.ctx.storage.kv.list())) if (key !== CELL_NAME_KEY && key !== MOVE_MARKER_KEY) return false
    return true
  }

  private workbotKind() {
    const { kv, sql } = this.ctx.storage
    const name = kv.get(CELL_NAME_KEY)
    if (typeof name !== "string" || !this.ctx.id.equals(this.env.HEADLESS_CELL.idFromName(name))) return null
    const cell = parseCell(name)
    if (cell?.kind === "owner") return WORKBOT_OWNER.test(cell.owner) ? "owner" : null
    if (cell?.kind !== "session") return null
    if (!SESSION_CELL_ID.test(cell.sessionId) && !/^hs_wbs?_[a-f0-9]{40}$/.test(cell.sessionId)) return null
    const owner = sql.exec<{ value: string }>("SELECT value FROM cells_meta WHERE key = 'owner'").toArray()[0]?.value
    return owner && WORKBOT_OWNER.test(owner) ? "chat" : null
  }

  private busyReason() {
    if (this.inFlight > 0) return "in_flight"
    const sql = this.ctx.storage.sql
    const tables = new Set(sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('turns', 'sessions')").toArray().map((row) => row.name))
    if (tables.has("turns") && sql.exec("SELECT 1 FROM turns WHERE status IN ('queued', 'running') LIMIT 1").toArray().length) return "active_turn"
    if (!this.active?.canMoveDurableSessions() && tables.has("sessions") && sql.exec("SELECT 1 FROM sessions WHERE (CASE WHEN json_valid(options) THEN json_extract(options, '$.engine') END) = ? LIMIT 1", PI_ENGINE).toArray().length) return "pi_engine"
    return null
  }

  private dropRuntime() {
    this.active?.endStreams()
    for (const socket of this.ctx.getWebSockets()) closeSocket(socket, 1012)
    this.active = null
  }

  async fetch(request: Request): Promise<Response> {
    const settings = moveSettings(this.env)
    if (cellTransfer.isCellRequest(request)) {
      return cellTransfer.handle(request, this.ctx, {
        token: settings.token,
        maxBytes: MOVE_MAX_BYTES,
        untouched: () => this.pristine(),
        afterImport: () => this.dropRuntime(),
      })
    }
    const control = moveControl(new URL(request.url).pathname)
    if (control) {
      if (!settings.token) return json({ error: "not_found" }, 404)
      if (!bearerMatches(request.headers.get("authorization"), settings.token)) return json({ error: "unauthorized" }, 401)
      if (control.id !== this.ctx.id.toString() || request.method !== moveControlMethod(control.action)) return json({ error: "invalid_request" }, 400)
      if (control.action === "status") return json({ marker: this.marker(), pristine: this.pristine(), workbot: this.workbotKind() }, 200)
      if (control.action === "release" || control.action === "release-empty") return this.release(control.action === "release-empty")
      if (control.action === "claim" && settings.pull !== "canary") return moving()
      if (control.action === "reclaim") return this.reclaim(Number(new URL(request.url).searchParams.get("gen")))
      const pulled = await this.pull(settings, control.action === "claim")
      return json(pulled, pulled.state === "failed" ? 502 : pulled.state === "busy" ? 409 : 200)
    }
    const forwarded = request.headers.get(MOVE_HEADERS.forwarded) === "1"
    const step = moveStep(this.marker(), settings.pull, forwarded)
    if (step === "moving") return moving()
    if (step === "forward") return this.toPeer(request, settings)
    if (step === "pull") {
      const pulled = await this.pull(settings)
      if (pulled.state === "busy" || (pulled.state === "failed" && pulled.retained)) {
        return forwarded ? moving() : this.toPeer(request, settings)
      }
      if (pulled.state === "failed") {
        console.warn("[headless-cells] cell move failed", { error: pulled.error })
        return json({ error: CELL_UNAVAILABLE, reason: "cell_move" }, 503, { "Retry-After": String(CELL_UNAVAILABLE_RETRY_SECONDS), "Cache-Control": "no-store" })
      }
    }
    this.inFlight++
    try {
      return await this.runtime().fetch(request)
    } finally {
      this.inFlight--
    }
  }

  private toPeer(request: Request, settings: MoveSettings): Promise<Response> | Response {
    const cell = request.headers.get(CELL_HEADER)
    if (!settings.peer || !cell) return moving()
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") return moving()
    return fetch(peerRequest(request, settings.peer, cell, CELL_HEADER), { signal: request.signal })
  }

  private release(onlyEmpty: boolean): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const storage = this.ctx.storage
      const current = this.marker()
      if (onlyEmpty && (current?.state === "active" || !this.pristine() || (await storage.getAlarm()) !== null)) {
        return json({ error: "already_placed", retained: true }, 422)
      }
      const gen = releaseGeneration(current)
      const headers = { "cache-control": "no-store", [MOVE_HEADERS.generation]: String(gen) }
      if (current?.state === "moved") {
        if (current.digest === null) return new Response(null, { status: 204, headers: { ...headers, [MOVE_HEADERS.repeat]: "1" } })
        const again = await cellTransfer.snapshotCell(this.ctx, MOVE_MAX_BYTES, { omitKey: MOVE_MARKER_KEY, alarm: current.alarm })
        if (again.digest !== current.digest) return json({ error: "frozen_snapshot_changed" }, 503)
        return new Response(again.body, { headers: { ...headers, [MOVE_HEADERS.repeat]: "1", [MOVE_HEADERS.digest]: again.digest, "content-type": "application/x-ndjson" } })
      }
      const busy = this.busyReason()
      if (busy) return json({ error: "cell_busy", reason: busy }, 409)
      const alarm = await storage.getAlarm()
      if (this.pristine() && alarm === null) {
        this.setMarker({ state: "moved", gen, at: Date.now(), digest: null, alarm: null })
        this.dropRuntime()
        return new Response(null, { status: 204, headers })
      }
      let snapshot: Awaited<ReturnType<typeof cellTransfer.snapshotCell>>
      try {
        snapshot = await cellTransfer.snapshotCell(this.ctx, MOVE_MAX_BYTES, { omitKey: MOVE_MARKER_KEY, alarm })
      } catch (error) {
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "snapshot_failed"
        return json({ error: code, retained: true }, 422)
      }
      this.setMarker({ state: "moved", gen, at: Date.now(), digest: snapshot.digest, alarm })
      await storage.deleteAlarm()
      this.dropRuntime()
      return new Response(snapshot.body, { headers: { ...headers, [MOVE_HEADERS.digest]: snapshot.digest, "content-type": "application/x-ndjson" } })
    })
  }

  private reclaim(gen: number): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = this.marker()
      const next = reclaimed(current, gen)
      if (!next) return json({ error: "generation_mismatch" }, 409)
      if (next !== current) {
        this.setMarker(next)
        if (current?.alarm) await this.ctx.storage.setAlarm(current.alarm)
      }
      return json({ marker: next }, 200)
    })
  }

  private pull(settings: MoveSettings, onlyEmpty = false): Promise<PullResult> {
    return this.ctx.blockConcurrencyWhile(async (): Promise<PullResult> => {
      const current = this.marker()
      if (current?.state === "active") return { state: "active", gen: current.gen, digest: current.digest }
      const peer = settings.peer
      if (!peer) return { state: "failed", error: "no_peer" }
      const id = this.ctx.id.toString()
      if (onlyEmpty && current?.state === "moved") return { state: "failed", retained: true, error: "already_placed" }
      const holdsData = !this.pristine()
      if (onlyEmpty && holdsData) return { state: "failed", error: "cell_not_empty" }
      let response: Response
      try {
        response = await fetch(`${peer.url}/cell-move/v1/cells/${id}/${onlyEmpty ? "release-empty" : "release"}`, {
          method: "POST", headers: { authorization: `Bearer ${peer.token}` }, redirect: "manual", signal: AbortSignal.timeout(MOVE_TIMEOUT_MS),
        })
      } catch {
        return { state: "failed", error: "peer_unreachable" }
      }
      if (response.status === 409) {
        await response.body?.cancel()
        return { state: "busy" }
      }
      if (response.status === 422) {
        const refusal = z.object({ retained: z.literal(true), error: z.string() }).safeParse(await response.json().catch(() => null))
        return refusal.success ? { state: "failed", ...refusal.data } : { state: "failed", error: "peer_422" }
      }
      if (!response.ok) {
        await response.body?.cancel()
        return { state: "failed", error: `peer_${response.status}` }
      }
      const gen = Number(response.headers.get(MOVE_HEADERS.generation))
      const repeat = response.headers.get(MOVE_HEADERS.repeat) === "1"
      const giveBack = async (error: string): Promise<PullResult> => {
        await response.body?.cancel().catch(() => undefined)
        if (!repeat && Number.isSafeInteger(gen)) {
          await fetch(`${peer.url}/cell-move/v1/cells/${id}/reclaim?gen=${gen}`, {
            method: "POST", headers: { authorization: `Bearer ${peer.token}` }, redirect: "manual", signal: AbortSignal.timeout(MOVE_TIMEOUT_MS),
          }).then((r) => r.body?.cancel(), () => undefined)
        }
        return { state: "failed", error }
      }
      if (!acceptsGeneration(current, gen)) return giveBack("stale_generation")
      if (holdsData && current === null && !repeat) return giveBack("cell_not_empty")
      const storage = this.ctx.storage
      if (response.status === 204) {
        if (holdsData || (await storage.getAlarm()) !== null) {
          await storage.deleteAlarm()
          storage.transactionSync(() => {
            dropUserObjects(storage.sql)
            for (const [key] of Array.from(storage.kv.list())) storage.kv.delete(key)
          })
        }
        this.setMarker({ state: "active", gen, at: Date.now(), digest: null, alarm: null })
        this.dropRuntime()
        return { state: "active", gen, digest: null }
      }
      const expected = response.headers.get(MOVE_HEADERS.digest)
      if (!expected || !/^[0-9a-f]{64}$/.test(expected)) return giveBack("invalid_digest")
      let digest: string
      try {
        const body = new Uint8Array(await response.arrayBuffer())
        digest = await cellTransfer.restoreCell(this.ctx, body, { maxBytes: MOVE_MAX_BYTES, expectedDigest: expected, afterImport: () => this.dropRuntime() })
      } catch {
        return giveBack("import_failed")
      }
      if (digest !== expected) return giveBack("digest_mismatch")
      this.setMarker({ state: "active", gen, at: Date.now(), digest, alarm: null })
      return { state: "active", gen, digest }
    })
  }

  async alarm() {
    if (this.marker()?.state === "moved") {
      await this.ctx.storage.deleteAlarm()
      return
    }
    this.inFlight++
    try {
      await this.runtime().alarm()
    } finally {
      this.inFlight--
    }
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) { this.runtime().webSocketMessage(socket, message) }
  webSocketClose(socket: WebSocket, code: number) { this.runtime().webSocketClose(socket, code) }
  webSocketError(socket: WebSocket) { this.runtime().webSocketError(socket) }
}

class CellRuntime {
  private readonly ready: Promise<Runtime>
  private name: string | null = null
  private readonly store: Store
  private readonly cells: CellsStore
  private readonly sessionCells: SessionCells
  private piWakes: Map<string, PiWake> | undefined
  private piStorageQueue: PiCellStorageQueue | undefined
  private runtime: Runtime | undefined

  constructor(private readonly ctx: DurableObjectState, private readonly env: CellEnv) {
    const store = new CellStore(durableObjectSql(ctx.storage), () => this.piStorageQueue !== undefined)
    this.store = store
    this.cells = CellsStore.of(store)
    const pause = Number(typeof env[SPLIT_PAUSE_VAR] === "string" ? env[SPLIT_PAUSE_VAR] : 0)
    this.sessionCells = new SessionCells({
      store,
      cells: this.cells,
      self: (): CellIdentity | null => (this.name === null ? null : parseCell(this.name)),
      call: (cell, path, body) => this.callCell(cell, path, body),
      moved: (sessionId) => this.moved(sessionId),
      imported: () => this.ctx.waitUntil(this.ready.then((runtime) => this.armResume(runtime, false))),
      handedOver: () => this.ctx.waitUntil(this.ready.then((runtime) => runtime.storage.deletionsChanged())),
      report: (code, error) => {
        const reporter = reporterFor(configFor(env))
        if (reporter.enabled) this.ctx.waitUntil(reporter.report({ code, error }))
      },
      ...(Number.isFinite(pause) && pause > 0 ? { pauseMs: pause } : {}),
    })
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const runtime = await createRuntime(configFor(env), store, this.stepHost(), {
        memory: this.sessionCells.memoryResolver(localMemory(store, this.cells)),
        cells: this.cells,
        indexHeld: () => this.cells.meta("index_hold") !== null,
        createEngine: (options) => new LazyEngine(options, async () => {
          const { durableObjectPiStorageHost, PiCellStorageQueue } = await import("./pi-host.js")
          const queue = this.piStorageQueue = new PiCellStorageQueue()
          const wakes = this.piWakes = new Map<string, PiWake>()
          return durableObjectPiStorageHost(ctx, (sessionId, wake) => {
            if (wake.active || wake.at !== undefined) wakes.set(sessionId, wake)
            else wakes.delete(sessionId)
            const armed = this.armPiResume(false)
            this.ctx.waitUntil(armed)
            return armed
          }, queue)
        }),
      })
      runtime.background.register(this.sessionCells.directoryJob())
      const split = this.sessionCells.splitJob()
      runtime.background.register({
        ...split,
        nextAt: () => {
          const at = split.nextAt()
          const cell = this.name === null ? null : parseCell(this.name)
          return at !== null && cell?.kind === "owner" && this.hasOwnerPiSessions(cell.owner) ? null : at
        },
      })
      this.runtime = runtime
      return this.withEventSockets(runtime)
    })
  }

  canMoveDurableSessions() {
    const engine = this.runtime?.engine
    return engine instanceof LazyEngine && engine.cold && !this.piStorageQueue && !this.store.hasPiRecovery(SELF_RESUMED_ERRORS)
  }

  private async callCell(cell: string, path: InternalPath, body: unknown): Promise<unknown> {
    const from = this.name
    if (from === null) throw new CellCallError(400, "invalid_cell")
    const headers = new Headers({ "content-type": "application/json" })
    headers.set(CELL_HEADER, cell)
    headers.set(FROM_HEADER, from)
    headers.set(INTERNAL_HEADER, internalProof(configFor(this.env).apiToken, from, cell))
    const response = await this.env.HEADLESS_CELL.get(this.env.HEADLESS_CELL.idFromName(cell)).fetch(
      new Request(`https://cell${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
    )
    const answer: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const code = answer && typeof answer === "object" && "error" in answer && typeof answer.error === "string" ? answer.error : "unknown"
      throw new CellCallError(response.status, code)
    }
    return answer
  }

  endStreams() {
    this.runtime?.events.endAll()
  }

  private moved(sessionId: string) {
    for (const socket of this.ctx.getWebSockets(sessionId)) closeSocket(socket, 1012)
    this.ctx.waitUntil(this.ready.then((runtime) => runtime.events.end(sessionId)))
  }

  private forwardTo(cell: string, request: Request) {
    const headers = withoutMoveHeaders(request.headers)
    headers.set(CELL_HEADER, cell)
    headers.delete(FROM_HEADER)
    headers.delete(INTERNAL_HEADER)
    return this.env.HEADLESS_CELL.get(this.env.HEADLESS_CELL.idFromName(cell)).fetch(
      new Request(request.url, { method: request.method, headers, body: request.body }),
    )
  }

  private async internal(request: Request, path: string) {
    const name = this.name
    const from = request.headers.get(FROM_HEADER) ?? ""
    const proof = request.headers.get(INTERNAL_HEADER) ?? ""
    if (name === null || request.method !== "POST" || !INTERNAL_PATHS.has(path) || !parseCell(from) || !sameSecret(proof, internalProof(configFor(this.env).apiToken, from, name))) {
      return json({ error: "not_found" }, 404)
    }
    const body: unknown = await request.json().catch(() => null)
    const runtime = await this.ready
    const answer = await this.sessionCells.handle(from, path, body)
    await this.armResume(runtime, false)
    return json(answer.body, answer.status)
  }

  private withEventSockets(runtime: Runtime) {
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(SOCKET_PING, SOCKET_PONG))
    runtime.events.useSockets({
      accept: (sessionId) => {
        const pair = new WebSocketPair()
        this.ctx.acceptWebSocket(pair[1], [sessionId])
        pair[1].send(READY_MESSAGE)
        return new Response(null, { status: 101, webSocket: pair[0] })
      },
      send: (sessionId, data) => {
        for (const socket of this.ctx.getWebSockets(sessionId)) {
          try {
            socket.send(data)
          } catch {
          }
        }
      },
    })
    return runtime
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (message === SOCKET_PING) socket.send(SOCKET_PONG)
  }

  webSocketClose(socket: WebSocket, code: number) {
    closeSocket(socket, code)
  }

  webSocketError(socket: WebSocket) {
    closeSocket(socket, 1000)
  }

  private isOwnName(name: string) {
    return parseCell(name) !== null && this.ctx.id.equals(this.env.HEADLESS_CELL.idFromName(name))
  }

  private hasOwnerPiSessions(owner: string) {
    return this.store.db.prepare("SELECT 1 FROM sessions WHERE owner = ? AND (CASE WHEN json_valid(options) THEN json_extract(options, '$.engine') END) = ? LIMIT 1").get(owner, PI_ENGINE) !== undefined
  }

  async fetch(request: Request) {
    try {
      return await this.serve(request)
    } finally {
      if (request.body && !request.bodyUsed) await request.body.cancel().catch(() => undefined)
    }
  }

  private async serve(request: Request) {
    const name = request.headers.get(CELL_HEADER) ?? ""
    const cell = parseCell(name)
    if (!cell || !this.isOwnName(name)) return json({ error: "invalid_cell" }, 400)
    if (this.name !== name) {
      await this.ctx.storage.put(CELL_NAME_KEY, name)
      this.name = name
    }
    const url = new URL(request.url)
    if (url.pathname.startsWith("/internal/")) return this.internal(request, url.pathname)
    const sessionId = SESSION_PATH.exec(url.pathname)?.[1]
    const creating = request.method === "PUT" && sessionId !== undefined && url.pathname === `/v1/sessions/${sessionId}`

    if (cell.kind === "service" && url.pathname !== "/v1/files/status") return json({ error: "not_found" }, 404)
    if (cell.kind === "session" && sessionId !== cell.sessionId) return json({ error: "unknown_session" }, 404)
    let owned: string | null = null
    if (cell.kind === "session") {
      await this.ready
      const stored = this.cells.cellOwner()
      if (stored !== null || SESSION_CELL_ID.test(cell.sessionId)) {
        const header = request.headers.get(OWNER_HEADER)
        if (header === null) return stored === null ? json({ error: "owner_required" }, 400) : json({ error: "unknown_session" }, 404)
        const owner = ownerSchema.safeParse(header)
        if (!owner.success) return json({ error: "invalid_owner" }, 400)
        if (stored !== null ? stored !== owner.data : creating && this.cells.claimCellOwner(owner.data) !== owner.data) return json({ error: "unknown_session" }, 404)
        if (stored === null && !creating) return json({ error: "unknown_session" }, 404)
        owned = owner.data
        if (creating) {
          const rewritten = await withOwner(request, owned)
          if (rewritten instanceof Response) return rewritten
          request = rewritten
        }
        this.sessionCells.markLive()
      }
    }
    if (cell.kind === "owner") {
      if (request.method === "GET" && url.pathname === "/v1/sessions" && url.searchParams.get("owner") !== cell.owner) {
        return json({ error: "owner_mismatch" }, 400)
      }
      if ((request.method === "POST" && url.pathname === "/v1/sessions") || creating) {
        const rewritten = await withOwner(request, cell.owner)
        if (rewritten instanceof Response) return rewritten
        request = rewritten
      }
      const runtime = await this.ready
      if (request.method === "POST" && url.pathname === "/v1/owner/split") {
        if (this.hasOwnerPiSessions(cell.owner)) return json({ error: "owner_split_pi_session" }, 409)
        const split = this.sessionCells.startSplit()
        await this.armResume(runtime, false)
        return json({ split }, 200)
      }
      if (sessionId) {
        const moved = this.cells.forwardOf(sessionId)
        if (moved && moved.owner === cell.owner) return this.forwardTo(moved.cell, request)
        if (SESSION_CELL_ID.test(sessionId) && !this.store.getSession(sessionId)) return this.forwardTo(sessionCellName(sessionId), request)
      }
    }
    const runtime = await this.ready
    const response = await runtime.app.fetch(request)
    const turnAccepted = request.method === "POST" && url.pathname.endsWith("/turns") && response.status === 202
    const durableTurn = turnAccepted && this.piStorageQueue !== undefined && sessionId !== undefined && runtime.engine?.owns(sessionId)
    if (turnAccepted && (!durableTurn || owned === null)) {
      this.ctx.waitUntil(durableTurn ? runtime.idle().then(() => this.armResume(runtime, false)) : runtime.runner.idle())
    }
    if (owned !== null && request.method !== "GET") {
      if ((creating && response.status === 201) || (request.method === "DELETE" && response.ok)) await this.sessionCells.syncDirectory()
      else {
        const idle = durableTurn ? runtime.idle() : runtime.runner.idle()
        this.ctx.waitUntil(idle.then(() => this.sessionCells.syncDirectory()).then(() => this.armResume(runtime, false)))
      }
    }
    await this.armResume(runtime, false)
    return response
  }

  async alarm() {
    const name = await this.ctx.storage.get(CELL_NAME_KEY)
    if (typeof name !== "string" || !this.isOwnName(name)) return
    this.name = name
    const runtime = await this.ready
    await runtime.runner.runDueSteps()
    this.sessionCells.refreshDirectory()
    if (runtime.selfResume) await runtime.selfResume.sweep()
    if (this.piWakes && this.hasDuePiDeadline(this.piWakes)) await runtime.engine?.wake()
    await runtime.background.runDue()
    this.ctx.waitUntil(this.piStorageQueue ? runtime.idle().then(() => this.armResume(runtime, false)) : runtime.runner.idle())
    await this.armResume(runtime, true)
  }

  private stepHost(): StepHost {
    return {
      stepAlarm: true,
      wake: () => this.ctx.waitUntil(Promise.resolve().then(() => this.ready).then((runtime) => this.armResume(runtime, false))),
    }
  }

  private hasDuePiDeadline(wakes: ReadonlyMap<string, PiWake>) {
    const now = Date.now()
    for (const wake of wakes.values()) if (wake.at !== undefined && wake.at <= now) return true
    return false
  }

  private alarmTimes(runtime?: Runtime) {
    const sweep = runtime?.selfResume?.nextSweepAt() ?? null
    const step = runtime?.runner.nextStepAt() ?? null
    const upkeep = runtime?.background.nextAt() ?? null
    return [
      ...(sweep === null ? [] : [Math.max(sweep, Date.now() + RESUME_ALARM_MS)]),
      ...(step === null ? [] : [step]),
      ...(upkeep === null ? [] : [upkeep]),
    ]
  }

  private async armResume(runtime: Runtime, replace: boolean) {
    if (this.piStorageQueue) return this.armPiResume(replace)
    const due = this.alarmTimes(runtime)
    if (due.length === 0) return
    const at = Math.min(...due)
    const current = replace ? null : await this.ctx.storage.getAlarm()
    if (current === null || current > at) await this.ctx.storage.setAlarm(at)
  }

  private armPiResume(replace: boolean): Promise<void> {
    if (!this.piStorageQueue) return Promise.reject(new Error("pi_storage_not_ready"))
    return this.piStorageQueue.run(async () => {
      const current = await this.ctx.storage.getAlarm()
      const due = this.alarmTimes(this.runtime)
      const heartbeat = Date.now() + PI_HEARTBEAT_MS
      for (const wake of this.piWakes?.values() ?? []) {
        if (wake.active) due.push(heartbeat)
        if (wake.at !== undefined) due.push(wake.at)
      }
      if (!due.length) {
        if (current !== null) await this.ctx.storage.deleteAlarm()
        return
      }
      const at = Math.max(Date.now(), Math.min(...due))
      if (replace || current === null || current > at) await this.ctx.storage.setAlarm(at)
    })
  }
}

async function withOwner(request: Request, owner: string): Promise<Request | Response> {
  const body: unknown = await request.clone().json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_request" }, 400)
  if ("owner" in body && body.owner !== owner) return json({ error: "owner_mismatch" }, 400)
  const headers = new Headers(request.headers)
  headers.delete("content-length")
  return new Request(request, { headers, body: JSON.stringify({ ...body, owner }) })
}

function forward(env: CellEnv, request: Request, cell: Cell, init: { method?: string; url?: string } = {}) {
  const name = cellName(cell)
  const headers = withoutMoveHeaders(request.headers)
  headers.set(CELL_HEADER, name)
  headers.delete(FROM_HEADER)
  headers.delete(INTERNAL_HEADER)
  const forwarded = new Request(init.url ?? request.url, { method: init.method ?? request.method, headers, body: request.body })
  return env.HEADLESS_CELL.get(env.HEADLESS_CELL.idFromName(name)).fetch(forwarded).catch(rethrowCellFetchError)
}

const router = new Hono<{ Bindings: CellEnv }>()
router.use("*", async (c, next) => {
  await next()
  if (c.res.status !== 101) c.header("X-Robots-Tag", "noindex, nofollow, noarchive")
})
router.use("*", async (c, next) => {
  if (!c.env.HEADLESS_STAGE_FLEET || c.req.path === "/health") return next()
  if (c.req.path.startsWith("/cell-transfer/") && !new URL(c.req.url).search) return next()
  if (c.req.method === "GET" && moveControl(c.req.path)?.action === "status") return next()
  return c.json({ error: "migration_staging" }, 503)
})
router.get("/cell-transfer/v1/stage", (c) => {
  const { token, peer } = moveSettings(c.env)
  if (!c.env.HEADLESS_STAGE_FLEET || !token || peer) return c.json({ error: "not_found" }, 404)
  if (!bearerMatches(c.req.header("authorization") ?? null, token)) return c.json({ error: "unauthorized" }, 401)
  const { files } = configFor(c.env)
  if (files.kind !== "s3") return c.json({ error: "invalid_storage" }, 409)
  return c.json({ fleet: c.env.HEADLESS_STAGE_FLEET, bucket: files.bucket, endpoint: files.endpoint, region: files.region })
})
router.use("/cell-transfer/*", (c, next) => {
  const { token } = moveSettings(c.env)
  if (!token) return next()
  return cellTransfer.route(c.req.raw, { token, namespace: c.env.HEADLESS_CELL }) ?? next()
})
router.all("/cell-move/v1/*", (c) => {
  const { token } = moveSettings(c.env)
  if (!token) return c.json({ error: "not_found" }, 404)
  const control = moveControl(c.req.path)
  if (control) {
    if (!bearerMatches(c.req.header("authorization") ?? null, token)) return c.json({ error: "unauthorized" }, 401)
    let id: DurableObjectId
    try {
      id = c.env.HEADLESS_CELL.idFromString(control.id)
    } catch {
      return c.json({ error: "invalid_id" }, 400)
    }
    return c.env.HEADLESS_CELL.get(id).fetch(c.req.raw).catch(rethrowCellFetchError)
  }
  if (c.req.path !== "/cell-move/v1/forward") return c.json({ error: "not_found" }, 404)
  if (!bearerMatches(c.req.header(MOVE_HEADERS.auth) ?? null, token)) return c.json({ error: "unauthorized" }, 401)
  const target = forwardTarget(c.req.raw.headers)
  if (!target || !parseCell(target.cell)) return c.json({ error: "invalid_request" }, 400)
  const headers = withoutMoveHeaders(c.req.raw.headers)
  headers.delete("host")
  headers.set(CELL_HEADER, target.cell)
  headers.set(MOVE_HEADERS.forwarded, "1")
  if (!target.path.startsWith("/internal/")) {
    headers.delete(FROM_HEADER)
    headers.delete(INTERNAL_HEADER)
  }
  const body = c.req.method === "GET" || c.req.method === "HEAD" ? null : c.req.raw.body
  const request = new Request(new URL(target.path, c.req.url), { method: c.req.method, headers, body })
  return c.env.HEADLESS_CELL.get(c.env.HEADLESS_CELL.idFromName(target.cell)).fetch(request).catch(rethrowCellFetchError)
})
router.get("/health", (c) => c.json({ ok: true }))
router.all("/internal/*", (c) => c.json({ error: "not_found" }, 404))
router.use("/v1/*", async (c, next) => {
  if (c.req.path === "/v1/health") c.header("Cache-Control", "no-store")
  const expected = Buffer.from(configFor(c.env).apiToken)
  const actual = Buffer.from(/^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "")
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return c.json({ error: "unauthorized" }, 401)
  await next()
})
const reporters = new WeakMap<Config, ErrorReporter>()
function reporterFor(config: Config) {
  let reporter = reporters.get(config)
  if (!reporter) {
    reporter = createErrorReporter(config.errorReporting)
    reporters.set(config, reporter)
  }
  return reporter
}
function reportRouterError(c: Context<{ Bindings: CellEnv }>, error: Error, unavailable: CellRouteFailure | null = null) {
  let config: Config
  try {
    config = configFor(c.env)
  } catch {
    return
  }
  const reporter = reporterFor(config)
  if (!reporter.enabled) return
  const sent = unavailable
    ? reporter.report({ code: CELL_UNAVAILABLE, kind: `${CELL_UNAVAILABLE}:${unavailable.reason}`, level: "warning", tags: { reason: unavailable.reason, route: routePath(c), method: c.req.method } })
    : reporter.report({ code: "request_failed", tags: { route: routePath(c), method: c.req.method }, error })
  try {
    c.executionCtx.waitUntil(sent)
  } catch {
  }
}
router.onError((error, c) => {
  const unavailable = cellRouteFailure(error)
  if (unavailable) {
    console.warn("[headless-cells] cell unavailable", { path: c.req.path, reason: unavailable.reason })
    reportRouterError(c, error, unavailable)
    return c.json({ error: CELL_UNAVAILABLE, reason: unavailable.reason }, 503, { "Retry-After": String(CELL_UNAVAILABLE_RETRY_SECONDS), "Cache-Control": "no-store" })
  }
  console.error("[headless-cells] request failed", { path: c.req.path, error: error.message })
  reportRouterError(c, error)
  return c.json({ error: "internal_error" }, 500)
})
router.get("/v1/health", (c) => serviceHealthResponse(c.req.raw, configFor(c.env)))
router.get("/v1/computers", (c) => computerFleetResponse(configFor(c.env), { fetch: (url, init) => fetch(url, init) }))
router.get("/v1/computers/:source/:id", (c) => computerDetailResponse(configFor(c.env), { fetch: (url, init) => fetch(url, init) }, c.req.param("source"), c.req.param("id")))
router.post("/v1/cells/ids", (c) => cellIdsResponse(c.req.raw, { valid: (name) => parseCell(name) !== null, id: (name) => c.env.HEADLESS_CELL.idFromName(name).toString() }))
const catalogs = new WeakMap<Config, ReturnType<typeof gatewayModelCatalog>>()
router.get("/v1/models", async (c) => {
  const config = configFor(c.env)
  let catalog = catalogs.get(config)
  if (!catalog) {
    catalog = gatewayModelCatalog(config)
    catalogs.set(config, catalog)
  }
  return c.json(await catalog())
})
router.post("/v1/models", bodyLimit({ maxSize: 8192 }), (c) => {
  const config = configFor(c.env)
  let catalog = catalogs.get(config)
  if (!catalog) {
    catalog = gatewayModelCatalog(config)
    catalogs.set(config, catalog)
  }
  return scopedCatalogResponse(c.req.raw, catalog)
})
const modelProbes = new WeakMap<Config, ModelProbe>()
router.post("/v1/model-probe", bodyLimit({ maxSize: 8192 }), (c) => {
  const config = configFor(c.env)
  let probe = modelProbes.get(config)
  if (!probe) {
    probe = createModelProbe(config, (input, init) => fetch(input, init))
    modelProbes.set(config, probe)
  }
  return modelProbeResponse(c.req.raw, probe)
})
router.post("/v1/sessions/:id/import", (c) => c.json({ error: "import_not_supported" }, 405))
async function claimCanaryCell(env: CellEnv, cell: Cell) {
  const { peer, pull } = moveSettings(env)
  if (!peer || pull !== false) return false
  const id = env.HEADLESS_CELL.idFromName(cellName(cell)).toString()
  try {
    const response = await fetch(`${peer.url}/cell-move/v1/cells/${id}/claim`, {
      method: "POST", headers: { authorization: `Bearer ${peer.token}` }, redirect: "error", signal: AbortSignal.timeout(MOVE_TIMEOUT_MS),
    })
    const result = z.object({ state: z.string(), error: z.string().optional(), retained: z.boolean().optional() }).parse(await response.json())
    return (response.ok && result.state === "active") ||
      (result.state === "failed" && result.retained === true && result.error === "already_placed")
  } catch {
    return false
  }
}

router.all("/v1/*", async (c) => {
  const rawOwner = c.req.header(OWNER_HEADER)
  const path = new URL(c.req.url).pathname
  const pathSession = SESSION_PATH.exec(path)?.[1]
  if (rawOwner !== undefined) {
    const owner = ownerSchema.safeParse(rawOwner)
    if (!owner.success) return c.json({ error: "invalid_owner" }, 400)
    const cell: Cell = pathSession && SESSION_CELL_ID.test(pathSession)
      ? { kind: "session", sessionId: pathSession }
      : { kind: "owner", owner: owner.data }
    const org = c.req.header("x-openwork-workbot-org")
    const selected = c.env.CELL_MOVE_WORKBOT === "1" || (!!org && org === c.env.CELL_MOVE_CANARY_ORG)
    const creating = c.req.method === "PUT" && pathSession && path === `/v1/sessions/${pathSession}`
    const select = cell.kind === "session"
      ? creating && (selected || owner.data === c.env.CELL_MOVE_CANARY_OWNER)
      : selected && (creating || path === "/v1/sessions" || path === "/v1/owner/split")
    if (select && WORKBOT_OWNER.test(owner.data) && !(await claimCanaryCell(c.env, cell))) return moving()
    return forward(c.env, c.req.raw, cell)
  }
  if ((pathSession && SESSION_CELL_ID.test(pathSession)) || path.startsWith("/v1/owner/")) return c.json({ error: "owner_required" }, 400)
  if (c.req.method === "POST" && path === "/v1/sessions") {
    const sessionId = `hs_${crypto.randomUUID().replaceAll("-", "")}`
    return forward(c.env, c.req.raw, { kind: "session", sessionId }, { method: "PUT", url: new URL(`/v1/sessions/${sessionId}`, c.req.url).toString() })
  }
  const sessionId = SESSION_PATH.exec(path)?.[1]
  if (sessionId) {
    if (!SESSION_ID.test(sessionId)) return c.json({ error: "unknown_session" }, 404)
    return forward(c.env, c.req.raw, { kind: "session", sessionId })
  }
  if (path === "/v1/files/status") return forward(c.env, c.req.raw, { kind: "service" })
  if (path === "/v1/sessions") return c.json({ error: "owner_required" }, 400)
  return c.json({ error: "not_found" }, 404)
})
export default router
