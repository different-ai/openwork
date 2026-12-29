import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { chatExchange, clientExchange, hostExchange, RelayError, type RelayState } from "../src/computers/terminal-relay.js"
import { MAX_CHAT_JOBS } from "../src/computers/terminal-schema.js"

const code = "0123456789abcdef0123456789abcdef"
const host = { code, ack: 0 }
const viewer = { computerId: createDenTypeId("remoteDevice"), code, after: 0 }
const sourceId = createDenTypeId("remoteDevice")
const otherSourceId = createDenTypeId("remoteDevice")
const grantId = "10000000-0000-4000-8000-000000000001"
const otherGrantId = "10000000-0000-4000-8000-000000000002"
const id = "20000000-0000-4000-8000-000000000001"
const chat = { sourceId, grantId }
const chatHost = { ...host, chat }
const target = { computerId: viewer.computerId, grantId, id }
const run = { ...target, action: "run", command: "printf chat-only", workdir: "/workspace", timeoutMs: 1_000 } as const
const poll = { ...target, action: "poll" } as const
const cancel = { ...target, action: "cancel" } as const
const result = { id, output: "chat-only result", truncated: true, exitCode: 7 }
const done = { state: "done", output: result.output, truncated: true, exitCode: 7 }

function start(): RelayState {
  const { state } = hostExchange(null, chatHost, 0)
  assert.ok(state)
  return state
}

test("long jobs and stateful shells require a matching capable host and cannot be changed after submission", () => {
  const extended = { ...host, chat: { ...chat, extended: true as const } }
  const long = { ...run, timeoutMs: 600_000 }
  const session = { ...run, workdir: undefined, session: { key: "a".repeat(64), action: "start" as const } }
  for (const job of [long, session, { ...run, workdir: undefined, fileTask: "edit" as const }]) {
    assert.throws(() => chatExchange(start(), sourceId, job, 2), RelayError)
    const state = hostExchange(null, extended, 0).state
    const queued = chatExchange(state, sourceId, job, 2)
    assert.throws(() => hostExchange(queued.state, chatHost, 3), RelayError)
    assert.throws(() => chatExchange(queued.state, sourceId, run, 3), RelayError)
    const offer = hostExchange(queued.state, extended, 4).response.chatJob
    assert.equal(offer?.expiresAt, 2 + job.timeoutMs)
  }
})

test("a live terminal and an attached viewer do not opt in to chat commands", () => {
  const shared = hostExchange(null, host, 0)
  const opened = clientExchange(shared.state, { ...viewer, action: "open" }, 1)
  assert.throws(() => chatExchange(opened.state, sourceId, run, 2), RelayError)

  const optedIn = hostExchange(opened.state, chatHost, 3)
  const queued = chatExchange(optedIn.state, sourceId, run, 4)
  assert.deepEqual(queued.response, { state: "running" })
  assert.equal(hostExchange(queued.state, chatHost, 5).response.chatJob?.id, id)

  const optedOut = hostExchange(queued.state, host, 5)
  assert.deepEqual(optedOut.response, { attached: true, commands: [{ seq: 1, type: "open" }] })
  assert.throws(() => chatExchange(optedOut.state, sourceId, run, 6), { status: 410 })
  assert.throws(() => hostExchange(optedOut.state, chatHost, 6), { status: 410 })
})

test("only the opted-in source and current grant can operate on a chat job", () => {
  const shared = start()
  assert.throws(() => chatExchange(shared, otherSourceId, run, 1), RelayError)
  assert.throws(() => chatExchange(shared, sourceId, { ...run, grantId: otherGrantId }, 1), RelayError)

  const queued = chatExchange(shared, sourceId, run, 2)
  assert.throws(() => chatExchange(queued.state, otherSourceId, cancel, 3), RelayError)
  const offered = hostExchange(queued.state, chatHost, 4)
  assert.equal(offered.response.chatJob?.id, id)
  const completed = hostExchange(offered.state, { ...host, chat: { ...chat, result } }, 5)
  assert.throws(() => chatExchange(completed.state, otherSourceId, poll, 6), RelayError)
  assert.throws(() => chatExchange(completed.state, sourceId, { ...poll, grantId: otherGrantId }, 6), RelayError)
  assert.deepEqual(chatExchange(completed.state, sourceId, poll, 6).response, done)

  const rotated = hostExchange(completed.state, { ...host, chat: { sourceId: otherSourceId, grantId: otherGrantId } }, 7)
  assert.equal(rotated.response.chatJob ?? null, null)
  assert.throws(() => chatExchange(rotated.state, sourceId, poll, 8), RelayError)
  assert.throws(() => chatExchange(rotated.state, otherSourceId, poll, 8), RelayError)
  assert.throws(() => hostExchange(rotated.state, chatHost, 8), { status: 410 })
  assert.throws(() => hostExchange(rotated.state, { ...host, chat: { sourceId, grantId: otherGrantId } }, 8), { status: 403 })
})

test("two computers can reuse a job ID without sharing commands or results", () => {
  const secondHost = { code: "fedcba9876543210fedcba9876543210", ack: 0, chat: { sourceId, grantId: otherGrantId } }
  const secondTarget = { computerId: createDenTypeId("remoteDevice"), grantId: otherGrantId, id }
  const secondShare = hostExchange(null, secondHost, 0)
  const first = chatExchange(start(), sourceId, run, 1)
  const second = chatExchange(secondShare.state, sourceId, { ...run, ...secondTarget, command: "printf second" }, 1)
  const firstDelivery = hostExchange(first.state, chatHost, 2)
  const secondDelivery = hostExchange(second.state, secondHost, 2)
  assert.equal(firstDelivery.response.chatJob?.command, run.command)
  assert.equal(secondDelivery.response.chatJob?.command, "printf second")
  assert.equal(firstDelivery.response.attached, false)
  assert.equal(secondDelivery.response.attached, false)

  const completed = hostExchange(firstDelivery.state, { ...host, chat: { ...chat, result } }, 3)
  assert.deepEqual(chatExchange(completed.state, sourceId, poll, 4).response, done)
  assert.deepEqual(chatExchange(secondDelivery.state, sourceId, { ...secondTarget, action: "poll" }, 4).response, { state: "running" })
})

test("interactive relay traffic and chat jobs use separate command and output channels", () => {
  const opened = clientExchange(start(), { ...viewer, action: "open", cols: 80, rows: 24 }, 1)
  const typed = clientExchange(opened.state, { ...viewer, action: "input", data: "viewer-only input" }, 2)
  const queued = chatExchange(typed.state, sourceId, run, 3)
  const offered = hostExchange(queued.state, chatHost, 4)
  assert.equal(offered.response.attached, true)
  assert.deepEqual(offered.response.commands, [
    { seq: 1, type: "open", cols: 80, rows: 24 },
    { seq: 2, type: "input", data: "viewer-only input" },
  ])
  const job = offered.response.chatJob
  assert.ok(job)
  assert.deepEqual(job, { id, sourceId, grantId, command: run.command, workdir: run.workdir, timeoutMs: run.timeoutMs, expiresAt: job.expiresAt })
  assert.ok(Number.isFinite(job.expiresAt) && job.expiresAt > 4)
  assert.deepEqual(clientExchange(offered.state, viewer, 4).response, { output: [], attached: true })

  const output = { seq: 1, data: "viewer-only output" }
  const completed = hostExchange(offered.state, { ...host, ack: 2, output, chat: { ...chat, result } }, 5)
  assert.deepEqual(completed.response.commands, [])
  assert.deepEqual(clientExchange(completed.state, viewer, 6).response, { output: [output], attached: true })
  assert.deepEqual(clientExchange(completed.state, { ...viewer, after: 1 }, 6).response, { output: [], attached: true })
  assert.deepEqual(chatExchange(completed.state, sourceId, poll, 6).response, done)
})

test("retrying a job ID or its result cannot enqueue another job or replace the first result", () => {
  const queued = chatExchange(start(), sourceId, run, 1)
  assert.equal(queued.activity, "chat_run")
  const duplicate = chatExchange(queued.state, sourceId, run, 2)
  assert.deepEqual(duplicate.response, { state: "running" })
  assert.equal(duplicate.activity, undefined)
  assert.throws(() => chatExchange(duplicate.state, sourceId, { ...run, command: "printf changed" }, 2), { status: 409 })
  const offered = hostExchange(duplicate.state, chatHost, 3)
  assert.equal(offered.response.chatJob?.id, id)
  assert.deepEqual(hostExchange(offered.state, chatHost, 4).response.chatJob, offered.response.chatJob)
  const completed = hostExchange(offered.state, { ...host, chat: { ...chat, result } }, 4)
  assert.equal(completed.response.chatJob ?? null, null)

  const repeated = hostExchange(completed.state, {
    ...host,
    chat: { ...chat, result: { ...result, output: "different output", truncated: false, exitCode: 0 } },
  }, 5)
  const retried = chatExchange(repeated.state, sourceId, run, 6)
  assert.deepEqual(retried.response, done)
  assert.equal(retried.activity, undefined)
  assert.equal(hostExchange(retried.state, chatHost, 7).response.chatJob ?? null, null)

  const nextId = randomUUID()
  const next = chatExchange(retried.state, sourceId, { ...run, id: nextId }, 8)
  assert.deepEqual(chatExchange(next.state, sourceId, poll, 9).response, done)
  const nextOffer = hostExchange(next.state, chatHost, 9)
  const nextResult = { ...result, id: nextId }
  const nextDone = hostExchange(nextOffer.state, { ...host, chat: { ...chat, result: nextResult } }, 10)
  const olderResult = hostExchange(nextDone.state, { ...host, chat: { ...chat, result } }, 11)
  assert.throws(() => chatExchange(olderResult.state, sourceId, run, 12), { status: 409 })
  assert.equal(olderResult.response.chatJob, null)
  assert.deepEqual(chatExchange(olderResult.state, sourceId, { ...poll, id: nextId }, 12).response, done)
})

test("a host cannot submit a result before the relay offered a matching job", () => {
  const report = { ...host, chat: { ...chat, result } }
  assert.throws(() => hostExchange(null, report, 1), { status: 409 })
  assert.throws(() => hostExchange(start(), report, 1), { status: 409 })

  const queued = chatExchange(start(), sourceId, run, 1)
  assert.throws(() => hostExchange(queued.state, report, 2), { status: 409 })
  assert.throws(() => hostExchange(queued.state, { ...chatHost, code: "f".repeat(32) }, 2), { status: 403 })
  const offered = hostExchange(queued.state, chatHost, 2)
  assert.throws(() => hostExchange(offered.state, { ...report, chat: { ...chat, result: { ...result, id: randomUUID() } } }, 3), { status: 409 })
  assert.deepEqual(hostExchange(offered.state, chatHost, 3).response, offered.response)
})

test("cancellation prevents pickup and discards a late result after pickup", () => {
  const queued = chatExchange(start(), sourceId, run, 1)
  const offered = hostExchange(queued.state, chatHost, 2)
  assert.equal(offered.response.chatJob?.id, id)

  for (const state of [queued.state, offered.state]) {
    const cancelled = chatExchange(state, sourceId, cancel, 3)
    assert.deepEqual(cancelled.response, { state: "cancelled" })
    assert.equal(cancelled.activity, "chat_cancel")
    const hostPoll = hostExchange(cancelled.state, chatHost, 4)
    assert.equal(hostPoll.response.chatJob ?? null, null)
    const late = hostExchange(hostPoll.state, { ...host, chat: { ...chat, result } }, 5)
    const polled = chatExchange(late.state, sourceId, poll, 6)
    assert.deepEqual(polled.response, { state: "cancelled" })
    const retry = chatExchange(polled.state, sourceId, cancel, 7)
    assert.deepEqual(retry.response, { state: "cancelled" })
    assert.equal(retry.activity, undefined)
  }
})

test("cancellation before dispatch stays effective while a different job runs", () => {
  const otherId = randomUUID()
  const queued = chatExchange(start(), sourceId, { ...run, id: otherId }, 1)
  const cancelled = chatExchange(queued.state, sourceId, cancel, 2)
  const delayed = chatExchange(cancelled.state, sourceId, run, 3)
  assert.deepEqual(delayed.response, { state: "cancelled" })
  assert.equal(delayed.activity, undefined)
  const offered = hostExchange(delayed.state, chatHost, 4)
  assert.equal(offered.response.chatJob?.id, otherId)
  assert.deepEqual(chatExchange(offered.state, sourceId, poll, 5).response, { state: "cancelled" })
})

test("job deadlines are fixed and neither polling nor cancellation renews the host lease", () => {
  const queued = chatExchange(start(), sourceId, run, 1)
  const offered = hostExchange(queued.state, chatHost, 2)
  assert.ok(offered.state)
  assert.equal(offered.response.chatJob?.expiresAt, 1_001)
  const timedOut = hostExchange(offered.state, { ...host, chat: { ...chat, result } }, 1_001)
  assert.ok(timedOut.state)
  assert.equal(timedOut.response.chatJob, null)
  const retried = chatExchange(timedOut.state, sourceId, run, 1_002)
  assert.deepEqual(retried.response, { state: "cancelled" })

  const nextId = randomUUID()
  const next = chatExchange(retried.state, sourceId, { ...run, id: nextId, timeoutMs: 120_000 }, 1_003)
  const nearExpiry = timedOut.state.expiresAt - 1
  const polled = chatExchange(next.state, sourceId, { ...poll, id: nextId }, nearExpiry)
  assert.equal(polled.state.expiresAt, timedOut.state.expiresAt)
  const cancelled = chatExchange(polled.state, sourceId, { ...cancel, id: nextId }, nearExpiry)
  assert.equal(cancelled.state.expiresAt, timedOut.state.expiresAt)
  assert.throws(() => chatExchange(cancelled.state, sourceId, poll, nearExpiry + 1), { status: 410 })
  assert.throws(() => hostExchange(cancelled.state, { ...chatHost, renew: true }, nearExpiry + 1), { status: 410 })
})

test("a background job outlives the old deadline only while its source keeps polling", () => {
  const extended = { ...host, chat: { ...chat, extended: true as const } }
  const grant = hostExchange(null, extended, 0).state
  let state = chatExchange(grant, sourceId, { ...run, timeoutMs: 2_147_483_647 }, 1).state
  for (let now = 1_000; now <= 720_000; now += 1_000) {
    const offered = hostExchange(state, extended, now)
    assert.ok(offered.state)
    assert.equal(offered.response.chatJob?.id, id)
    state = offered.state
    if (now % 30_000 === 0) state = chatExchange(state, sourceId, poll, now).state
  }
  for (let now = 721_000; now < 780_000; now += 1_000) {
    const renewed = hostExchange(state, extended, now)
    assert.ok(renewed.state)
    state = renewed.state
  }
  assert.equal(hostExchange(state, extended, 780_000).response.chatJob, null)
})

test("extended grants continue beyond 256 requests and preserve cancellation history", () => {
  const extended = { ...host, chat: { ...chat, extended: true as const } }
  const grant = hostExchange(null, extended, 0).state
  let state = chatExchange(grant, sourceId, cancel, 1).state
  for (let index = 0; index < 300; index++) {
    state = chatExchange(state, sourceId, { ...cancel, id: randomUUID() }, 2).state
  }
  assert.equal(chatExchange(state, sourceId, run, 3).response.state, "cancelled")
  const next = chatExchange(state, sourceId, { ...run, id: randomUUID() }, 4)
  assert.equal(next.response.state, "running")
})

test("bounded job history reserves room to cancel the current job", () => {
  let state = start()
  for (let index = 1; index < MAX_CHAT_JOBS; index++) {
    state = chatExchange(state, sourceId, { ...cancel, id: randomUUID() }, 1).state
  }
  const queued = chatExchange(state, sourceId, run, 2)
  assert.throws(() => chatExchange(queued.state, sourceId, { ...cancel, id: randomUUID() }, 3), { status: 429 })
  const cancelled = chatExchange(queued.state, sourceId, cancel, 3)
  assert.deepEqual(cancelled.response, { state: "cancelled" })
  assert.deepEqual(chatExchange(cancelled.state, sourceId, run, 4).response, { state: "cancelled" })
  assert.throws(() => chatExchange(cancelled.state, sourceId, { ...run, id: randomUUID() }, 4), { status: 429 })
})

test("stopping or expiring the terminal lease revokes chat work", () => {
  const shared = start()
  const queued = chatExchange(shared, sourceId, run, 1)
  assert.throws(() => chatExchange(queued.state, sourceId, poll, shared.expiresAt), RelayError)
  const fresh = hostExchange(queued.state, { ...host, chat: { sourceId, grantId: otherGrantId } }, shared.expiresAt)
  assert.equal(fresh.response.chatJob ?? null, null)
  assert.throws(() => chatExchange(fresh.state, sourceId, poll, shared.expiresAt + 1), RelayError)

  const stopped = hostExchange(queued.state, { ...chatHost, stop: true }, 2)
  assert.equal(stopped.state, null)
  assert.equal(stopped.response.chatJob ?? null, null)
  assert.throws(() => chatExchange(stopped.state, sourceId, poll, 3), RelayError)
})
