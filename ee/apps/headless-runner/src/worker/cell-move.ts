import { createHash, timingSafeEqual } from "node:crypto"
import { z } from "zod"

export const MOVE_MARKER_KEY = "cell-move-v1"
export const MOVE_MAX_BYTES = 64 * 1024 * 1024
export const MOVE_TIMEOUT_MS = 25_000
export const MOVE_RETRY_SECONDS = 2
export const MOVE_HEADERS = {
  auth: "x-openwork-cell-move-auth",
  cell: "x-openwork-cell-move-cell",
  path: "x-openwork-cell-move-path",
  forwarded: "x-openwork-cell-move-forwarded",
  generation: "x-openwork-cell-move-generation",
  digest: "x-openwork-cell-move-digest",
  repeat: "x-openwork-cell-move-repeat",
}

const marker = z.strictObject({
  state: z.enum(["active", "moved"]),
  gen: z.number().int().positive(),
  at: z.number().int().nonnegative(),
  digest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  alarm: z.number().int().positive().nullable(),
})
export type MoveMarker = z.infer<typeof marker>

export function readMoveMarker(value: unknown): MoveMarker | null {
  return value === undefined ? null : marker.parse(value)
}

export type MovePeer = { url: string; token: string }
export type MoveSettings = { token: string | null; peer: MovePeer | null; pull: boolean | "canary" }

const secret = (value: unknown) => (typeof value === "string" && value.length >= 32 ? value : null)

function peerUrl(value: unknown) {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value)
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) return null
    return url.origin
  } catch {
    return null
  }
}

export function moveSettings(env: Record<string, unknown>): MoveSettings {
  const token = secret(env.CELL_TRANSFER_TOKEN)
  const url = peerUrl(env.CELL_MOVE_PEER_URL)
  const peerToken = secret(env.CELL_MOVE_PEER_TOKEN)
  const peer = token && url && peerToken ? { url, token: peerToken } : null
  return { token, peer, pull: env.CELL_MOVE_PULL === "canary" ? "canary" : peer !== null && env.CELL_MOVE_PULL === "1" }
}

const digestOf = (value: string) => createHash("sha256").update(value).digest()

export function bearerMatches(header: string | null, token: string) {
  return timingSafeEqual(digestOf(header ?? ""), digestOf(`Bearer ${token}`))
}

export type MoveAction = "release" | "release-empty" | "reclaim" | "pull" | "claim" | "status"
const CONTROL = /^\/cell-move\/v1\/cells\/([0-9a-f]{64})\/(release|release-empty|reclaim|pull|claim|status)$/

export function moveControl(pathname: string): { id: string; action: MoveAction } | null {
  const match = CONTROL.exec(pathname)
  if (!match) return null
  const action = z.enum(["release", "release-empty", "reclaim", "pull", "claim", "status"]).parse(match[2])
  return { id: match[1], action }
}

export function moveControlMethod(action: MoveAction) {
  return action === "status" ? "GET" : "POST"
}

const FORWARDED_PATH = /^\/(?:v1|internal)\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]*(?:\?[^#\s]*)?$/

export function forwardTarget(headers: Headers): { cell: string; path: string } | null {
  const cell = headers.get(MOVE_HEADERS.cell)
  const path = headers.get(MOVE_HEADERS.path)
  if (!cell || cell.length > 300 || !path || path.length > 4096 || path.includes("//") || !FORWARDED_PATH.test(path)) return null
  return { cell, path }
}

export type MoveStep = "serve" | "forward" | "pull" | "moving"

export function moveStep(current: MoveMarker | null, pull: MoveSettings["pull"], forwarded: boolean): MoveStep {
  if (current?.state === "active") return "serve"
  if (current?.state === "moved" || pull === "canary") return forwarded ? "moving" : "forward"
  return pull ? "pull" : "serve"
}

export function releaseGeneration(current: MoveMarker | null) {
  return current?.state === "moved" ? current.gen : (current?.gen ?? 0) + 1
}

export function acceptsGeneration(current: MoveMarker | null, gen: number) {
  return Number.isSafeInteger(gen) && gen > 0 && gen > (current?.gen ?? 0)
}

export function reclaimed(current: MoveMarker | null, gen: number): MoveMarker | null {
  if (current?.state === "active" && current.gen === gen) return current
  if (current?.state !== "moved" || current.gen !== gen) return null
  return { ...current, state: "active", alarm: null }
}

const MOVE_ONLY = [MOVE_HEADERS.auth, MOVE_HEADERS.cell, MOVE_HEADERS.path, MOVE_HEADERS.forwarded]
const ROUTING_HEADERS = ["host", "content-length", ...MOVE_ONLY]

export function withoutMoveHeaders(headers: Headers) {
  const copy = new Headers(headers)
  for (const name of MOVE_ONLY) copy.delete(name)
  return copy
}

export function peerRequest(request: Request, peer: MovePeer, cell: string, cellHeader: string): Request {
  const headers = new Headers(request.headers)
  for (const name of ROUTING_HEADERS) headers.delete(name)
  headers.delete(cellHeader)
  const url = new URL(request.url)
  headers.set(MOVE_HEADERS.auth, `Bearer ${peer.token}`)
  headers.set(MOVE_HEADERS.cell, cell)
  headers.set(MOVE_HEADERS.path, url.pathname + url.search)
  const body = request.method === "GET" || request.method === "HEAD" ? null : request.body
  const init: RequestInit & { duplex?: "half" } = { method: request.method, headers, body, redirect: "manual", ...(body ? { duplex: "half" } : {}) }
  return new Request(`${peer.url}/cell-move/v1/forward`, init)
}
