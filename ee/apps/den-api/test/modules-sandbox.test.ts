import assert from "node:assert/strict"
import { test } from "node:test"
import { runSandbox } from "../src/modules/sandbox.js"

const input = { text: "a private draft", action: "summarize" }
const signal = () => new AbortController().signal
const unexpected = async () => assert.fail("Unexpected host invocation")

test("binds input and bridges the declared primitive names and JSON arguments", async () => {
  const calls: Array<[string, unknown]> = []
  const result = await runSandbox(`
    const user = await tools.users.me({});
    const computers = await tools.computers.list({});
    const agents = await tools.agents.list({});
    const data = await tools.connections.call({ connectionId: "connection", tool: "read", args: { query: input.text } });
    const { models } = await tools.models.list({});
    const answer = await tools.models.request({ model: models[0].id, operation: "chat/completions", body: { messages: [{ role: "user", content: input.text }] } });
    return { user, computers, agents, data, answer, action: input.action };
  `, input, async (name, args) => {
    calls.push([name, JSON.parse(JSON.stringify(args))])
    if (name === "models.list") return { models: [{ id: "gwm_example" }] }
    if (name === "models.request") return { choices: [{ message: { content: "summary" } }] }
    return { name }
  }, signal())
  assert.deepEqual(calls, [
    ["users.me", {}],
    ["computers.list", {}],
    ["agents.list", {}],
    ["connections.call", { connectionId: "connection", tool: "read", args: { query: input.text } }],
    ["models.list", {}],
    ["models.request", { model: "gwm_example", operation: "chat/completions", body: { messages: [{ role: "user", content: input.text }] } }],
  ])
  assert.deepEqual(JSON.parse(result), {
    user: { name: "users.me" }, computers: { name: "computers.list" }, agents: { name: "agents.list" },
    data: { name: "connections.call" }, answer: { choices: [{ message: { content: "summary" } }] }, action: input.action,
  })
})

test("exposes only the read-only action and text, and preserves plain string results", async () => {
  const supplied = { ...input, extra: "not exposed" }
  const result = await runSandbox(`
    try { input.text = "changed"; } catch {}
    if ("extra" in input) throw new Error("unexpected binding");
    return input.text;
  `, supplied, unexpected, signal())
  assert.equal(result, input.text)
})

test("has no ambient I/O or additional host tools", async () => {
  const names = await runSandbox(
    "return [typeof fetch, typeof require, typeof process, typeof Buffer, typeof setTimeout, typeof WebSocket]",
    input, unexpected, signal(),
  )
  assert.deepEqual(JSON.parse(names), Array(6).fill("undefined"))
  for (const code of ["return await import('node:fs')", "return await tools.files.read({})"]) {
    await assert.rejects(runSandbox(code, input, unexpected, signal()), /Module execution failed/)
  }
})

test("enforces tool call and argument limits before invoking a primitive", async () => {
  let calls = 0
  const invoke = async () => { calls++; return null }
  await assert.rejects(runSandbox("for (let i = 0; i < 9; i++) await tools.users.me({});", input, invoke, signal()))
  assert.equal(calls, 8)
  for (const code of [
    "return await tools.users.me({ userId: 'other' })",
    "return await tools.models.request({ model: 'gwm_example', body: {} })",
    "return await tools.connections.call({ connectionId: 'id', tool: 'read', args: [] })",
    "return await tools.models.request({ model: 'gwm_example', operation: 'chat/completions', body: { data: 'é'.repeat(70000) } })",
  ]) {
    await assert.rejects(runSandbox(code, input, invoke, signal()), /Module execution failed/)
  }
  assert.equal(calls, 8)
})

test("bounds source, input, final output, and primitive output and hides host failures", async () => {
  await assert.rejects(runSandbox(" ".repeat(70_000), input, unexpected, signal()), /source exceeds/)
  await assert.rejects(runSandbox("return 0", { ...input, text: "é".repeat(35_000) }, unexpected, signal()), /input exceeds/)
  await assert.rejects(runSandbox("return 'é'.repeat(17000)", input, unexpected, signal()), /output limit/)
  const cyclic: { value?: unknown } = {}
  cyclic.value = cyclic
  let getterInvoked = false
  const accessor = { get value() { getterInvoked = true; return "secret" } }
  const tree = Array.from({ length: 26 }).reduce<unknown>((value) => ({ child: value }), null)
  for (const value of [cyclic, accessor, tree, undefined, { huge: "é".repeat(70_000) }]) {
    await assert.rejects(runSandbox("return await tools.users.me({})", input, async () => value, signal()), /Module execution failed/)
  }
  assert.equal(getterInvoked, false)
  const message = await runSandbox(`
    try { await tools.users.me({}); } catch (error) { return error.message; }
  `, input, async () => { throw new Error("private upstream details") }, signal())
  assert.equal(message, "Module primitive failed")
})

test("cancels before execution and never admits a follow-up call after abort", async () => {
  const controller = new AbortController()
  await assert.rejects(runSandbox("return await tools.users.me({})", input, unexpected, AbortSignal.abort()), /canceled/)

  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<null>()
  const calls: string[] = []
  const run = runSandbox("await tools.users.me({}); return await tools.agents.list({});", input, async (name) => {
    calls.push(name)
    started.resolve()
    return pending.promise
  }, controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(run, /Module execution canceled/)
  pending.resolve(null)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ["users.me"])
})

test("interrupts an executing script on abort even when it never invokes a primitive", async () => {
  await assert.rejects(runSandbox("while (true) {}", input, unexpected, AbortSignal.timeout(30)), /canceled/)
})
