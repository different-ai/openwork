import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { extensionRelease, sha256 } from "@openwork/types/extensions"
import { createServiceMailbox } from "../src/computers/service-mailbox.js"
import {
  computerBinding, computerFunctions, exchangeSchema, isComputerBinding, MAX_COMPUTER_CONTROL_BYTES, scopeKey,
  type ComputerCall, type ComputerReply, type ComputerScope,
} from "../src/computers/service-protocol.js"

const scope: ComputerScope = {
  organizationId: "org_test", extensionId: "fixture-service", digest: "a".repeat(64),
}
const otherOrganization = { ...scope, organizationId: "org_other" }
const otherScopes = [
  otherOrganization,
  { ...scope, extensionId: "other-service" },
  { ...scope, digest: "b".repeat(64) },
]
const token = "a".repeat(64)
const binding = "computer-f83e0143353c458558ccabdc0d0b52fa7d9b9720a5957b1d"
const jobId = "00000000-0000-4000-8000-000000000001"
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const workspaceId = "00000000-0000-4000-8000-000000000002"
const collection = "notes"
const name = "checkAccess"
const properties = { workspaceId: { type: "string" }, collection: { const: collection }, verbose: { type: "boolean" } }
const input = { type: "object", properties, required: ["workspaceId", "collection"], additionalProperties: false }
const fn = { name, input, description: "Check access.", output: { type: "boolean" }, permissions: [], tool: false }
const descriptor = { protocol: "openwork.backend.v1", id: scope.extensionId, revision: "fixture_01", functions: [fn] }

function call(target: ComputerScope, requestId: string): ComputerCall {
  return {
    protocol: "openwork.backend.v1", id: target.extensionId, revision: descriptor.revision, name,
    requestId, input: { workspaceId, collection }, permissions: [],
    actor: {
      organizationId: target.organizationId, installationId: target.extensionId,
      memberId: "member_test", actorId: "member_test", kind: "person",
    },
    workspace: { id: workspaceId, installationRevision: 1, collection, write: false, permissions: ["create"], rows: [] },
  }
}

function fixture(t: TestContext) {
  const mailbox = createServiceMailbox()
  const controller = new AbortController()
  t.after(() => controller.abort())
  function request(target: ComputerScope, body: ComputerCall, signal = controller.signal) {
    const result = mailbox.request(target, body, signal)
    void result.catch(() => {})
    return result
  }
  async function claim(target = scope) {
    const job = await mailbox.exchange(target, undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(2_000)]))
    assert.ok(job)
    assert.match(job.id, uuidV4)
    return job
  }
  function reply(target: ComputerScope, message: ComputerReply) {
    return mailbox.exchange(target, message, controller.signal)
  }
  return { mailbox, request, claim, reply, signal: controller.signal }
}

test("computer bindings use the scoped verifier and reserve only the exact lowercase shape", () => {
  assert.equal(computerBinding(scope.organizationId, scope.extensionId, token), binding)
  assert.notEqual(computerBinding(otherOrganization.organizationId, scope.extensionId, token), binding)
  assert.notEqual(computerBinding(scope.organizationId, "other-service", token), binding)
  assert.notEqual(computerBinding(scope.organizationId, scope.extensionId, "b".repeat(64)), binding)
  assert.equal(isComputerBinding(binding), true)
  for (const value of [undefined, "legacy-provider", binding.slice(0, -1), binding + "a", binding + "\n", "computer-" + "A".repeat(48)]) {
    assert.equal(isComputerBinding(value), false)
  }
  assert.equal(new Set([scope, ...otherScopes].map(scopeKey)).size, 4)
})

test("the exchange accepts polls and exactly one bounded JSON reply variant", () => {
  for (const body of [scope, { ...scope, reply: { id: jobId, result: null } },
    { ...scope, reply: { id: jobId, result: { allowed: true, data: [1, "ok"] } } },
    { ...scope, reply: { id: jobId, error: "unavailable" } }]) {
    assert.deepEqual(exchangeSchema.parse(body), body)
  }
  const maxResult = "é".repeat((MAX_COMPUTER_CONTROL_BYTES - 2) / 2)
  assert.equal(exchangeSchema.safeParse({ ...scope, reply: { id: jobId, result: maxResult } }).success, true)
  let deepResult: unknown = true
  for (let i = 0; i < 64; i++) deepResult = [deepResult]
  for (const patch of [
    { organizationId: "x".repeat(1024) }, { extensionId: "bad/name" }, { digest: "A".repeat(64) },
    { token }, { reply: { id: jobId } }, { reply: { id: jobId, result: undefined } },
    { reply: { id: jobId, result: true, error: "unavailable" } },
    { reply: { id: jobId, error: "internal details" } },
    { reply: { id: jobId.replace("4000", "1000"), result: true } },
    { reply: { id: jobId, result: { nested: [Infinity] } } },
    { reply: { id: jobId, result: maxResult + "a" } },
    { reply: { id: jobId, result: deepResult } },
  ]) assert.equal(exchangeSchema.safeParse({ ...scope, ...patch }).success, false)
})

test("computer functions require a reviewed control-only descriptor and pin the workspace collection", async () => {
  const release = extensionRelease.parse({
    format: 1, id: scope.extensionId, name: "Fixture service", version: "1.0.0",
    permissions: [], requiredPermissions: [], workspacePermissions: ["workspace.read", "workspace.write"],
    backend: { binding, descriptor }, client: { abi: 1, code: "1", sha256: await sha256("1") },
  })
  assert.deepEqual(computerFunctions(release), [{ name, collection, action: "rpc-fixture-service.check-access@1" }])
  for (const invalidFunction of [
    { ...fn, tool: true }, { ...fn, permissions: ["models.generate"] },
    { ...fn, input: { ...input, additionalProperties: true } },
    { ...fn, input: { ...input, required: ["collection"] } },
    { ...fn, input: { ...input, required: ["workspaceId"] } },
    { ...fn, input: { ...input, properties: { ...properties, workspaceId: { type: "integer" } } } },
    { ...fn, input: { ...input, properties: { ...properties, collection: { type: "string" } } } },
    { ...fn, input: { ...input, properties: { ...properties, collection: { const: "../notes" } } } },
  ]) {
    assert.throws(() => computerFunctions({ ...release, backend: { binding, descriptor: { ...descriptor, functions: [invalidFunction] } } }))
  }
  for (const provides of [{ functions: [name] }, { channels: [{ id: "events", control: false }] }]) {
    assert.throws(() => computerFunctions({ ...release, backend: { binding, descriptor, provides } }))
  }
  assert.throws(() => computerFunctions({ ...release, workspacePermissions: ["workspace.read"] }))
})

test("memory exchanges isolate queues and replies by organization, extension and digest", { timeout: 5_000 }, async t => {
  const { request, claim, reply } = fixture(t)
  const requests = [scope, ...otherScopes].map((target, index) => {
    const body = call(target, `req_${index}`)
    return { target, index, body, pending: request(target, body) }
  })
  const claims = await Promise.all(requests.slice().reverse().map(async entry => {
    const job = await claim(entry.target)
    assert.deepEqual(job.call, entry.body)
    return { ...entry, job }
  }))
  const first = claims.find(({ index }) => index === 0)
  assert.ok(first)
  for (const other of otherScopes) await reply(other, { id: first.job.id, result: "wrong scope" })
  for (const { target, index, job } of claims) await reply(target, { id: job.id, result: { index } })
  const results = await Promise.all(requests.map(({ pending }) => pending))
  assert.deepEqual(results, [{ index: 0 }, { index: 1 }, { index: 2 }, { index: 3 }])
})

test("concurrent claims are unique and out-of-order replies correlate by job, not call request ID", { timeout: 5_000 }, async t => {
  const { request, claim, reply } = fixture(t)
  const first = call(scope, "req_shared")
  const second = { ...first, input: { ...first.input, verbose: true } }
  const one = request(scope, first)
  const two = request(scope, second)
  const jobs = await Promise.all([claim(), claim()])
  const firstJob = jobs.find(job => job.call.input.verbose === undefined)
  const secondJob = jobs.find(job => job.call.input.verbose === true)
  assert.ok(firstJob && secondJob)
  assert.notEqual(firstJob.id, secondJob.id)
  await reply(scope, { id: secondJob.id, result: false })
  await reply(scope, { id: secondJob.id, result: "duplicate" })
  await reply(scope, { id: jobId, result: "unknown" })
  await reply(scope, { id: firstJob.id, result: true })
  assert.deepEqual(await Promise.all([one, two]), [true, false])
})

test("cancelled queued and claimed calls are not redelivered and stale replies cannot complete later work", { timeout: 5_000 }, async t => {
  const { request, claim, reply, signal } = fixture(t)
  const queued = new AbortController()
  const waiting = request(scope, call(scope, "req_queued"), AbortSignal.any([signal, queued.signal]))
  queued.abort()
  await assert.rejects(waiting)

  const active = new AbortController()
  const inFlight = request(scope, call(scope, "req_claimed"), AbortSignal.any([signal, active.signal]))
  const old = await claim()
  assert.equal(old.call.requestId, "req_claimed")
  active.abort()
  await assert.rejects(inFlight)

  const pending = request(scope, call(scope, "req_live"))
  await reply(scope, { id: old.id, result: "stale" })
  const job = await claim()
  assert.equal(job.call.requestId, "req_live")
  await reply(scope, { id: job.id, result: "fresh" })
  assert.equal(await pending, "fresh")
})

test("the memory mailbox bounds queued work and oversized calls", { timeout: 5_000 }, async t => {
  const { request, claim, reply } = fixture(t)
  const large = call(scope, "req_large")
  large.input.padding = "x".repeat(MAX_COMPUTER_CONTROL_BYTES * 2)
  await assert.rejects(request(scope, large))

  const capacity = 8
  const pending = Array.from({ length: capacity }, (_, index) => request(scope, call(scope, `req_${index}`)))
  const jobs = await Promise.all(Array.from({ length: capacity }, () => claim()))
  await assert.rejects(request(scope, call(scope, "req_overflow")))
  await Promise.all(jobs.map(job => reply(scope, { id: job.id, result: true })))
  assert.deepEqual(await Promise.all(pending), Array.from({ length: capacity }, () => true))

  const next = request(scope, call(scope, "req_after_capacity"))
  const job = await claim()
  assert.equal(job.call.requestId, "req_after_capacity")
  await reply(scope, { id: job.id, result: true })
  assert.equal(await next, true)
})

test("cancelling an idle host poll leaves future work for the next poll", { timeout: 5_000 }, async t => {
  const { mailbox, request, claim, reply, signal } = fixture(t)
  const host = new AbortController()
  const poll = mailbox.exchange(scope, undefined, AbortSignal.any([signal, host.signal]))
  host.abort()
  assert.equal(await poll, null)
  const pending = request(scope, call(scope, "req_after_poll"))
  const job = await claim()
  assert.equal(job.call.requestId, "req_after_poll")
  await reply(scope, { id: job.id, result: true })
  assert.equal(await pending, true)
})

test("an unavailable reply rejects only its matching request", { timeout: 5_000 }, async t => {
  const { request, claim, reply } = fixture(t)
  const failed = request(scope, call(scope, "req_failed"))
  const job = await claim()
  const pending = request(scope, call(scope, "req_live"))
  await reply(scope, { id: job.id, error: "unavailable" })
  await assert.rejects(failed)
  const next = await claim()
  assert.equal(next.call.requestId, "req_live")
  await reply(scope, { id: next.id, result: null })
  assert.equal(await pending, null)
})

test("idle polls end and unclaimed requests expire without later delivery", { timeout: 20_000 }, async t => {
  const { mailbox, request, claim, reply, signal } = fixture(t)
  const abandoned = request(scope, call(scope, "req_expired"))
  const [idle] = await Promise.all([
    mailbox.exchange(otherOrganization, undefined, signal),
    assert.rejects(abandoned),
  ])
  assert.equal(idle, null)
  const pending = request(scope, call(scope, "req_after_expiry"))
  const job = await claim()
  assert.equal(job.call.requestId, "req_after_expiry")
  await reply(scope, { id: job.id, result: true })
  assert.equal(await pending, true)
})
