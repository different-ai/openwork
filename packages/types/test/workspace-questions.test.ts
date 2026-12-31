import assert from "node:assert/strict"
import { test } from "node:test"
import { workspaceOperation, workspaceTurn } from "@openwork/types/extension-workspace"

const memberId = "om_01j00000000000000000000000"
const send = { op: "send", workspaceId: crypto.randomUUID(), revision: 8, message: "What changed?", model: "gwm_test" }
const first = { id: crypto.randomUUID(), revision: 4 }
const second = { id: crypto.randomUUID(), revision: 5 }

test("a question selects distinct saved record revisions or keeps the existing workspace scope", () => {
  assert.deepEqual(workspaceOperation.parse(send), send)
  const operation = { ...send, records: [first, second] }
  assert.deepEqual(workspaceTurn.parse({ memberId, operation }).operation, operation)
  for (const records of [[], null, [first, first], [first, { ...first, revision: 8 }],
    [{ ...first, revision: 0 }], [{ id: first.id }], [{ ...first, data: { text: "untrusted" } }],
    Array.from({ length: 501 }, () => ({ id: crypto.randomUUID(), revision: 1 }))]) {
    assert.equal(workspaceTurn.safeParse({ memberId, operation: { ...send, records } }).success, false)
  }
})
