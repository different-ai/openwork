import assert from "node:assert/strict"
import test from "node:test"
import { createConversationStore } from "./conversations.mjs"

const owner = "org_fixture:usr_fixture"
const session = "ses_fixture"

function fixture({ beforePut = () => {} } = {}) {
  let data = new Map()
  let tail = Promise.resolve()
  const storage = {
    get: async key => structuredClone(data.get(key)),
    transaction(action) {
      const result = tail.then(async () => {
        const changes = new Map(data)
        const value = await action({
          get: async key => structuredClone(changes.get(key)),
          delete: async key => changes.delete(key),
          put: async (key, value) => {
            beforePut(key, value)
            changes.set(key, structuredClone(value))
          },
        })
        data = changes
        return value
      })
      tail = result.catch(() => {})
      return result
    },
  }
  return (scope = owner) => createConversationStore(storage, scope)
}

test("concurrent ensures and a reopened store preserve the same immutable conversation", async () => {
  const open = fixture()
  const [conversation, retry] = await Promise.all([open().ensure(session), open().ensure(session)])
  assert.match(conversation.id, /^conv_[0-9a-f-]{36}$/)
  assert.deepEqual(conversation, {
    id: conversation.id,
    organizationId: "org_fixture",
    createdBy: "usr_fixture",
    projectId: null,
    runtimeHome: "workerd",
    nativeSessionId: session,
    visibility: "private",
  })
  assert.deepEqual(retry, conversation)
  assert.throws(() => { conversation.createdBy = "usr_wrong" }, TypeError)
  const reopened = open()
  assert.deepEqual(await reopened.ensure(session), conversation)
  const found = await reopened.lookup(conversation.id)
  assert.deepEqual(found, conversation)
  assert.ok(Object.isFrozen(found))
  assert.notEqual((await reopened.ensure("ses_other")).id, conversation.id)
})

test("neither a different member nor a different organization can resolve a private conversation", async () => {
  const open = fixture()
  const conversation = await open().ensure(session)
  for (const [organizationId, userId] of [["org_fixture", "usr_other"], ["org_other", "usr_fixture"]]) {
    const anotherOwner = open(`${organizationId}:${userId}`)
    assert.equal(await anotherOwner.lookup(conversation.id), null)
    const otherConversation = await anotherOwner.ensure(session)
    assert.notEqual(otherConversation.id, conversation.id)
    assert.equal(otherConversation.organizationId, organizationId)
    assert.equal(otherConversation.createdBy, userId)
    assert.equal(await open().lookup(otherConversation.id), null)
  }
})

test("retirement forgets the conversation and reserves its id only for this owner", async () => {
  const open = fixture()
  const another = open("org_fixture:usr_other")
  const original = await open().ensure(session)
  const other = await another.ensure(session)
  await open().retire(session)
  assert.equal(await open().lookup(original.id), null)
  assert.equal(await open().reserved(session), true)
  await assert.rejects(open().ensure(session), { status: 404 })
  assert.deepEqual(await another.lookup(other.id), other)
  assert.deepEqual(await another.ensure(session), other)
})

test("a failed reverse write leaves no partial mapping", async () => {
  let attempted
  const open = fixture({ beforePut(key, value) {
    if (!attempted && value?.nativeSessionId === session) attempted = value.id
    else if (key.endsWith(`:id:${attempted}`)) throw new Error("Failed reverse write")
  } })
  await assert.rejects(open().ensure(session), /Failed reverse write/)
  assert.ok(attempted)
  assert.equal(await open().lookup(attempted), null)
  const retry = await open().ensure(session)
  assert.notEqual(retry.id, attempted)
  assert.deepEqual(await open().lookup(retry.id), retry)
})

test("invalid IDs cannot create or resolve conversation mappings", async () => {
  const open = fixture()
  assert.throws(() => open("org_fixture:usr_fixture:usr_other"), /Invalid Cloud chat owner/)
  const store = open()
  await assert.rejects(store.ensure({ sessionId: session, owner }), { status: 400 })
  await assert.rejects(store.ensure("other"), { status: 400 })
  assert.equal(await store.lookup(session), null)
  assert.equal(await store.lookup("conv_00000000-0000-4000-8000-000000000000"), null)
})
