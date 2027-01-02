import { DurableObject } from "cloudflare:workers"
import { workspaceAck, workspaceFrameLimit, workspaceProtocol, type WorkspaceWake } from "@openwork/types/workspace-realtime"
import { control, ticket, validate, type Control, type Grant } from "../src/modules/workspace-ticket"

type Env = { WORKSPACE_ROOM_KEY: string; ROOMS: DurableObjectNamespace<WorkspaceRoom> }
type Seat = {
  v: 1
  grant: Grant
  active: boolean
  pending?: string
  since: number
  dirty: boolean
  window: number
  acknowledgements: number
}
const maxSockets = 512
const maxPerViewer = 8

function observe(event: string, values: Record<string, number>) {
  console.info(JSON.stringify({ component: "workspace_room", event, ...values }))
}

function read(socket: WebSocket): Seat | undefined {
  const seat: Seat | null = socket.deserializeAttachment()
  return seat?.v === 1 ? seat : undefined
}

function close(socket: WebSocket, code = 4000) {
  try { socket.close(code) } catch {}
}

function deny() {
  observe("denied", { refused: 1 })
  return new Response(null, { status: 403 })
}

function signed(request: Request, key: string) {
  if (!key) return null
  if (request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
    const [version, proof, extra] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map(s => s.trim())
    if (version !== workspaceProtocol || !proof || extra !== undefined) return null
    const join = validate(key, proof, ticket)
    if (!join || join.challenge || join.until && join.until <= Date.now()) return null
    return join
  }
  const auth = request.headers.get("Authorization")
  if (request.method !== "POST" || !auth?.startsWith("Bearer ")) return null
  return validate(key, auth.slice(7), control)
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    if (request.method === "GET" && url.pathname === "/health") return Response.json({ ok: true })
    if (url.pathname !== "/v1/workspace" || url.search || (request.body && request.headers.get("Content-Length") !== "0")) return deny()
    const operation = signed(request, env.WORKSPACE_ROOM_KEY)
    if (!operation) return deny()
    const id = env.ROOMS.idFromName(operation.room)
    const headers = new Headers()
    for (const key of ["Upgrade", "Sec-WebSocket-Protocol", "Authorization"]) {
      const value = request.headers.get(key)
      if (value) headers.set(key, value)
    }
    return env.ROOMS.get(id).fetch("https://room.internal/", { method: request.method, headers })
  },
}

export class WorkspaceRoom extends DurableObject<Env> {
  private rosters = new Map<string, { body: string; until: number }>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))
    const restored = ctx.getWebSockets().length
    observe(restored ? "wake" : "start", { restored })
  }

  private check(socket: WebSocket, seat: Seat) {
    const now = Date.now()
    if (seat.grant.until && seat.grant.until <= now) return close(socket, 4001)
    if (seat.pending) {
      if (now - seat.since > 30_000) {
        observe("slow", { closed: 1 })
        return close(socket, 4009)
      }
      if (!seat.dirty) {
        seat.dirty = true
        socket.serializeAttachment(seat)
      }
      return
    }
    seat.pending = crypto.randomUUID()
    seat.since = now
    seat.dirty = false
    socket.serializeAttachment(seat)
    const event: WorkspaceWake = { v: 1, type: "check", challenge: seat.pending }
    socket.send(JSON.stringify(event))
  }

  private notify(topic?: string, except?: WebSocket) {
    let sent = 0
    let coalesced = 0
    for (const socket of this.ctx.getWebSockets(topic)) {
      if (socket === except || socket.readyState !== WebSocket.OPEN) continue
      try {
        const seat = read(socket)
        if (!seat) { close(socket); continue }
        if (except && !seat.grant.presence) continue
        if (seat.pending) coalesced++
        else sent++
        this.check(socket, seat)
      } catch {
        close(socket)
      }
    }
    if (sent || coalesced) observe(except ? "presence" : "invalidate", { sent, coalesced })
  }

  private control(operation: Control) {
    if (operation.op === "invalidate") {
      this.notify(operation.topic)
      if (operation.topic && operation.index) this.notify("index")
      return new Response(null, { status: 204 })
    }
    const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" }
    const cached = this.rosters.get(operation.topic)
    if (cached && cached.until > Date.now()) return new Response(cached.body, { headers })
    let until = Date.now() + 1000
    const people = []
    for (const socket of this.ctx.getWebSockets(operation.topic)) {
      const seat = read(socket)
      if (socket.readyState !== WebSocket.OPEN || !seat?.active || !seat.grant.presence) continue
      if (seat.grant.until && seat.grant.until <= Date.now()) {
        observe("expired", { closed: 1 })
        close(socket, 4001)
        continue
      }
      until = Math.min(until, seat.grant.until ?? until)
      people.push({ viewer: seat.grant.viewer, subject: seat.grant.subject, ...seat.grant.presence })
    }
    const body = JSON.stringify(people)
    if (people.length) this.rosters.set(operation.topic, { body, until })
    else this.rosters.delete(operation.topic)
    observe("roster", { seats: people.length })
    return new Response(body, { headers })
  }

  fetch(request: Request) {
    const grant = signed(request, this.env.WORKSPACE_ROOM_KEY)
    if (!grant || !this.ctx.id.equals(this.env.ROOMS.idFromName(grant.room))) return deny()
    if (grant.op !== "join") return this.control(grant)
    const count = this.ctx.getWebSockets().length
    if (count >= maxSockets || this.ctx.getWebSockets(grant.viewer).length >= maxPerViewer) {
      observe("capacity", { count })
      return new Response(null, { status: 429 })
    }
    const pair = new WebSocketPair()
    const socket = pair[1]
    this.ctx.acceptWebSocket(socket, [grant.topic, grant.viewer])
    const seat: Seat = { v: 1, grant, active: false, dirty: false, since: 0, window: 0, acknowledgements: 0 }
    this.check(socket, seat)
    observe("connected", { count: count + 1, attachmentBytes: new TextEncoder().encode(JSON.stringify(seat)).length })
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": workspaceProtocol } })
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string" || message.length > workspaceFrameLimit) return close(socket, 4002)
    let input: unknown
    try { input = JSON.parse(message) } catch { return close(socket, 4002) }
    const ack = workspaceAck.safeParse(input)
    const seat = read(socket)
    if (!seat || !ack.success) return close(socket, 4002)
    if (Date.now() - seat.window >= 1000) {
      seat.window = Date.now()
      seat.acknowledgements = 0
    }
    if (++seat.acknowledgements > 32) {
      observe("throttled", { closed: 1 })
      return close(socket, 4009)
    }
    const next = validate(this.env.WORKSPACE_ROOM_KEY, ack.data.proof, ticket)
    const old = seat.grant
    if (!next || next.room !== old.room || next.topic !== old.topic || next.subject !== old.subject ||
        next.viewer !== old.viewer || next.audience !== old.audience || next.until && next.until <= Date.now()) {
      observe("denied", { closed: 1 })
      return close(socket, 4001)
    }
    if (seat.pending !== next.challenge) {
      observe("stale", { dropped: 1, activity: Number(!next.challenge) })
      return
    }
    if (seat.pending && (!seat.active || seat.dirty || Date.now() - seat.since > 250)) {
      observe("checked", { elapsedMs: Date.now() - seat.since, joined: Number(!seat.active), missed: Number(seat.dirty) })
    }
    const previous = seat.active ? old.presence : undefined
    seat.active = true
    seat.grant = { ...next, challenge: undefined }
    seat.pending = undefined
    if (seat.dirty) this.check(socket, seat)
    else socket.serializeAttachment(seat)
    const changed = JSON.stringify(previous) !== JSON.stringify(next.presence)
    if (changed || old.until !== next.until) this.rosters.delete(old.topic)
    if (changed) this.notify(old.topic, socket)
  }

  webSocketClose(socket: WebSocket) {
    const seat = read(socket)
    close(socket, 1000)
    if (seat?.active && seat.grant.presence) {
      this.rosters.delete(seat.grant.topic)
      this.notify(seat.grant.topic, socket)
    }
    observe("disconnected", { count: this.ctx.getWebSockets().filter(s => s !== socket).length })
  }

  webSocketError(socket: WebSocket) {
    this.webSocketClose(socket)
  }
}
