import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { chatProjects, projectContext } from "./projects.mjs"

function storage() {
  const db = new DatabaseSync(":memory:")
  return {
    sql: { exec(query, ...args) {
      const rows = db.prepare(query).all(...args)
      return { toArray: () => rows, one: () => { assert.equal(rows.length, 1); return rows[0] } }
    } },
    transactionSync(fn) {
      db.exec("BEGIN")
      try { const result = fn(); db.exec("COMMIT"); return result }
      catch (error) { db.exec("ROLLBACK"); throw error }
    },
  }
}

const id = "grp_alpha"
const chat = { id: "ses_A1" }
const create = { action: "create", id, label: " Alpha " }
const save = { action: "save", id, content: "Write in Spanish", baseUpdatedAt: null }

test("projects survive reopen, stay private and can move chats without deleting them", () => {
  const db = storage()
  const first = chatProjects(db, "org:one")
  first.update(create)
  first.update({ action: "assign", sessionId: chat.id, id })
  first.update({ ...create, id: "grp_b", label: "Beta" })
  first.update({ action: "rename", id, label: "A" })
  first.update({ action: "order", ids: ["grp_b", id] })
  const reopened = chatProjects(db, "org:one")
  assert.deepEqual(reopened.read().state.groups, [{ id: "grp_b", label: "Beta" }, { id, label: "A" }])
  assert.deepEqual(chatProjects(db, "org:two").read().state.groups, [])
  const result = reopened.update({ action: "remove", id, destination: "grp_b" })
  assert.deepEqual(result.state.assignments, { ses_A1: "grp_b" })
  assert.equal(result.updatedAt, 6)
  assert.deepEqual(reopened.update({ action: "assign", sessionId: chat.id, id: null }).state.assignments, {})
})

test("instructions reject stale writes and follow owned side chats only", () => {
  const p = chatProjects(storage(), "org:one")
  p.update(create)
  p.update({ action: "assign", sessionId: chat.id, id })
  const saved = p.update(save)
  assert.deepEqual(p.instructions(id), saved)
  assert.throws(() => p.update(save), { status: 409 })
  assert.equal(p.context(chat), "## Project instructions\n\nWrite in Spanish")
  const side = owned => ({ id: "ses_B", metadata: { openworkSessionLink: { kind: "side", parentID: chat.id, owned } } })
  assert.equal(p.context(side(true)), p.context(chat))
  assert.equal(p.context(side(false)), undefined)
  p.update({ ...save, content: "", baseUpdatedAt: saved.updatedAt })
  assert.equal(p.context(chat), undefined)
  p.update({ action: "remove", id, destination: null })
  assert.throws(() => p.instructions(id), { status: 404 })
  assert.deepEqual(p.read().state.assignments, {})
})

test("invalid, missing or stale destinations never partially apply", () => {
  const p = chatProjects(storage(), "org:one")
  p.update(create)
  const before = p.read()
  for (const request of [ { ...create, label: "  " }, { ...create, id: "__proto__" }, { action: "assign", sessionId: "bad", id },
    { action: "order", ids: [id, id] }, { action: "remove", id, destination: "grp_missing" },
    { action: "assign", sessionId: chat.id, id: "grp_missing" }, { ...save, content: "a".repeat(50001) } ]) {
    assert.throws(() => p.update(request))
  }
  assert.deepEqual(p.read(), before)
})

test("turning off Projects pauses instructions and preserves filing for reactivation", () => {
  const db = storage()
  const p = chatProjects(db, "org:one")
  p.update(create)
  p.update({ action: "assign", sessionId: chat.id, id })
  p.update(save)
  const before = p.read()
  const enabled = new Headers({ "x-openwork-chat-projects": "1" })
  assert.equal(projectContext(db, "org:one", chat, new Headers()), undefined)
  assert.deepEqual(p.read(), before)
  assert.equal(projectContext(db, "org:one", chat, enabled), p.context(chat))
})
