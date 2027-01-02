import assert from "node:assert/strict"
import { test } from "node:test"
import * as workspace from "@openwork/types/extension-workspace"

const id = crypto.randomUUID()
const other = crypto.randomUUID()
const memberId = "om_01j00000000000000000000000"
const request = { memberId, operation: { op: "sync", workspaceId: id, present: true } }
const live = { v: 1, challenge: crypto.randomUUID(), editing: other, typing: true }

test("live reads negotiate explicitly and cannot select an audience or a different identity", () => {
  assert.deepEqual(workspace.workspaceRead.parse(request), request)
  assert.deepEqual(workspace.workspaceRead.parse({ ...request, live }), { ...request, live })
  for (const invalid of [{ v: 2 }, { ...live, guest: true }, { ...live, actor: memberId },
    { ...live, editing: "private note" }, { ...live, challenge: "x".repeat(4096) }]) {
    assert.equal(workspace.workspaceRead.safeParse({ ...request, live: invalid }).success, false)
  }
  assert.equal(workspace.workspaceChange.safeParse({ memberId, operation: { op: "delete", workspaceId: id, revision: 3 }, live }).success, false)
})

test("a wake carries only a one-use challenge, never a record or an identity", () => {
  const wake = { v: 1, type: "check", challenge: crypto.randomUUID() }
  assert.deepEqual(workspace.workspaceWake.parse(wake), wake)
  for (const invalid of [{ ...wake, record: other }, { ...wake, v: 2 }, { ...wake, memberId }, {}, null]) {
    assert.equal(workspace.workspaceWake.safeParse(invalid).success, false)
  }
})

test("patches replace the visible order and reject unknown, duplicated or stale references", () => {
  const row = { id, collection: "notes", revision: 2, by: memberId, origin: "member", data: { text: "one" } } as const
  const before = { id: crypto.randomUUID(), revision: 3, role: "editor", name: "Review", rows: [row, { ...row, id: other }],
    members: [], guests: [], externalSharing: false, turns: [], pending: null } as const
  const snapshot = workspace.workspaceSnapshot.parse(before)
  const ref = { id, revision: 2 }
  const next = { ...row, id: crypto.randomUUID(), revision: 4 }
  const patch = { from: 3, rows: [next, ref] }
  const apply = (change: typeof workspace.workspacePatch._output) => workspace.applyWorkspacePatch(snapshot, 4, change)
  assert.deepEqual(apply(patch), { ...snapshot, revision: 4, rows: [next, row] })
  for (const invalid of [{ ...patch, from: 1 }, { ...patch, rows: [ref, ref] }, { ...patch, rows: [{ ...ref, revision: 1 }] },
    { ...patch, rows: [{ ...ref, id: crypto.randomUUID() }] }, { ...patch, rows: [{ ...next, revision: 5 }] }]) {
    assert.equal(apply(invalid), undefined)
  }
  assert.deepEqual(snapshot.rows, before.rows)
})
