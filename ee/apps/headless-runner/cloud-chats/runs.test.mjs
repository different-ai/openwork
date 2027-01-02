import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createRunStore } from "./runs.mjs"
import { drainQueuedTurns } from "./turn-queue.mjs"

const owner = "org_fixture:user_fixture"
const conversation = {
  id: "conv_fixture", organizationId: "org_fixture", createdBy: "user_fixture", projectId: null,
  runtimeHome: "workerd", nativeSessionId: "ses_fixture", visibility: "private",
}
const sessionId = conversation.nativeSessionId
const messageId = "msg_fixture"
const prompt = "private fixture prompt 🧩"
const binding = { computerId: "laptop", label: "Laptop", revision: "r1", folder: "/shared" }
const input = { conversation, messageId, prompt, binding }

function fixture(initialRecords) {
  let records = new Map(initialRecords)
  let tail = Promise.resolve()
  const storage = {
    get: async key => structuredClone(records.get(key)),
    transaction(action) {
      const result = tail.then(async () => {
        const pending = new Map(records)
        const tx = {
          get: async key => structuredClone(pending.get(key)),
          put: async (key, value) => { pending.set(key, structuredClone(value)) },
          delete: async key => pending.delete(key),
          list: async ({ prefix, reverse, limit }) => {
            const keys = [...pending.keys()].filter(key => key.startsWith(prefix)).sort()
            if (reverse) keys.reverse()
            return new Map(keys.slice(0, limit).map(key => [key, structuredClone(pending.get(key))]))
          },
        }
        const value = await action(tx)
        records = pending
        return value
      })
      tail = result.catch(() => {})
      return result
    },
  }
  const open = (actor = owner) => createRunStore(storage, actor)
  return { store: open(), open, records: () => structuredClone(records) }
}

test("only one concurrent admission wins; persisted receipt preserves the original binding after reopen", async () => {
  const { store, open, records } = fixture()
  const results = await Promise.all([store.admit(input), open().admit(input), open().admit(input)])
  assert.equal(results.filter(result => !result.duplicate).length, 1)
  const { run } = results.find(result => !result.duplicate)
  assert.match(run.id, /^run_[a-f0-9-]+$/)
  assert.ok(Number.isSafeInteger(run.createdAt))
  assert.deepEqual(run, {
    id: run.id, conversationId: conversation.id, sessionId, messageId, requestedBy: "user_fixture",
    computerId: "laptop", computerLabel: "Laptop", bindingRevision: "r1", folder: "/shared",
    status: "queued", createdAt: run.createdAt,
  })
  for (const result of results) assert.deepEqual(result.run, run)
  const retry = await open().admit({ ...input, binding: { computerId: "studio", label: "Studio", revision: "r2", folder: "/other" } })
  assert.deepEqual(retry, { run, duplicate: true })
  assert.deepEqual(await open().get(sessionId, messageId), run)
  assert.deepEqual(await open().list(sessionId), { runs: [run] })
  const persisted = JSON.stringify([...records()])
  assert.ok(!persisted.includes(prompt))
  assert.ok(!persisted.includes("private fixture"))
  assert.ok(!persisted.includes("Studio"))
  assert.match(persisted, /"hash":"[a-f0-9]{64}"/)
  assert.ok(!Object.hasOwn(run, "hash"))
})

test("Persistent receipts pin the variant across replay and distinguish accepted work from unclaimed queue items", async () => {
  const { store, open } = fixture()
  const variant = "ow_persist_" + "1".repeat(24)
  const turn = { ...input, modelId: "gwm_fixture", modelVariant: variant, delivery: "steer" }
  assert.equal(await store.activePersistent(sessionId), false)
  await assert.rejects(store.admit({ ...turn, modelId: undefined }), { status: 400 })
  await assert.rejects(store.admit({ ...turn, modelVariant: "persistent" }), { status: 400 })
  const payload = { text: prompt, model: { id: turn.modelId, variant } }
  const admitted = await store.admit({ ...turn, pendingPayload: payload, queueOnly: true })
  assert.deepEqual(admitted.receipt, { messageId, queued: true, position: 1 })
  assert.deepEqual((await open().admit(turn)).receipt, admitted.receipt)
  assert.equal((await open().queue(sessionId))[0].pending.delivery, "queue")
  for (const modelVariant of [undefined, "ow_persist_" + "2".repeat(24)]) {
    await assert.rejects(open().admit({ ...turn, modelVariant }), { code: "cloud_run_message_conflict" })
  }
  assert.equal(await open().activePersistent(sessionId), false)
  assert.ok(await open().beginDispatch(sessionId, messageId))
  assert.equal(await open().activePersistent(sessionId), true)
  assert.equal(await open().beginDispatch(sessionId, messageId), false)
  await open().transition(sessionId, messageId, "cancelled")
  assert.equal(await open().activePersistent(sessionId), false)
})

test("text-only receipts keep their legacy digest", async () => {
  const { store, open, records } = fixture()
  const { run } = await store.admit(input)
  const key = `cloud-chat:run:${owner}:${sessionId}:message:${messageId}`
  const legacyHash = createHash("sha256").update(JSON.stringify([key, prompt])).digest("hex")
  assert.equal(records().get(key).hash, legacyHash)
  assert.deepEqual(await open().admit(input), { run, duplicate: true })
  await assert.rejects(open().admit({ ...input, agent: "build" }), { status: 409, code: "cloud_run_message_conflict" })
  await assert.rejects(open().admit({ ...input, modelId: "gwm_fixture" }), { status: 409, code: "cloud_run_message_conflict" })
})

test("model-free file, agent and prompt context receipts keep their historical digest", async () => {
  const { store, open, records } = fixture()
  const file = { name: "notes.txt", mime: "text/plain", data: "YWJj" }
  const turn = { ...input, files: [file], agent: "plan", promptContext: "fixture context" }
  const { run } = await store.admit(turn)
  const key = `cloud-chat:run:${owner}:${sessionId}:message:${messageId}`
  const digest = payload => createHash("sha256").update(JSON.stringify(payload)).digest("hex")
  const contextKey = digest([key, turn.promptContext])
  const fileHash = digest([file.name, file.mime, file.data])
  assert.equal(records().get(key).hash, digest([contextKey, prompt, [fileHash], turn.agent]))
  assert.ok(!Object.hasOwn(run, "modelId"))
  assert.deepEqual(await open().admit(turn), { run, duplicate: true })
})

test("an explicit model is immutable across status transitions and message replays", async () => {
  const { store, open } = fixture()
  const first = { ...input, modelId: "gwm_fixture_a" }
  const second = { ...input, messageId: "msg_second", agent: "plan", modelId: "gwm_fixture_b" }
  for (const turn of [first, second]) {
    const { run, duplicate } = await store.admit(turn)
    assert.equal(duplicate, false)
    assert.equal(run.modelId, turn.modelId)
    assert.deepEqual(await open().admit(turn), { run, duplicate: true })
    for (const modelId of [undefined, "gwm_fixture_other"]) {
      await assert.rejects(open().admit({ ...turn, modelId }), { status: 409, code: "cloud_run_message_conflict" })
    }
    const completed = { ...run, status: "completed" }
    assert.deepEqual(await open().transition(sessionId, turn.messageId, "completed"), completed)
    assert.deepEqual(await open().admit(turn), { run: completed, duplicate: true })
  }
  assert.deepEqual((await open().list(sessionId)).runs.map(run => run.modelId), [second.modelId, first.modelId])
})

test("invalid explicit models are rejected before creating a receipt", async () => {
  const { store } = fixture()
  for (const modelId of [null, {}, 5, "", " "]) {
    await assert.rejects(store.admit({ ...input, modelId }), { status: 400 })
  }
  assert.equal(await store.get(sessionId, messageId), null)
})

test("file and agent retries preserve the original receipt but reject changed payloads", async () => {
  const { store, open, records } = fixture()
  const first = { name: "notes.txt", mime: "text/plain", data: "cHJpdmF0ZSBhdHRhY2htZW50" }
  const second = { name: "table.csv", mime: "text/csv", data: "YSxiCg==" }
  const turn = { ...input, files: [first, second], agent: "plan" }
  const { run, duplicate } = await store.admit(turn)
  assert.equal(duplicate, false)
  const retry = await open().admit({
    ...turn,
    files: [{ data: first.data, mime: first.mime, name: first.name }, second],
    binding: { computerId: "studio", label: "Studio", revision: "r2", folder: "/other" },
  })
  assert.deepEqual(retry, { run, duplicate: true })

  for (const changes of [
    { files: [{ ...first, data: "bmV3" }, second] },
    { files: [{ ...first, name: "renamed.txt" }, second] },
    { files: [{ ...first, path: "docs/notes.txt" }, second] },
    { files: [{ ...first, mime: "text/markdown" }, second] },
    { files: [second, first] },
    { files: undefined },
    { agent: "build" },
    { agent: undefined },
  ]) {
    await assert.rejects(open().admit({ ...turn, ...changes }), { status: 409, code: "cloud_run_message_conflict" })
  }
  const persisted = JSON.stringify([...records()])
  for (const file of turn.files) {
    for (const value of Object.values(file)) assert.ok(!persisted.includes(value))
  }
  assert.ok(!Object.hasOwn(run, "agent"))
  assert.deepEqual(await open().get(sessionId, messageId), run)
})

test("a folder file retry must keep the same path", async () => {
  const { store, open } = fixture()
  const file = { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" }
  const turn = { ...input, files: [file] }
  const { run } = await store.admit(turn)
  assert.deepEqual(await open().admit({ ...turn, files: [{ ...file }] }), { run, duplicate: true })
  for (const path of ["site/style.css", undefined]) {
    await assert.rejects(open().admit({ ...turn, files: [{ ...file, path }] }), { status: 409, code: "cloud_run_message_conflict" })
  }
})

test("a reused message ID rejects changed text, including whitespace and distinct lone surrogates", async () => {
  const { store } = fixture()
  await store.admit(input)
  await assert.rejects(store.admit({ ...input, prompt: `${prompt} ` }), { status: 409, code: "cloud_run_message_conflict" })
  const malformed = { ...input, messageId: "msg_surrogate", prompt: "\ud800" }
  await store.admit(malformed)
  await assert.rejects(store.admit({ ...malformed, prompt: "\ud801" }), { status: 409 })
})

test("identical session and message IDs do not share receipts across owners or conversations", async () => {
  const { store, open } = fixture()
  const { run } = await store.admit(input)
  for (const [org, user] of [["org_fixture", "user_other"], ["org_other", "user_fixture"]]) {
    const other = open(`${org}:${user}`)
    assert.equal(await other.get(sessionId, messageId), null)
    assert.equal(await other.active(sessionId), null)
    assert.deepEqual(await other.list(sessionId), { runs: [] })
    assert.equal(await other.transition(sessionId, messageId, "cancelled"), null)
    await assert.rejects(other.admit(input), { status: 404 })
    const admitted = await other.admit({ ...input, conversation: { ...conversation, id: "conv_other", organizationId: org, createdBy: user } })
    assert.equal(admitted.duplicate, false)
    assert.notEqual(admitted.run.id, run.id)
    assert.equal(admitted.run.requestedBy, user)
  }
  await assert.rejects(store.admit({ ...input, conversation: { ...conversation, id: "conv_other" } }), { status: 409 })
  assert.deepEqual(await store.get(sessionId, messageId), run)
  const another = await store.admit({ ...input, conversation: { ...conversation, id: "conv_sibling", nativeSessionId: "ses_sibling" }, binding: null })
  assert.equal(another.duplicate, false)
  for (const field of ["computerId", "computerLabel", "bindingRevision", "folder"]) assert.equal(another.run[field], null)
})

test("reconciliation is monotonic, and ambiguous receipts stay active without redispatch", async () => {
  const { store, open } = fixture()
  const { run } = await store.admit(input)
  assert.deepEqual(await open().active(sessionId), run)
  const mark = status => open().transition(sessionId, messageId, status)
  assert.equal((await mark("running")).status, "running")
  assert.equal((await mark("queued")).status, "running")
  assert.equal((await mark("waiting")).status, "waiting")
  assert.equal((await mark("running")).status, "waiting")
  const unknown = await mark("unknown")
  assert.equal(unknown.status, "unknown")
  assert.deepEqual(await open().active(sessionId), unknown)
  assert.equal((await mark("waiting")).status, "unknown")
  assert.deepEqual(await open().admit(input), { run: unknown, duplicate: true })
  const [completed, conflicting] = await Promise.all([mark("completed"), mark("failed")])
  assert.deepEqual(completed, { ...run, status: "completed" })
  assert.deepEqual(conflicting, completed)
  assert.deepEqual(await mark("waiting"), completed)
  assert.equal(await open().active(sessionId), null)
  assert.deepEqual(await open().admit(input), { run: completed, duplicate: true })
})

for (const attempted of [false, true]) {
  test(`recovering an idle ${attempted ? "dispatch attempt" : "prepared run"} preserves its receipt and releases the session`, async () => {
    const { store, open, records } = fixture()
    const turn = { ...input, modelId: "gwm_fixture" }
    const { run } = await store.admit(turn)
    assert.ok(!Object.hasOwn(run, "dispatchAttempted"))
    if (attempted) {
      const marks = await Promise.all([store, open(), open()].map(runs => runs.beginDispatch(sessionId, messageId)))
      assert.equal(marks.filter(Boolean).length, 1)
      assert.equal(await open().beginDispatch(sessionId, messageId), false)
    }

    const { store: reopened } = fixture(records())
    assert.deepEqual(await reopened.active(sessionId), run)
    const recovered = { ...run, status: attempted ? "unknown" : "failed" }
    assert.deepEqual(await reopened.recoverIdle(sessionId, messageId), recovered)
    assert.equal(await reopened.active(sessionId), null)
    assert.deepEqual(await reopened.admit(turn), { run: recovered, duplicate: true })
    await assert.rejects(reopened.admit({ ...turn, modelId: "gwm_other" }), { status: 409, code: "cloud_run_message_conflict" })
    assert.equal(await reopened.beginDispatch(sessionId, messageId), false)

    const nextId = "msg_next"
    const next = await reopened.admit({ ...turn, messageId: nextId })
    assert.equal(next.duplicate, false)
    assert.equal(await reopened.beginDispatch(sessionId, nextId), true)
    assert.deepEqual(await reopened.recoverIdle(sessionId, messageId), recovered)
    assert.deepEqual(await reopened.active(sessionId), next.run)
    assert.deepEqual(await reopened.list(sessionId), { runs: [next.run, recovered] })
  })
}

test("legacy receipts cannot dispatch and idle recovery keeps them in history", async () => {
  const { store, records } = fixture()
  await store.admit(input)
  const key = `cloud-chat:run:${owner}:${sessionId}:message:${messageId}`
  const historical = records()
  const { hash, order, run } = historical.get(key)
  historical.set(key, { hash, order, run })
  const { store: reopened } = fixture(historical)

  assert.deepEqual(await reopened.active(sessionId), run)
  assert.equal(await reopened.beginDispatch(sessionId, messageId), false)
  const unknown = { ...run, status: "unknown" }
  assert.deepEqual(await reopened.recoverIdle(sessionId, messageId), unknown)
  assert.equal(await reopened.active(sessionId), null)
  assert.deepEqual(await reopened.admit(input), { run: unknown, duplicate: true })
  const completed = { ...unknown, status: "completed" }
  assert.deepEqual(await reopened.transition(sessionId, messageId, "completed"), completed)
  assert.deepEqual(await reopened.recoverIdle(sessionId, messageId), completed)
  assert.deepEqual(await reopened.list(sessionId), { runs: [completed] })
})

test("idle recovery and dispatch do not alter missing or terminal receipts", async () => {
  const { store } = fixture()
  assert.equal(await store.beginDispatch(sessionId, messageId), false)
  assert.equal(await store.recoverIdle(sessionId, messageId), null)
  await store.admit(input)
  const cancelled = await store.transition(sessionId, messageId, "cancelled")
  assert.equal(await store.beginDispatch(sessionId, messageId), false)
  assert.deepEqual(await store.recoverIdle(sessionId, messageId), cancelled)
  assert.deepEqual(await store.admit(input), { run: cancelled, duplicate: true })
  assert.equal(await store.active(sessionId), null)
})

test("history retains the newest 100 in admission order, while old receipts and active runs survive", async t => {
  const { store, open } = fixture()
  t.mock.method(Date, "now", () => 1234)
  const { run: oldest } = await store.admit(input)
  for (let index = 0; index < 101; index++) {
    const nextId = `msg_${index}`
    await store.admit({ ...input, messageId: nextId })
    await store.transition(sessionId, nextId, "cancelled")
  }
  const { runs } = await open().list(sessionId)
  assert.equal(runs.length, 100)
  assert.deepEqual(runs.map(run => run.messageId), Array.from({ length: 100 }, (_, index) => `msg_${100 - index}`))
  assert.deepEqual(await open().active(sessionId), oldest)
  await store.admit({ ...input, messageId: "msg_new" })
  assert.deepEqual(await open().active(sessionId), oldest)
  assert.deepEqual(await open().admit(input), { run: oldest, duplicate: true })
  assert.deepEqual(await open().get(sessionId, messageId), oldest)
})

test("active prefers the oldest non-queued run, then falls back to the oldest queued run", async () => {
  const { store, open } = fixture()
  const { run: first } = await store.admit({ ...input, messageId: "msg_z" })
  const { run: second } = await store.admit({ ...input, messageId: "msg_b" })
  const { run: third } = await store.admit({ ...input, messageId: "msg_a" })
  assert.deepEqual(await open().unsettled(sessionId), [first, second, third])
  assert.deepEqual(await open().active(sessionId), first)

  const running = await store.transition(sessionId, third.messageId, "running")
  assert.deepEqual(await open().active(sessionId), running)
  const waiting = await store.transition(sessionId, second.messageId, "waiting")
  assert.deepEqual(await open().active(sessionId), waiting)
  await store.transition(sessionId, second.messageId, "cancelled")
  assert.deepEqual(await open().active(sessionId), running)
  await store.transition(sessionId, third.messageId, "completed")
  assert.deepEqual(await open().active(sessionId), first)
})

test("reconciliation uses only per-message observations, applying them in admission order", async () => {
  const { store, open } = fixture()
  const { run: first } = await store.admit(input)
  const { run: second } = await store.admit({ ...input, messageId: "msg_second" })
  const { run: third } = await store.admit({ ...input, messageId: "msg_third", delivery: "steer" })
  const observed = []

  await open().reconcileAll(sessionId, async run => {
    observed.push(run)
    if (run.messageId === first.messageId) return "running"
    assert.equal((await store.get(sessionId, first.messageId)).status, "running")
    return run.messageId === second.messageId ? null : "completed"
  })
  assert.deepEqual(observed, [first, second, third])
  const running = { ...first, status: "running" }
  assert.deepEqual(await store.unsettled(sessionId), [running, second])
  assert.deepEqual(await store.get(sessionId, third.messageId), { ...third, status: "completed" })

  await open().reconcileAll(sessionId, async () => "queued")
  assert.deepEqual(await store.unsettled(sessionId), [running, second])
  await open().reconcileAll(sessionId, async run => run.messageId === first.messageId ? "failed" : "cancelled")
  assert.deepEqual(await store.unsettled(sessionId), [])
  assert.equal((await store.get(sessionId, first.messageId)).status, "failed")
  assert.equal((await store.get(sessionId, second.messageId)).status, "cancelled")
})

test("only one concurrent send can take the last slot, but retries still resolve at capacity", async () => {
  const { store, open } = fixture()
  const { run: first } = await store.admit(input)
  for (let index = 1; index < 49; index++) {
    await store.admit({ ...input, messageId: `msg_${index}` })
  }
  const extra = ["msg_extra1", "msg_extra2"].map(messageId => ({ ...input, messageId }))
  const outcomes = await Promise.allSettled(extra.map(turn => open().admit(turn)))
  const full = { status: 409, code: "cloud_run_queue_full" }
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1)
  assert.equal(outcomes.find(result => result.status === "rejected").reason.status, full.status)
  assert.equal(outcomes.find(result => result.status === "rejected").reason.code, full.code)
  assert.equal((await open().unsettled(sessionId)).length, 50)
  assert.deepEqual(await store.admit(input), { run: first, duplicate: true })
  await assert.rejects(store.admit({ ...input, prompt: "Different." }), { status: 409, code: "cloud_run_message_conflict" })
  const rejected = extra[outcomes.findIndex(result => result.status === "rejected")]
  assert.equal(await store.get(sessionId, rejected.messageId), null)
  await assert.rejects(store.admit(rejected), full)
  await store.transition(sessionId, first.messageId, "completed")
  assert.equal((await open().admit(rejected)).duplicate, false)
  assert.equal((await open().unsettled(sessionId)).at(-1).messageId, rejected.messageId)
})

test("queued receipts snapshot their own binding and steer changes the request fingerprint", async () => {
  const { store, open } = fixture()
  const { run: first } = await store.admit(input)
  assert.deepEqual(await open().admit({ ...input, delivery: "queue" }), { run: first, duplicate: true })
  await assert.rejects(store.admit({ ...input, delivery: "steer" }), { status: 409, code: "cloud_run_message_conflict" })
  const turn = {
    ...input, messageId: "msg_steered", delivery: "steer",
    binding: { computerId: "studio", label: "Studio", revision: "r2", folder: "/other" },
  }
  const { run: second } = await store.admit(turn)
  assert.equal(second.bindingRevision, "r2")
  assert.deepEqual(await open().admit({ ...turn, binding }), { run: second, duplicate: true })
  await assert.rejects(store.admit({ ...turn, delivery: "queue" }), { status: 409, code: "cloud_run_message_conflict" })
  await assert.rejects(store.admit({ ...turn, delivery: "invalid" }), { status: 400 })
  await store.reconcileAll(sessionId, async run => run.messageId === first.messageId ? "completed" : "waiting")
  assert.deepEqual(await open().get(sessionId, first.messageId), { ...first, status: "completed" })
  assert.deepEqual(await open().get(sessionId, second.messageId), { ...second, status: "waiting" })
})

test("only the last completed unbound request in the original chat can continue, with its original file count", async () => {
  const { store, open } = fixture()
  const files = [{ name: "fixture.png", mime: "image/png", data: "ZmFrZQ==" }]
  const { run: original } = await store.admit({ ...input, binding: undefined, files })
  assert.equal(await store.resumableFileCount(sessionId, messageId), null)
  await store.transition(sessionId, messageId, "completed")
  assert.equal(await open().resumableFileCount(sessionId, messageId), 1)
  assert.equal(await open("org_other:user_fixture").resumableFileCount(sessionId, messageId), null)
  assert.equal(await store.resumableFileCount("ses_other", messageId), null)
  const next = { ...input, messageId: "msg_chosen", continueAfterMessageId: messageId }
  assert.equal((await store.admit(next)).duplicate, false)
  assert.equal((await open().admit(next)).duplicate, true)
  await assert.rejects(store.admit({ ...next, continueAfterMessageId: "msg_other" }), { code: "cloud_run_message_conflict" })
  assert.equal(await store.resumableFileCount(sessionId, messageId), null)
  await store.transition(sessionId, next.messageId, "completed")
  assert.equal(await store.resumableFileCount(sessionId, next.messageId), null)
  assert.deepEqual(await store.get(sessionId, messageId), { ...original, status: "completed" })
})

test("a reopened queue preserves FIFO identity, files and stable admission receipts", async () => {
  const { store, records } = fixture()
  const turns = ["msg_queue_a", "msg_queue_b", "msg_queue_c"].map((messageId, index) => ({
    ...input, messageId, prompt: `Queued ${index}`,
    pendingPayload: { text: `Queued ${index}`, context: "Private context", visibleFiles: [{ name: "note.txt", mime: "text/plain" }] },
  }))
  for (const [index, turn] of turns.entries()) {
    assert.deepEqual((await store.admit(turn)).receipt, { queued: true, messageId: turn.messageId, position: index + 1 })
  }
  const { store: reopened } = fixture(records())
  assert.equal(await reopened.active(sessionId), null)
  assert.deepEqual((await reopened.queue(sessionId, true)).map(entry => [entry.run.messageId, entry.text]), turns.map(turn => [turn.messageId, turn.prompt]))
  for (const [index, turn] of turns.entries()) {
    assert.deepEqual(await reopened.readPending(sessionId, turn.messageId), turn.pendingPayload)
    assert.deepEqual((await reopened.admit(turn)).receipt, { queued: true, messageId: turn.messageId, position: index + 1 })
  }
  await reopened.transition(sessionId, turns[1].messageId, "cancelled")
  assert.equal(await reopened.readPending(sessionId, turns[1].messageId), null)
  assert.deepEqual((await reopened.queue(sessionId)).map(entry => entry.run.messageId), [turns[0].messageId, turns[2].messageId])
})

test("steer precedes queued turns, held items stay visible, and a journal dispatch is not replayable", async () => {
  const { store, records } = fixture()
  const pendingPayload = { text: "Queued", visibleFiles: [] }
  await store.admit({ ...input, pendingPayload })
  await store.admit({ ...input, messageId: "msg_steer", pendingPayload, delivery: "steer" })
  await store.admit({ ...input, messageId: "msg_next", pendingPayload })
  const [steered, first, next] = await store.queue(sessionId)
  assert.deepEqual([steered, first, next].map(entry => entry.run.messageId), ["msg_steer", messageId, "msg_next"])
  const held = await store.hold(sessionId, messageId)
  assert.equal(held.pending.held, true)
  assert.equal(held.run.bindingRevision, "r1")
  assert.equal(await store.beginDispatch(sessionId, steered.run.messageId), true)
  const { store: reopened } = fixture(records())
  assert.equal(await reopened.beginDispatch(sessionId, steered.run.messageId), false)
  await reopened.transition(sessionId, steered.run.messageId, "cancelled", "cell_restarted")
  assert.equal((await reopened.get(sessionId, steered.run.messageId)).reason, "cell_restarted")
  assert.equal((await reopened.queue(sessionId)).find(entry => !entry.pending.held).run.messageId, next.run.messageId)
  assert.equal(await reopened.beginDispatch(sessionId, next.run.messageId), true)
  await reopened.transition(sessionId, next.run.messageId, "failed")
  assert.deepEqual((await reopened.queue(sessionId)).map(entry => entry.run.messageId), [messageId])
})

test("queue admission enforces count and byte limits without evicting earlier receipts", async () => {
  const { store } = fixture()
  const pendingPayload = { text: "Queued", visibleFiles: [] }
  const maxed = { ...input, messageId: "msg_maxed", pendingPayload: { ...pendingPayload, originalBytes: 64 * 1024 * 1024 } }
  await assert.rejects(store.admit(maxed), { status: 409, code: "cloud_run_queue_full" })
  const requests = Array.from({ length: 20 }, (_, index) => ({ ...input, messageId: `msg_queue_${index}`, pendingPayload }))
  const admitted = await Promise.all(requests.map(request => store.admit(request)))
  await assert.rejects(store.admit({ ...input, pendingPayload }), { status: 409, code: "cloud_run_queue_full" })
  // Concurrent request hashes may finish in any order. Compare the retry to
  // the position actually committed for each message, including the first.
  const queue = await store.queue(sessionId)
  assert.equal(queue.length, 20)
  for (const [index, request] of requests.entries()) {
    const { receipt } = await store.admit(request)
    assert.deepEqual(receipt, admitted[index].receipt)
    assert.equal(queue[receipt.position - 1].run.messageId, request.messageId)
  }
})


test("drain leaves a changed selection held, skips failed dispatches, and waits for the next settlement", async () => {
  const { store } = fixture()
  const pendingPayload = { text: "Queued", visibleFiles: [] }
  const current = { ...binding, revision: "r2" }
  await store.admit({ ...input, pendingPayload })
  for (const messageId of ["msg_failed", "msg_next", "msg_last"]) {
    await store.admit({ ...input, messageId, binding: current, pendingPayload })
  }
  const sent = []
  const events = []
  const drain = () => drainQueuedTurns({
    sessionId, runs: store, bindings: { get: async () => current },
    snapshot: async () => ({ running: Boolean(await store.active(sessionId)), waiting: false, inbox: [] }),
    reconcile: async () => {},
    publish: event => events.push(event),
    submit: async id => {
      assert.equal(await store.beginDispatch(sessionId, id), true)
      sent.push(id)
      if (id !== "msg_failed") return true
      await store.transition(sessionId, id, "failed")
      return false
    },
  })
  await drain()
  assert.deepEqual(sent, ["msg_failed", "msg_next"])
  assert.equal(events[0].data.item.reason, "binding_changed")
  assert.equal(events[1].data.inboxID, "msg_failed")
  await drain()
  assert.deepEqual(sent, ["msg_failed", "msg_next"])
  await store.transition(sessionId, "msg_next", "cancelled")
  await drain()
  assert.deepEqual(sent, ["msg_failed", "msg_next", "msg_last"])
  assert.deepEqual((await store.queue(sessionId)).map(entry => [entry.run.messageId, entry.pending.held]), [[messageId, true]])
})
