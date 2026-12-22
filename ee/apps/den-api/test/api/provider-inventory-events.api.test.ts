import assert from "node:assert/strict"
import { after, test, type TestContext } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { cache } = await import("../../src/cache.js")
const { db } = await import("../../src/db.js")
const { appLogger } = await import("../../src/observability/logger.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Inventory Owner"), "Inventory")
const path = "/v1/inference-providers/inventory/events"
const open = (signal?: AbortSignal) => den.app.request(path, {
  headers: { authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId },
  signal,
})

function mockInitialRead(t: TestContext, read: () => Promise<never>) {
  t.mock.method(cache.inventory, "providerState", async () => {
    t.mock.method(db, "transaction", read, { times: 1 })
    return null
  }, { times: 1 })
}

test("disconnect during the initial revision read releases exactly one stream slot", async (t) => {
  const streams: Response[] = []
  t.after(async () => {
    for (const stream of streams) await stream.body?.cancel()
  })
  for (let i = 0; i < 3; i++) streams.push(await open())
  assert.deepEqual(streams.map((stream) => stream.status), [200, 200, 200])

  const controller = new AbortController()
  const warn = t.mock.method(appLogger, "warn", () => {})
  mockInitialRead(t, () => {
    controller.abort(new Error("connection closed"))
    return new Promise<never>(() => {})
  })
  const cancelled = await open(controller.signal)
  assert.equal(controller.signal.aborted, true)
  assert.equal(cancelled.status, 499)
  assert.equal(cancelled.body, null)
  assert.equal(cancelled.headers.get("cache-control"), "no-store")
  assert.equal(warn.mock.callCount(), 0)

  const replacement = await open()
  streams.push(replacement)
  assert.equal(replacement.status, 200)
  assert.equal(replacement.headers.get("content-type"), "text/event-stream")
  const reader = replacement.body?.getReader()
  assert.ok(reader)
  const first = await reader.read()
  reader.releaseLock()
  assert.match(new TextDecoder().decode(first.value), /^event: inventory\.changed\ndata: \{"revision":"[a-f0-9]{64}"\}\n\n$/)
  const limited = await open()
  if (limited.ok) streams.push(limited)
  assert.equal(limited.status, 429)
  assert.deepEqual(await limited.json(), { error: "inventory_stream_limit" })
})

test("a dependency AbortError is still an outage and logs only the failed step", async (t) => {
  const warn = t.mock.method(appLogger, "warn", () => {})
  mockInitialRead(t, async () => { throw new DOMException("private database detail", "AbortError") })
  const response = await open()
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: "inventory_unavailable" })
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ["provider_inventory_stream_open_failed", { reason: "revision" }],
  ])
})

test("a session revoked after middleware prevents the initial read", async (t) => {
  t.mock.method(cache.inventory, "providerState", async () => ({ revoked: true, generation: "1" }))
  const response = await open()
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: "unauthorized" })
})

test("membership removed after middleware denies the stream without exposing a revision", async (t) => {
  const memberId = normalizeDenTypeId("member", owner.memberId)
  t.after(async () => {
    await db.update(MemberTable).set({ removedAt: null }).where(eq(MemberTable.id, memberId))
  })
  t.mock.method(cache.inventory, "providerState", async () => {
    await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, memberId))
    return null
  })
  const response = await open()
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: "organization_not_found" })
})
