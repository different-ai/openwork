import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { credentialHealthWatch, type CredentialSnapshot } from "../src/llm/credential-health-watch.js"

const id = () => createDenTypeId("inferenceProviderCredential")

test("deduplicate visible IDs across listeners, batch reads and notify only changed scopes", async () => {
  const ids = Array.from({ length: 503 }, id)
  const batches: string[][] = []
  const watch = credentialHealthWatch(async current => {
    batches.push(current)
    return current.includes(ids[501]) ? [{ id: ids[501], problem: "out_of_credit" }] : []
  })
  const shared: CredentialSnapshot = new Map(ids.map(item => [item, null]))
  const independent: CredentialSnapshot = new Map([[ids[0], null]])
  let changes = 0
  const close = watch.subscribe({ snapshot: () => shared, changed: () => { changes++ } })
  const another = watch.subscribe({ snapshot: () => independent, changed: () => assert.fail("unrelated credential") })
  try {
    await watch.check()
    assert.deepEqual(batches.map(batch => batch.length), [500, 3])
    assert.deepEqual(batches.flat(), ids)
    assert.equal(changes, 1)
  } finally { close(); another() }
  await watch.check()
  assert.equal(batches.length, 2)
})

test("overlapping checks and late reads do not notify replaced or closed subscriptions", async () => {
  const blocked = Promise.withResolvers<[]>()
  let calls = 0
  const watch = credentialHealthWatch(async () => { calls++; return blocked.promise })
  let snapshot: CredentialSnapshot = new Map([[id(), "key_rejected"]])
  let changes = 0
  const stop = watch.subscribe({ snapshot: () => snapshot, changed: () => { changes++ } })
  const close = watch.subscribe({ snapshot: () => snapshot, changed: () => assert.fail("already closed") })
  try {
    const first = watch.check()
    await watch.check()
    assert.equal(calls, 1)
    close()
    snapshot = new Map(snapshot)
    blocked.resolve([])
    await first
    assert.equal(changes, 0)
    await watch.check()
    assert.equal(changes, 1)
  } finally { stop(); close() }
})

test("a failed read cannot clear a warning and the next successful read can", async () => {
  let fail = true
  const watch = credentialHealthWatch(async () => {
    if (fail) throw new Error("offline")
    return []
  })
  const snapshot: CredentialSnapshot = new Map([[id(), "sign_in_required"]])
  let changes = 0
  const stop = watch.subscribe({ snapshot: () => snapshot, changed: () => { changes++ } })
  try {
    await assert.rejects(watch.check(), /offline/)
    assert.equal(changes, 0)
    fail = false
    await watch.check()
    assert.equal(changes, 1)
  } finally { stop() }
})
