import assert from "node:assert/strict"
import test from "node:test"
import { webHistoryDigest } from "@openwork/types/den/web-history"
import { createConversationStore } from "./conversations.mjs"
import { transferHistory } from "./history.mjs"

const owner = "org_example:usr_one"
const sessionId = "ses_example"
const chat = {
  id: sessionId, title: "Earlier discussion", time: { created: 10, updated: 20 }, cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  messages: [{ id: "msg_original", type: "user", text: "Hello", time: { created: 15 } }],
}

function fixture({ changedBeforeRestore = false, writes = 1, redirect = false } = {}) {
  const kv = new Map()
  const sessions = new Map()
  const storage = {
    get: async key => structuredClone(kv.get(key)),
    put: async (key, value) => kv.set(key, structuredClone(value)),
    delete: async key => kv.delete(key),
    transaction: async fn => fn(storage),
    sql: {
      exec(statement, ...params) {
        if (statement.startsWith("SELECT COUNT")) {
          return { one: () => ({ total: sessions.get(params[0]).messages.length }) }
        }
        if (statement.startsWith("UPDATE session_v2")) {
          assert.match(statement, /WHERE id = \? AND time_updated = \? RETURNING id$/)
          const [updated, revert, id, original] = params
          const info = sessions.get(id).info
          assert.equal(info.time.updated, original)
          if (changedBeforeRestore) {
            info.time.updated = original + 1
            return { rowsWritten: 0, toArray: () => [] }
          }
          info.time.updated = updated
          if (revert) info.revert = JSON.parse(revert)
          return { rowsWritten: writes, toArray: () => [{ id }] }
        }
        throw new Error("Unexpected statement")
      },
    },
  }
  const conversations = createConversationStore(storage, owner)
  const host = {
    async fetch(request) {
      assert.equal(request.redirect, "manual")
      const path = new URL(request.url).pathname
      if (redirect) return Response.redirect("https://elsewhere.invalid", 307)
      if (path === "/api/experimental/session/import") {
        const { info, messages, location } = await request.json()
        if (sessions.has(info.id)) return new Response(null, { status: 409 })
        assert.deepEqual(location, { directory: "/" })
        assert.equal(info.permissions, undefined)
        assert.equal(info.model, undefined)
        info.time.updated = 12345
        delete info.revert
        sessions.set(info.id, { info, messages })
        return Response.json({ data: info })
      }
      const session = sessions.get(sessionId)
      if (!session) return new Response(null, { status: 404 })
      if (path === `/api/session/${sessionId}`) return Response.json({ data: session.info })
      if (path === `/api/experimental/session/${sessionId}/export`) return Response.json({ data: session })
      return new Response(null, { status: 400 })
    },
  }
  const send = async (payload, scope = owner) => transferHistory({ host, conversations, owner: scope }, storage, payload)
  return { sessions, conversations, kv, send }
}

const digest = await webHistoryDigest(owner, chat)
const copy = { mode: "copy", sessionId, digest, chat }
const verify = { mode: "verify", sessionId, digest }

test("copy rereads the native export, restores the original time, creates a private conversation and is idempotent", async () => {
  const { sessions, conversations, send, kv } = fixture()
  assert.equal((await send(verify)).status, 404)
  assert.equal(kv.size, 0)
  assert.deepEqual(await (await send(copy)).json(), { digest, imported: true })
  assert.equal(sessions.get(sessionId).info.time.updated, chat.time.updated)
  const found = await conversations.find(sessionId)
  assert.equal(found.visibility, "private")
  assert.equal(found.createdBy, "usr_one")
  assert.equal((await conversations.lookup(found.id)).nativeSessionId, sessionId)
  const before = structuredClone(kv)
  assert.deepEqual(await (await send(verify)).json(), { digest, imported: false })
  assert.deepEqual(kv, before)
  assert.deepEqual(await (await send(copy)).json(), { digest, imported: false })
  assert.equal((await conversations.find(sessionId)).id, found.id)
  assert.equal(sessions.size, 1)
  sessions.get(sessionId).messages[0].text = "A changed message"
  assert.equal((await send(verify)).status, 409)
  assert.equal((await send(copy)).status, 409)
  assert.equal(sessions.get(sessionId).messages[0].text, "A changed message")
})

test("reject mismatched owners and never overwrite existing or retired conversations", async () => {
  const { sessions, conversations, send } = fixture()
  assert.equal((await send(copy, "org_example:usr_two")).status, 400)
  assert.equal((await send({ ...copy, sessionId: "ses_forged" })).status, 400)
  assert.equal(sessions.size, 0)
  sessions.set(sessionId, { info: chat, messages: chat.messages })
  assert.equal((await send(copy)).status, 409)
  assert.equal((await send(verify)).status, 409)
  assert.equal(await conversations.find(sessionId), null)
  sessions.delete(sessionId)
  await conversations.retire(sessionId)
  assert.equal((await send(copy)).status, 409)
  assert.equal(sessions.size, 0)
})

test("retries resume a partial native import, verify saved original chunks and never repair changed data", async () => {
  const { kv, sessions, send, conversations } = fixture()
  const large = Buffer.alloc(560_000, 42).toString("base64")
  const files = [{ name: "first.bin", mime: "application/octet-stream", data: large, source: { type: "inline" } }]
  const original = { ...chat, messages: [{ ...chat.messages[0], files }] }
  const hash = await webHistoryDigest(owner, original)
  const payload = { ...copy, chat: original, digest: hash }
  const ensure = conversations.ensure
  conversations.ensure = async () => { throw new Error("Temporary directory failure") }
  await assert.rejects(send(structuredClone(payload)), /Temporary directory failure/)
  assert.equal(sessions.size, 1)
  assert.equal(await conversations.find(sessionId), null)
  assert.equal((await send({ ...verify, digest: hash })).status, 409)
  conversations.ensure = ensure
  assert.deepEqual(await (await send(structuredClone(payload))).json(), { digest: hash, imported: false })
  const originalKey = [...kv.keys()].find(k => k.startsWith("cloud-file:"))
  assert.ok(originalKey)
  const chunk = kv.get(originalKey)
  kv.set(originalKey, "X" + chunk.slice(1))
  assert.equal((await send({ ...verify, digest: hash })).status, 409)
  assert.equal((await send(structuredClone(payload))).status, 409)
  assert.notEqual(kv.get(originalKey), chunk)
})

test("does not turn a staged revert back into visible messages", async () => {
  const { send, sessions } = fixture()
  const source = { ...chat, revert: { messageID: "msg_original" } }
  const hash = await webHistoryDigest(owner, source)
  const result = await send({ ...copy, digest: hash, chat: source })
  assert.equal(result.status, 200)
  assert.deepEqual(sessions.get(sessionId).info.revert, source.revert)
})

test("chronology restoration checks the matched row despite index writes and refuses a concurrent revision", async () => {
  const indexed = fixture({ writes: 3 })
  assert.equal((await indexed.send(copy)).status, 200)
  assert.equal(indexed.sessions.get(sessionId).info.time.updated, chat.time.updated)
  const changed = fixture({ changedBeforeRestore: true })
  assert.equal((await changed.send(copy)).status, 409)
  assert.equal(await changed.conversations.find(sessionId), null)
  assert.equal(changed.sessions.get(sessionId).info.time.updated, 12346)
})

test("the native import refuses redirects before reserving a new chat", async () => {
  const { send, sessions, kv } = fixture({ redirect: true })
  await assert.rejects(send(copy), /Could not read or write a native chat/)
  assert.equal(sessions.size, 0)
  assert.equal(kv.size, 0)
})

test("a side chat requires its imported parent, round-trips ownership and detects a changed link", async () => {
  const { sessions, conversations, send } = fixture()
  const parentID = "ses_main"
  const linked = { ...chat, metadata: { openworkSessionLink: { kind: "side", parentID, owned: true } } }
  const payload = { ...copy, chat: linked, digest: await webHistoryDigest(owner, linked) }
  assert.equal((await send(payload)).status, 409)
  assert.equal(sessions.size, 0)
  await conversations.ensure(parentID)
  assert.equal((await send(payload)).status, 200)
  assert.equal((await send({ ...verify, digest: payload.digest })).status, 200)
  const info = sessions.get(sessionId).info
  assert.equal(info.parentID, undefined)
  assert.deepEqual(info.metadata, linked.metadata)
  delete info.metadata.openworkSessionLink.owned
  assert.equal((await send({ ...verify, digest: payload.digest })).status, 409)
})
