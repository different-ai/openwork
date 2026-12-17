import assert from "node:assert/strict"
import test from "node:test"
import {
  MOVE_HEADERS, acceptsGeneration, bearerMatches, forwardTarget, moveControl, moveSettings, moveStep, peerRequest, readMoveMarker, reclaimed,
  releaseGeneration, withoutMoveHeaders, type MoveMarker,
} from "../src/worker/cell-move.js"

const token = "t".repeat(32)
const peerToken = "p".repeat(32)
const moved: MoveMarker = { state: "moved", gen: 2, at: 1, digest: "a".repeat(64), alarm: 5_000 }
const active: MoveMarker = { state: "active", gen: 2, at: 1, digest: null, alarm: null }

test("moving cells stays off without a transfer token, and pulling needs a complete peer", () => {
  assert.deepEqual(moveSettings({}), { token: null, peer: null, pull: false })
  assert.deepEqual(moveSettings({ CELL_TRANSFER_TOKEN: "short", CELL_MOVE_PULL: "1" }), { token: null, peer: null, pull: false })
  assert.deepEqual(moveSettings({ CELL_TRANSFER_TOKEN: token, CELL_MOVE_PULL: "1" }), { token, peer: null, pull: false })
  assert.equal(moveSettings({ CELL_TRANSFER_TOKEN: token, CELL_MOVE_PEER_URL: "http://user:pw@celld:8080", CELL_MOVE_PEER_TOKEN: peerToken }).peer, null)
  assert.deepEqual(moveSettings({ CELL_TRANSFER_TOKEN: token, CELL_MOVE_PEER_URL: "http://headless-cells:8080/", CELL_MOVE_PEER_TOKEN: peerToken, CELL_MOVE_PULL: "1" }), {
    token, peer: { url: "http://headless-cells:8080", token: peerToken }, pull: true,
  })
})

test("a cell serves, forwards or takes itself over depending on its marker and the host's role", () => {
  assert.equal(moveStep(null, false, false), "serve")
  assert.equal(moveStep(null, true, false), "pull")
  assert.equal(moveStep(active, true, false), "serve")
  assert.equal(moveStep(moved, false, false), "forward")
  assert.equal(moveStep(moved, false, true), "moving")
  assert.equal(moveStep(moved, true, true), "moving")
  assert.equal(moveStep(moved, true, false), "forward")
  const mode = moveSettings({ CELL_MOVE_PULL: "canary" }).pull
  assert.equal(mode, "canary")
  assert.equal(moveStep(null, mode, false), "forward")
  assert.equal(moveStep(null, mode, true), "moving")
  assert.equal(moveStep(active, mode, false), "serve")
})

test("generations only move forward", () => {
  assert.equal(releaseGeneration(null), 1)
  assert.equal(releaseGeneration(active), 3)
  assert.equal(releaseGeneration(moved), 2)
  assert.equal(acceptsGeneration(null, 1), true)
  assert.equal(acceptsGeneration(moved, 2), false)
  assert.equal(acceptsGeneration(moved, 3), true)
  assert.equal(acceptsGeneration(null, Number.NaN), false)
  assert.deepEqual(reclaimed(moved, 2), { ...moved, state: "active", alarm: null })
  assert.equal(reclaimed(moved, 3), null)
  assert.equal(reclaimed(active, 2), active)
  assert.equal(reclaimed(null, 1), null)
})

test("markers are validated", () => {
  assert.equal(readMoveMarker(undefined), null)
  assert.deepEqual(readMoveMarker(moved), moved)
  assert.throws(() => readMoveMarker({ ...moved, gen: 0 }))
  assert.throws(() => readMoveMarker({ ...moved, extra: true }))
})

test("control and forward routes accept only their exact shapes", () => {
  const id = "f".repeat(64)
  assert.deepEqual(moveControl(`/cell-move/v1/cells/${id}/release`), { id, action: "release" })
  assert.equal(moveControl(`/cell-move/v1/cells/${id.toUpperCase()}/release`), null)
  assert.equal(moveControl(`/cell-move/v1/cells/${id}/delete`), null)
  const headers = (cell: string, path: string) => new Headers({ [MOVE_HEADERS.cell]: cell, [MOVE_HEADERS.path]: path })
  assert.deepEqual(forwardTarget(headers("owner:wb:abc", "/v1/sessions?owner=wb%3Aabc")), { cell: "owner:wb:abc", path: "/v1/sessions?owner=wb%3Aabc" })
  assert.deepEqual(forwardTarget(headers("session:hs_c_1", "/internal/memory")), { cell: "session:hs_c_1", path: "/internal/memory" })
  for (const path of ["/cell-move/v1/forward", "//evil.example/v1", "/v1//x", "https://evil.example/v1/sessions", "/health"]) {
    assert.equal(forwardTarget(headers("owner:x", path)), null, path)
  }
})

test("a forwarded request keeps the caller's token and body but none of the routing headers", async () => {
  const request = new Request("http://runner.internal/v1/sessions/hs_abc/turns?x=1", {
    method: "POST",
    headers: { authorization: "Bearer runner", "x-openwork-headless-cell": "session:hs_abc", [MOVE_HEADERS.forwarded]: "1", "content-type": "application/json" },
    body: JSON.stringify({ prompt: "hi" }),
  })
  const sent = peerRequest(request, { url: "http://workerd:8080", token: peerToken }, "session:hs_abc", "x-openwork-headless-cell")
  assert.equal(sent.url, "http://workerd:8080/cell-move/v1/forward")
  assert.equal(sent.headers.get("authorization"), "Bearer runner")
  assert.equal(sent.headers.get(MOVE_HEADERS.auth), `Bearer ${peerToken}`)
  assert.equal(sent.headers.get(MOVE_HEADERS.path), "/v1/sessions/hs_abc/turns?x=1")
  assert.equal(sent.headers.get(MOVE_HEADERS.cell), "session:hs_abc")
  assert.equal(sent.headers.get(MOVE_HEADERS.forwarded), null)
  assert.equal(sent.headers.get("x-openwork-headless-cell"), null)
  assert.deepEqual(await sent.json(), { prompt: "hi" })
  const cleaned = withoutMoveHeaders(new Headers({ [MOVE_HEADERS.forwarded]: "1", [MOVE_HEADERS.auth]: "x", authorization: "Bearer runner" }))
  assert.deepEqual([...cleaned.keys()], ["authorization"])
})

test("bearer comparison is exact", () => {
  assert.equal(bearerMatches(`Bearer ${token}`, token), true)
  assert.equal(bearerMatches(`Bearer ${token}x`, token), false)
  assert.equal(bearerMatches(null, token), false)
})
