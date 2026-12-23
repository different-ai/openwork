import assert from "node:assert/strict"
import test from "node:test"
import { copyNamespace } from "../src/shared-copy.mjs"
import { celldNamespaceKey, namespaceHash } from "../src/identity.mjs"

const hash = namespaceHash(celldNamespaceKey("openwork-cloud-chats", "ChatCell"))
const key = `v1/do/${hash}/${"a".repeat(64)}/leader.json`
function store(records, live = false) {
  return {
    nodes: async () => [{ fresh: live }],
    keys: async prefix => Object.keys(records).filter(k => k.startsWith(prefix)),
    bytes: async k => Buffer.from(records[k]),
    create: async (k, bytes) => { assert.ok(!Object.hasOwn(records, k)); records[k] = bytes },
  }
}

test("copy verifies every byte and resumes without overwriting or moving catalog and leases", async () => {
  const source = store({ [key]: "value", "v1/deploy/catalog": "other" })
  const records = {}
  const target = store(records)
  const copy = () => copyNamespace("cloud-chats", source, target, true)
  assert.equal((await copyNamespace("cloud-chats", source, target)).copied, 0)
  assert.deepEqual(records, {})
  assert.equal((await copy()).copied, 1)
  assert.deepEqual(records, { [key]: Buffer.from("value") })
  assert.equal((await copy()).copied, 0)
  records[key] = "new"
  await assert.rejects(copy(), /differs/)
  assert.equal(records[key], "new")
})

test("never import from live, alarm-bearing, empty or unexpected namespaces", async () => {
  for (const source of [store({ [key]: "one" }, true), store({ [key]: "one", "v1/alarms/test": "" }),
    store({}), store({ [key]: "one", "v1/do/foreign/id/file": "" })]) {
    const records = {}
    await assert.rejects(copyNamespace("cloud-chats", source, store(records), true))
    assert.deepEqual(records, {})
  }
})
