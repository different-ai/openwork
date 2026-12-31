import assert from "node:assert/strict"
import test from "node:test"
import { nativeRouteFor } from "./native-routes.mjs"

const sessionId = "ses_Az09"
const session = `/api/session/${sessionId}`

const allowed = [
  ["GET", "/api/agent", { kind: "agents" }],
  ["GET", "/api/command", { kind: "catalog" }],
  ["GET", "/api/skill", { kind: "catalog" }],
  ["GET", "/api/form", { kind: "catalog" }],
  ["GET", "/api/shell", { kind: "empty" }],
  ["GET", "/api/event", { kind: "event" }],
  ["GET", "/api/experimental/job", { kind: "catalog", query: ["status", "sessionID"] }],
  ["PATCH", session, { kind: "update", sessionId, fields: ["title", "archived"] }],
  ["DELETE", session, { kind: "delete", sessionId }],
  ["POST", `${session}/side-chat`, { kind: "sideCreate", sessionId, fields: ["title", "owned"] }],
  ["PATCH", `${session}/side-chat`, { kind: "sideOwnership", sessionId, fields: ["parentID", "owned"] }],
  ["POST", `${session}/fork`, { kind: "fork", sessionId, fields: ["before"] }],
  ["POST", `${session}/revert/stage`, { kind: "revertStage", sessionId, fields: ["messageID", "files"] }],
  ["DELETE", `${session}/revert`, { kind: "revertClear", sessionId }],
]

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

test("returns only the allowed method, body fields and query keys for each route", () => {
  for (const [method, path, route] of allowed) {
    assert.deepEqual(nativeRouteFor(path, method), route, `${method} ${path}`)
    for (const wrong of methods.filter(value => !allowed.some(([m, p]) => m === value && p === path))) {
      assert.equal(nativeRouteFor(path, wrong), null, `${wrong} ${path}`)
    }
    for (const suffix of ["/", "?unknown=1", "#fragment", "\n"]) {
      assert.equal(nativeRouteFor(path + suffix, method), null, `${method} ${JSON.stringify(path + suffix)}`)
    }
  }
})

test("denies sensitive and out-of-scope API routes", () => {
  const blocked = [
    ...["config", "credential", "plugin", "pty", "rpc", "experimental/machine", "project", "permission/saved", "provider", "mcp", "integration"]
      .flatMap(name => [`/api/${name}`, `/api/${name}/example`]),
    "/api/shell/example",
    ...["remove", "move", "import", "export", "shell", "command", "synthetic", "generate", "environment", "context", "diff", "todo",
      "children", "agent", "revert/commit", "inbox/msg_1", "permission"]
      .map(name => `${session}/${name}`),
    "/api/experimental/session/import", `/api/experimental/session/${sessionId}/export`,
    `/api/experimental/session/${sessionId}/instructions/entries/openwork-context`,
    "/api/experimental/generate", "/api/experimental/job/example/cancel",
  ]
  for (const path of blocked) {
    for (const method of methods) {
      if (path === `${session}/inbox/msg_1` && method === "DELETE") continue
      assert.equal(nativeRouteFor(path, method), null, `${method} ${path}`)
    }
  }
})

test("leaves existing worker routes to the worker", () => {
  for (const [method, path] of [
    ["GET", "/api/session"], ["POST", "/api/session"], ["GET", session], ["GET", "/api/session/active"],
    ["GET", `${session}/message`], ["GET", `${session}/message/msg_1`], ["GET", `${session}/inbox`],
    ["GET", `${session}/form`], ["POST", `${session}/form/question/reply`], ["GET", `${session}/permission`],
    ["POST", `${session}/permission/request/reply`], ["POST", `${session}/prompt`], ["POST", `${session}/interrupt`],
    ["POST", `${session}/model`], ["GET", "/api/model"], ["GET", "/api/model/default"], ["GET", "/api/info"],
  ]) assert.equal(nativeRouteFor(path, method), null, `${method} ${path}`)
})

test("enforces exact session id syntax and length limits", () => {
  for (const id of ["ses_", "ses_a-b", "ses_a_b", "ses_é", "ses_%61", "ses_a%2Fb", "ses_a.b", "ses_a/b", "ses_a\n", "msg_a", `ses_${"a".repeat(237)}`]) {
    assert.equal(nativeRouteFor(`/api/session/${id}/fork`, "POST"), null, JSON.stringify(id))
    assert.equal(nativeRouteFor(`/api/session/${id}`, "PATCH"), null, JSON.stringify(id))
    assert.equal(nativeRouteFor(`/api/session/${id}`, "DELETE"), null, JSON.stringify(id))
  }
  const longest = `ses_${"a".repeat(236)}`
  assert.deepEqual(nativeRouteFor(`/api/session/${longest}`, "PATCH"), { kind: "update", sessionId: longest, fields: ["title", "archived"] })
})
