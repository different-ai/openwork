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

function fixture() {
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
          const [updated, id, original] = params
          const info = sessions.get(id).info
          assert.equal(info.time.updated, original)
          info.time.updated = updated
          return { rowsWritten: 1 }
        }
        throw new Error("Unexpected statement")
      },
    },
  }
  const conversations = createConversationStore(storage, owner)
  const host = {
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/api/experimental/session/import") {
        const { info, messages, location } = await request.json()
        if (sessions.has(info.id)) return new Response(null, { status: 409 })
        assert.deepEqual(location, { directory: "/" })
        assert.equal(info.permissions, undefined)
        assert.equal(info.model, undefined)
        info.time.updated = 12345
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
