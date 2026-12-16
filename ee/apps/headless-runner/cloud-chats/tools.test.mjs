import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"
import { createDelegation } from "./delegation.mjs"

const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
    for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        return nextResolve(specifier, { ...context, parentURL: pathToFileURL(join(directory, "tools.test.mjs")).href })
      } catch (failure) {
        if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure
      }
    }
    throw error
  }
} })
const { computerPlugin } = await import("./tools.mjs").finally(() => hook.deregister())
const context = { sessionID: "ses_unit", agent: "build", messageID: "msg_unit", id: "call_unit", signal: new AbortController().signal }

async function setup({ approve, label = "Desk: /shared machine", approval = "ask", target, assigned = [] } = {}) {
  const tools = new Map(), approvals = [], runs = []
  let evaluate, inject
  const bound = { computerId: "cmp_unit", revision: "rev_unit", label }
  const bindings = {
    async get() { return target?.binding ?? bound },
    async target() { return target ?? { binding: bound, adopted: false } },
    async approval() { return approval },
    async run(_root, _revision, call) { runs.push(call); return "done" },
  }
  await computerPlugin(bindings, { async assign(sessionId, binding) { assigned.push([sessionId, binding]) } }, createDelegation(bindings)).setup({
    event: { async *subscribe() {} },
    session: {
      async get({ sessionID }) { return { id: sessionID } },
      async hook(name, callback) {
        if (name === "context") inject = callback
        else assert.ok(["prompt", "experimental.model.resolve"].includes(name))
      },
    },
    permission: {
      async hook(name, callback) { assert.equal(name, "evaluate"); evaluate = callback },
      async assert(request) { approvals.push(request); await approve?.() },
    },
    tool: {
      async hook(name) { assert.equal(name, "execute.before") },
      async transform(callback) { callback({ list: () => [], add: (tool) => tools.set(tool.name, tool) }) },
    },
  })
  return { tools, approvals, runs, evaluate, inject }
}

test("all six Computer tools send the exact approved action and every argument", async () => {
  const { tools, approvals, runs } = await setup()
  const path = "/shared/notes.txt"
  const inputs = {
    shell: { command: "  ls -la\nwc -l notes.txt  ", cwd: "/shared", timeoutMs: 123 },
    read: { path, offset: 2, limit: 5 },
    write: { path, content: "alpha\r\nbeta\n" },
    edit: { path, oldString: "alpha", newString: "", replaceAll: false },
    glob: { path: "/shared", pattern: "**/*.txt", hidden: true, limit: 17 },
    grep: { path: "/shared", pattern: "needle", literal: true, include: "*.txt", caseSensitive: false, limit: 19 },
  }
  for (const [tool, input] of Object.entries(inputs)) {
    await tools.get(tool).execute(input, context)
    const { metadata, action } = approvals.at(-1)
    assert.equal(action, tool === "write" ? "edit" : tool)
    assert.deepEqual(JSON.parse(metadata.description.slice("Computer action: ".length)), {
      computer: "Desk: /shared machine", call: { tool, input },
    })
    assert.deepEqual(runs.at(-1), { tool, input })
  }
})

test("clipped requests never reach permission assertion or execution", async () => {
  const { tools, approvals, runs } = await setup({ label: "Desk" })
  const path = "/shared/a.txt"
  const overhead = `Computer action: ${JSON.stringify({ computer: "Desk", call: { tool: "write", input: { path, content: "" } } })}`.length
  await tools.get("write").execute({ path, content: "a".repeat(1999 - overhead) }, context)
  assert.equal(approvals[0].metadata.description.length, 1999)
  await assert.rejects(tools.get("write").execute({ path, content: "a".repeat(2000 - overhead) }, context), /too long to show in full/)
  await assert.rejects(tools.get("edit").execute({ path, oldString: "x", newString: "\n".repeat(1100) }, context), /too long to show in full/)
  await assert.rejects(tools.get("shell").execute({ cwd: "/shared", command: "a".repeat(2000) }, context), /too long to show in full/)
  assert.equal(approvals.length, 1)
  assert.equal(runs.length, 1)
})

test("local read-only plan requests still ask once, and a denial never runs", async () => {
  const { tools, approvals, runs, evaluate } = await setup({ approve: async () => { throw new Error("Denied by user") } })
  await assert.rejects(tools.get("read").execute({ path: "/shared/notes.txt" }, { ...context, agent: "plan" }), /Denied by user/)
  const allow = { metadata: approvals[0].metadata, effect: "allow" }
  const deny = { ...allow, effect: "deny" }
  evaluate(allow)
  evaluate(deny)
  assert.equal(allow.effect, "ask")
  assert.equal(deny.effect, "deny")
  assert.equal(runs.length, 0)
})

test("Auto runs ordinary work without asking, pauses for risky commands, and lifts the approval size limit", async () => {
  const { tools, approvals, runs } = await setup({ approval: "auto" })
  await tools.get("read").execute({ path: "/shared/notes.txt" }, context)
  await tools.get("write").execute({ path: "/shared/style.css", content: "a".repeat(20_000) }, context)
  await tools.get("shell").execute({ cwd: "/shared", command: "wc -l style.css && grep -n root style.css" }, context)
  assert.equal(approvals.length, 0)
  assert.equal(runs.length, 3)
  await tools.get("shell").execute({ cwd: "/shared", command: "rm -rf dist" }, context)
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].metadata.caution, "delete files in bulk")
  assert.equal(approvals[0].metadata.command, "rm -rf dist")
  assert.equal(runs.length, 4)
  await assert.rejects(tools.get("write").execute({ path: "/shared/a.txt", content: "x" }, { ...context, agent: "plan" }), /Plan is read-only/)
  assert.equal(runs.length, 4)
})

test("a denied risky command never runs in Auto", async () => {
  const { tools, runs } = await setup({ approval: "auto", approve: async () => { throw new Error("Denied by user") } })
  await assert.rejects(tools.get("shell").execute({ cwd: "/shared", command: "git push origin main" }, context), /Denied by user/)
  assert.equal(runs.length, 0)
})

test("context hook still appends only Cloud prompt context to user content", async () => {
  const { inject } = await setup()
  const content = [{ type: "text", text: "Original" }]
  const metadata = { openworkPromptContext: "Trusted per-turn context" }
  const messages = [{ role: "user", content, metadata }, { role: "assistant", content, metadata }, { role: "user", content }]
  inject({ messages })
  assert.deepEqual(messages[0].content, [...content, { type: "text", text: metadata.openworkPromptContext }])
  assert.equal(messages[1].content, content)
  assert.equal(messages[2].content, content)
})

test("a tool call uses the Cloud sandbox a chat defaulted to and records it on the turn; no target means no call", async () => {
  const sandbox = { computerId: "managed", revision: "rev_default", label: "Cloud sandbox", folder: "/shared", automatic: true }
  const assigned = []
  const adopted = await setup({ approval: "auto", target: { binding: sandbox, adopted: true }, assigned })
  await adopted.tools.get("read").execute({ path: "/shared/notes.txt" }, context)
  assert.deepEqual(adopted.runs, [{ tool: "read", input: { path: "/shared/notes.txt" } }])
  assert.deepEqual(assigned, [["ses_unit", sandbox]])
  const later = await setup({ approval: "auto", target: { binding: sandbox, adopted: false }, assigned })
  await later.tools.get("read").execute({ path: "/shared/notes.txt" }, context)
  assert.equal(assigned.length, 1)
  for (const binding of [{ computerId: null, revision: null }, { computerId: null, revision: "rev_none" }]) {
    const none = await setup({ approval: "auto", target: { binding, adopted: false }, assigned })
    await assert.rejects(none.tools.get("read").execute({ path: "/shared/notes.txt" }, context), /No computer selected for this chat\./)
    assert.deepEqual(none.runs, [])
  }
  assert.equal(assigned.length, 1)
})
