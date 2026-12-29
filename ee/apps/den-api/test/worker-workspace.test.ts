import assert from "node:assert/strict"
import test from "node:test"
import { workerWorkspaceId } from "../src/workers/worker-workspace.js"

test("background work goes to the member's workspace even when they last opened a standalone chat", () => {
  const items = [{ id: "home", chatHome: true }, { id: "main" }]
  assert.equal(workerWorkspaceId({ activeId: "home", items }), "main")
  assert.equal(workerWorkspaceId({ activeId: "main", items }), "main")
})

test("responses without chat locations keep using the active workspace", () => {
  assert.equal(workerWorkspaceId({ activeId: "second", items: [{ id: "first" }, { id: "second" }] }), "second")
  assert.equal(workerWorkspaceId({ activeId: "only" }), "only")
  assert.equal(workerWorkspaceId({ activeId: "home", items: [{ id: "home", chatHome: true }] }), "home")
  for (const payload of [null, {}, { activeId: null }, { activeId: "" }]) assert.equal(workerWorkspaceId(payload), null)
})
