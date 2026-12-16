import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { askBeforeScript, codeModeTool, runCodeMode } from "./code-mode.mjs"

const wasm = await WebAssembly.compile(await readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))))
const descriptor = (name, effect) => ({ name, effect })

function fixture(agent = "build") {
  const calls = []
  const controller = new AbortController()
  const context = { sessionID: "ses_child", rootID: "ses_root", messageID: "msg_turn", callID: "call_script", agent, signal: controller.signal }
  const registry = {
    list(scope) {
      assert.equal(scope.origin, "code")
      assert.equal(scope.agent, agent)
      return [descriptor("read", "read"), descriptor("write", "write"), descriptor("post", "external"), descriptor("__proto__", "read"), descriptor("run_script", "read")]
    },
    get() { assert.fail("A script cannot bypass the registry") },
    async run(name, input, scope) {
      assert.equal(scope.origin, "code")
      assert.equal(scope.sessionID, context.sessionID)
      assert.equal(scope.rootID, context.rootID)
      assert.equal(scope.messageID, context.messageID)
      assert.equal(scope.agent, agent)
      calls.push({ name, input, id: scope.callID })
      if (name === "post") throw new Error("Not approved")
      if (name === "read" && typeof input.path !== "string") throw new Error("Invalid path")
      return { content: [{ type: "text", text: input.path ?? "done" }] }
    },
  }
  return { calls, controller, context, registry, run: (code, options) => runCodeMode({ wasm, code, registry, context, ...options }) }
}

test("the sandbox has no network, timers, imports, platform bindings, or dynamic compiler", async () => {
  const { run, calls } = fixture()
  const capabilities = await run(`return [typeof fetch, typeof WebSocket, typeof XMLHttpRequest, typeof process, typeof require,
    typeof setTimeout, typeof setInterval, typeof env, typeof caches, typeof navigator, typeof Bun, typeof Deno,
    typeof OPENWORK_CHAT_DEN_TOKEN, typeof globalThis.CHATS, typeof globalThis.env, typeof Function, typeof eval,
    typeof (() => {}).constructor, typeof (async () => {}).constructor];`)
  assert.deepEqual(JSON.parse(capabilities), Array(19).fill("undefined"))
  const imports = await run(`let blocked = false; try { await import("node:fs"); } catch { blocked = true; } return blocked;`)
  assert.equal(imports, "true")
  await assert.rejects(run(`import fs from "node:fs"; return fs;`))
  assert.equal(await run(`try { await tools.read.constructor("return globalThis")(); } catch { return "blocked"; }`), "blocked")
  assert.deepEqual(calls, [])
})

test("the isolated tool object is frozen, null-prototype, and not global host state", async () => {
  const { run, calls } = fixture()
  const result = await run(`try { tools.read = () => "fake"; } catch {}
    try { tools.__proto__ = { unknown: () => "fake" }; } catch {}
    try { Object.setPrototypeOf(tools, { unknown: () => "fake" }); } catch {}
    Object.prototype.unknown = "guest-only";
    return [Object.getPrototypeOf(tools), Object.isFrozen(tools), typeof tools.unknown, typeof tools.run_script,
      typeof tools.__proto__, typeof tools.call, await tools.read({ path: "/shared/notes.txt" })];`)
  assert.deepEqual(JSON.parse(result), [null, true, "undefined", "undefined", "undefined", "undefined", "/shared/notes.txt"])
  assert.equal(await run("return typeof ({}).unknown;"), "undefined")
  assert.equal(Object.prototype.unknown, undefined)
  assert.equal(calls.length, 1)
})

test("active CPU, memory, result size, and total call attempts are bounded", async () => {
  const { run, calls } = fixture()
  await assert.rejects(run("while (true) {}"), /processing time/)
  await assert.rejects(run("async function spin() { await 0; return spin(); } return await spin();"))
  await assert.rejects(run("return new Uint8Array(9_000_000).length;"))
  await assert.rejects(run('return "x".repeat(33_000);'), /result is too large/)
  await assert.rejects(run(`for (let i = 0; i < 13; i++) await tools.read({path: "/shared/x"});`), /at most 12/)
  assert.equal(calls.length, 12)
  calls.length = 0
  await assert.rejects(run(`await Promise.all(Array.from({length: 100}, () => tools.read({path: "/shared/x"})));`), /at most 12/)
  assert.deepEqual(calls, [])
})

test("each call uses registry policy and serial receipt order with stable IDs", async () => {
  const { run, registry, calls } = fixture()
  const approval = Promise.withResolvers()
  const requested = Promise.withResolvers()
  const original = registry.run
  registry.run = async (...args) => {
    if (args[0] === "post") {
      requested.resolve()
      await approval.promise
    }
    return original(...args)
  }
  const code = `return await Promise.all([tools.post({ body: "preview" }).catch(reason => reason),
    tools.read({ badArgument: true }).catch(reason => reason),
    tools.write({ path: "/shared/three" })]);`
  const running = run(code)
  await requested.promise
  assert.deepEqual(calls, [], "No later action may overtake an approval")
  approval.resolve()
  assert.deepEqual(JSON.parse(await running), ["Not approved", "Invalid path", "/shared/three"])
  const first = calls.splice(0)
  assert.deepEqual(first.map(item => item.id), ["call_script:code:1", "call_script:code:2", "call_script:code:3"])
  await run(code)
  assert.deepEqual(calls, first)
})

test("Plan can only see read actions and unawaited work does not start", async () => {
  const plan = fixture("plan")
  assert.equal(await plan.run("return Object.keys(tools);"), '["read"]')
  assert.equal(await plan.run("try { await tools.write({}); } catch { return 'read-only'; }"), "read-only")
  assert.deepEqual(plan.calls, [])
  const { run, calls } = fixture()
  assert.equal(await run(`tools.write({ path: "/shared/ignored" }); return "done";`), "done")
  assert.deepEqual(calls, [])
})

test("Stop and the wall limit fence queued calls and abort the current action", async () => {
  for (const timeout of [false, true]) {
    const { run, registry, controller } = fixture()
    const started = Promise.withResolvers()
    const begun = []
    registry.run = (name, _input, { signal }) => {
      begun.push(name)
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        started.resolve(signal)
      })
    }
    const script = run(`return await Promise.all([tools.read({path:"/a"}), tools.write({path:"/b"})]);`, timeout ? { timeoutMs: 100 } : {})
    const signal = await started.promise
    if (!timeout) controller.abort(new Error("Stopped"))
    await assert.rejects(script, timeout ? /out of time/ : /Stopped/)
    assert.equal(signal.aborted, true)
    assert.deepEqual(begun, ["read"])
  }
})

test("Ask shows the entire script and a persisted start marker refuses all replay", async () => {
  const { registry, context, calls } = fixture()
  const journal = new Map()
  let mode = "ask"
  const approvals = []
  const options = { wasm, registry, storage: { transaction: run => run({ get: key => journal.get(key), put: (key, value) => journal.set(key, value) }) },
    approval: () => mode, resolveContext: () => ({ rootID: context.rootID }), permission: { assert: async request => approvals.push(request) } }
  const native = { sessionID: context.sessionID, agent: context.agent, messageID: context.messageID, id: context.callID, signal: context.signal }
  const tool = codeModeTool(options)
  const code = `return await tools.write({path:"/shared/one"});`
  await assert.rejects(tool.execute({ code: " ".repeat(2_001) + code }, native), /full script/)
  await assert.rejects(tool.execute({ code: code + "\u202E" }, native), /visible characters/)
  assert.deepEqual(approvals, [])
  await tool.execute({ code }, native)
  assert.equal(approvals[0].metadata.description, code)
  assert.deepEqual(approvals[0].resources, [code])
  const event = { action: approvals[0].action, effect: "allow" }
  askBeforeScript(event)
  assert.equal(event.effect, "ask")
  assert.equal(calls.length, 1)
  mode = "auto"
  await assert.rejects(codeModeTool(options).execute({ code }, native), /already started/)
  assert.equal(calls.length, 1)
  assert.equal(codeModeTool({}), null)
})
