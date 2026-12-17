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

async function setup({ approve, label = "Desk: /shared machine", approval = "ask", target, assigned = [], runResult } = {}) {
  const tools = new Map(), approvals = [], runs = []
  let evaluate, inject
  const bound = { computerId: "cmp_unit", revision: "rev_unit", label }
  const bindings = {
    async get() { return target?.binding ?? bound },
    async target() { return target ?? { binding: bound, adopted: false } },
    async approval() { return approval },
    async run(_root, _revision, call) { runs.push(call); return "done" },
    ...(runResult ? { runResult } : {}),
  }
  await computerPlugin(bindings, { async assign(sessionId, binding) { assigned.push([sessionId, binding]) } }, { delegation: createDelegation(bindings) }).setup({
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

test("background jobs approve the original command before sending one guest launch", async () => {
  const { tools, approvals, runs } = await setup()
  const command = "printf '%s' 'one frame'"
  await tools.get("shell").execute({ command, background: true }, context)
  assert.equal(approvals[0].metadata.command, command)
  assert.match(approvals[0].metadata.description, /"background":true/)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].input.cwd, "/shared")
  assert.match(runs[0].input.command, /nohup setsid/)
  const denied = await setup({ approval: "auto", approve() { throw new Error("Denied") } })
  await assert.rejects(denied.tools.get("shell").execute({ command: "git push origin main", background: true }, context), /Denied/)
  assert.deepEqual(denied.runs, [])
})

test("default and aliased paths are the canonical paths approved and dispatched", async () => {
  const { tools, approvals, runs } = await setup()
  const path = "/shared/notes.txt"
  const cases = [
    ["shell", { command: "pwd" }, { command: "pwd", cwd: "/shared" }],
    ["glob", { pattern: "*.txt", limit: 1 }, { pattern: "*.txt", path: "/shared", limit: 1 }],
    ["grep", { pattern: "x" }, { pattern: "x", path: "/shared" }],
    ["read", { filePath: path, offset: 2 }, { path, offset: 2 }],
    ["write", { path, filePath: path, content: "new" }, { path, content: "new" }],
    ["edit", { filePath: path, oldString: "x", newString: "y" }, { path, oldString: "x", newString: "y" }],
  ]
  for (const [tool, args, input] of cases) {
    const native = tools.get(tool)
    assert.equal(native.input.type, "object")
    assert.equal(native.input.additionalProperties, false)
    const pathKey = tool === "shell" ? "cwd" : "path"
    assert.ok(!native.input.required?.includes(pathKey))
    if (args.filePath) assert.equal(native.input.properties.filePath.type, "string")
    assert.deepEqual(await native.execute(args, context), { content: [{ type: "text", text: "done" }] })
    const { metadata, resources } = approvals.at(-1)
    assert.equal(metadata.path, input[pathKey])
    assert.deepEqual(resources, [tool === "shell" ? input.command : input.path])
    assert.deepEqual(JSON.parse(metadata.description.slice("Computer action: ".length)).call, { tool, input })
    assert.deepEqual(runs.at(-1), { tool, input })
  }
})

test("invalid convenience inputs never reach approval or execution", async () => {
  const { tools, approvals, runs } = await setup()
  const path = "/shared/notes.txt"
  const tooBig = "😀".repeat(16_000)
  const cases = [
    ["shell", { command: "pwd", cwd: "" }],
    ["glob", { pattern: "*", path: null }],
    ["grep", { pattern: "x", path: "../shared" }],
    ["read", { path, filePath: "/shared/other.txt" }],
    ["read", { path, filePath: "" }],
    ["read", { filePath: "/shared/../notes.txt" }],
    ["read", { filePath: "notes.txt" }],
    ["write", { content: "x" }],
    ["write", { filePath: path, content: "x", extra: true }],
    ["edit", { filePath: path, oldString: tooBig, newString: tooBig }],
  ]
  for (const [tool, input] of cases) {
    await assert.rejects(tools.get(tool).execute(input, context), /Invalid computer tool arguments/)
  }
  assert.deepEqual(approvals, [])
  assert.deepEqual(runs, [])
})

test("native results preserve Den's text, typed truncation and optional exit code", async () => {
  const output = "Exited with code 7.\nstderr"
  const calls = []
  const { tools, runs } = await setup({
    async runResult(...args) {
      calls.push(args)
      return args[2].tool === "shell" ? { output, truncated: true, exitCode: 7 } : { output: "note", truncated: false }
    },
  })
  assert.deepEqual(await tools.get("shell").execute({ command: "exit 7" }, context), {
    content: [{ type: "text", text: output }], metadata: { sandbox: true, truncated: true, exitCode: 7 },
  })
  const [rootID, revision, call, signal, id] = calls[0]
  assert.equal(rootID, context.sessionID)
  assert.equal(revision, "rev_unit")
  assert.deepEqual(call, { tool: "shell", input: { command: "exit 7", cwd: "/shared" } })
  assert.equal(signal, context.signal)
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.deepEqual(await tools.get("read").execute({ filePath: "/shared/notes.txt" }, context), {
    content: [{ type: "text", text: "note" }], metadata: { sandbox: true, truncated: false },
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(runs, [])
})

test("native delegation asks in Ask, preserves Auto, and cannot upgrade a denial", async () => {
  const request = { sessionID: "ses_unit", action: "subagent", resources: ["general"], source: { type: "tool" } }
  for (const [approval, effect, expected] of [["ask", "allow", "ask"], ["auto", "allow", "allow"], ["ask", "deny", "deny"]]) {
    const { evaluate } = await setup({ approval })
    const event = { ...request, effect }
    await evaluate(event)
    assert.equal(event.effect, expected)
  }
})

test("desktop interaction markers in Computer file contents are not treated as GUI results", async () => {
  const output = JSON.stringify({ code: "focus_lost", pasted: true })
  const { tools } = await setup({ async runResult() { return { output, truncated: false } } })
  assert.deepEqual(await tools.get("read").execute({ path: "/shared/notes.txt" }, context), {
    content: [{ type: "text", text: output }], metadata: { sandbox: true, truncated: false },
  })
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
  await evaluate(allow)
  await evaluate(deny)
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
