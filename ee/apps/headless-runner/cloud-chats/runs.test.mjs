import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createRunStore } from "./runs.mjs"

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

function fixture() {
  let records = new Map()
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

test("text-only receipts keep their legacy digest", async () => {
  const { store, open, records } = fixture()
  const { run } = await store.admit(input)
  const key = `cloud-chat:run:${owner}:${sessionId}:message:${messageId}`
  const legacyHash = createHash("sha256").update(JSON.stringify([key, prompt])).digest("hex")
  assert.equal(records().get(key).hash, legacyHash)
  assert.deepEqual(await open().admit(input), { run, duplicate: true })
  await assert.rejects(open().admit({ ...input, agent: "build" }), { status: 409, code: "cloud_run_message_conflict" })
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
  assert.equal((await open().active(sessionId)).messageId, "msg_new")
  assert.deepEqual(await open().admit(input), { run: oldest, duplicate: true })
  assert.deepEqual(await open().get(sessionId, messageId), oldest)
})
