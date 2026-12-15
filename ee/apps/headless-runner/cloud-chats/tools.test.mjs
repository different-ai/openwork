import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"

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

async function setup({ approve, label = "Desk: /shared machine" } = {}) {
  const tools = new Map(), approvals = [], runs = []
  let evaluate, inject
  await computerPlugin({
    async get() { return { computerId: "cmp_unit", revision: "rev_unit", label } },
    async run(_root, _revision, call) { runs.push(call); return "done" },
  }).setup({
    session: {
      async get({ sessionID }) { return { id: sessionID } },
      async hook(name, callback) { assert.equal(name, "context"); inject = callback },
    },
    permission: {
      async hook(name, callback) { assert.equal(name, "evaluate"); evaluate = callback },
      async assert(request) { approvals.push(request); await approve?.() },
    },
    tool: { async transform(callback) { callback({ list: () => [], add: (tool) => tools.set(tool.name, tool) }) } },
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
