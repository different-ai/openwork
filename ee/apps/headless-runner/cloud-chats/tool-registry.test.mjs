import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { createToolRegistry, registerRegistryTools } from "./tool-registry.mjs"
import { matrixAgents, matrixModes, matrixOrigins, matrixTools, permissionMatrix } from "./tool-registry-matrix.mjs"

const input = { type: "object", required: ["value"], additionalProperties: false, properties: { value: { type: "string" } } }
const descriptor = {
  name: "lookup", description: "Look up a value.", input, permission: "lookup", effect: "read", target: "none",
  describe: ({ value }) => ({ resources: [value], metadata: {}, detail: value }),
  execute: async ({ value }) => value,
}
const model = () => ({ sessionID: "ses_root", rootID: "ses_root", messageID: "msg_turn", callID: "call_lookup",
  origin: "model", agent: "build", signal: new AbortController().signal })

function setup({ descriptors = [descriptor], mode = "auto", approval, ...options } = {}) {
  const requests = []
  const records = []
  const registry = createToolRegistry({ descriptors, bindings: { approval: async () => mode },
    permission: { async assert(request) { requests.push(request); return approval?.(request) } },
    audit: record => records.push(record), ...options })
  return { registry, requests, records }
}

test("a descriptor provider registers only through run; code and child callers need explicit opt-in", async () => {
  const { registry, requests } = setup({ descriptors: [], mode: "ask", providers: [registry => [{
    ...descriptor, execute: async () => registry.get("lookup").name,
  }]] })
  const tools = new Map()
  registerRegistryTools({ add: tool => tools.set(tool.name, tool) }, registry)
  const context = model()
  assert.deepEqual(await tools.get("lookup").execute({ value: "action" }, { ...context, id: context.callID }), {
    content: [{ type: "text", text: "lookup" }],
  })
  assert.deepEqual(requests.map(request => request.metadata.description), ["action"])
  for (const origin of ["code", "child"]) {
    const scope = origin === "child" ? { ...context, sessionID: "ses_child", rootAgent: "build", origin } : { ...context, origin }
    assert.deepEqual(registry.list(scope), [])
    await assert.rejects(registry.run("lookup", { value: "blocked" }, scope), /can't run from here/)
  }
})

test("unknown tools, incomplete descriptors and invalid inputs are refused before approval", async () => {
  const { registry, requests } = setup({ descriptors: [descriptor,
    { ...descriptor, name: "missing-detail", describe: undefined },
    { ...descriptor, name: "unknown-effect", effect: "other" },
    { ...descriptor, name: "unknown-target", target: "other" },
  ], mode: "ask" })
  assert.deepEqual(registry.list(model()).map(tool => tool.name), ["lookup"])
  for (const name of ["unknown", "missing-detail", "unknown-effect", "unknown-target"]) {
    await assert.rejects(registry.run(name, { value: "x" }, model()), /not available/)
  }
  await assert.rejects(registry.run("lookup", { value: 1 }, model()), /required fields/)
  await assert.rejects(registry.run("lookup", { value: "x", unexpected: true }, model()), /required fields/)
  assert.deepEqual(requests, [])
})

const computerBinding = { revision: "rev_root", computerId: "computer_root" }
const receipt = request => ({ requestId: "per_test", approvedAt: "2026-12-15T12:00:00.000Z", detail: request.metadata.description })
test("the shared defaults preserve the existing Cloud fixture cells", () => {
  assert.deepEqual(permissionMatrix, {
    read: ["RARA", "RARA", "RARA"],
    glob: ["RARA", "RARA", "RARA"],
    grep: ["RARA", "RARA", "RARA"],
    write: ["RAFF", "RAFF", "RAFF"],
    edit: ["RAFF", "RAFF", "RAFF"],
    shell: ["RAFF", "RAFF", "RAFF"],
    cautiousShell: ["AAFF", "AAFF", "AAFF"],
    cloud_connector_search: ["RRRR", "RRRR", "RRRR"],
    cloud_connector_read: ["RARA", "RARA", "RARA"],
    cloud_connector_act: ["AAFF", "AAFF", "FFFF"],
    subagent: ["RARA", "FFFF", "FFFF"],
    execute: ["RAFF", "FFFF", "FFFF"],
  })
})

for (const [name, cells] of Object.entries(permissionMatrix)) {
  test(`permission parity: ${name}`, async () => {
    const command = name === "cautiousShell" ? "rm -rf dist" : "ls dist"
    const raw = { value: "action", command }
    let executions = 0
    const tool = { ...descriptor, name, permission: name, origins: ["code", "child"], ...matrixTools[name],
      input: { ...input, properties: { ...input.properties, command: { type: "string" } } },
      async execute() { executions += 1; return "done" },
    }
    for (const [originIndex, origin] of matrixOrigins.entries()) {
      let column = 0
      for (const agent of matrixAgents) for (const mode of matrixModes) {
        const expected = cells[originIndex][column++]
        const label = `${name}/${origin}/${agent}/${mode}`
        const context = { ...model(), origin, agent, rootAgent: agent,
          ...(origin === "child" ? { sessionID: "ses_child" } : {}),
        }
        const bindings = {
          approval: async root => { assert.equal(root, context.rootID); return mode },
          target: async root => { assert.equal(root, context.rootID); return { binding: computerBinding } },
          get: async root => { assert.equal(root, context.rootID); return computerBinding },
        }
        const { registry, requests } = setup({ descriptors: [tool], approval: receipt, bindings, resolveContext: () => context })
        const before = executions
        if (expected === "F") await assert.rejects(registry.run(name, raw, context), undefined, label)
        else await registry.run(name, raw, context)
        assert.equal(executions - before, expected === "F" ? 0 : 1, label)
        assert.equal(requests.length, expected === "A" ? 1 : 0, label)
        assert.equal(registry.list(context).length, expected === "F" ? 0 : 1, label)
      }
    }
  })
}

test("Ask refuses incomplete or hidden detail; Auto permits long non-external actions without a card", async () => {
  const { registry, requests } = setup({ mode: "ask" })
  assert.equal(await registry.run("lookup", { value: "a".repeat(1_999) }, model()), "a".repeat(1_999))
  for (const value of ["a".repeat(2_000), "visible\u202ehidden", " "]) {
    await assert.rejects(registry.run("lookup", { value }, model()), /too long|complete tool action/)
  }
  assert.equal(requests.length, 1)
  const auto = setup()
  assert.equal((await auto.registry.run("lookup", { value: "a".repeat(8_192) }, model())).length, 8_192)
  assert.deepEqual(auto.requests, [])
})

test("external effects require a verified one-time receipt for the exact action", async () => {
  for (const response of [undefined, { requestId: "per_other", approvedAt: "2026-12-15", detail: "different" }]) {
    const { registry, requests, records } = setup({ descriptors: [{ ...descriptor, effect: "external" }], approval: () => response })
    await assert.rejects(registry.run("lookup", { value: "requested" }, model()), /no verified one-time approval/)
    assert.equal(requests.length, 1)
    assert.deepEqual(records.map(record => record.decision), ["asked", "answered", "refused"])
  }
})

test("the resolver's root, least privileged agent, and root approval mode win over nested claims", async () => {
  const write = { ...descriptor, name: "modify", effect: "write", origins: ["child", "code"] }
  const read = { ...descriptor, origins: ["child", "code"], execute: async (_, context) => `${context.rootID}/${context.agent}` }
  const { registry, requests } = setup({ descriptors: [write, read], bindings: {
    async approval(rootID) { assert.equal(rootID, "ses_verified"); return "ask" },
  }, resolveContext: async () => ({ rootID: "ses_verified", rootAgent: "plan" }) })
  for (const origin of ["model", "child", "code"]) {
    const context = { ...model(), sessionID: "ses_child", rootAgent: "build", origin }
    await assert.rejects(registry.run("modify", { value: "x" }, context), /Plan is read-only/)
    assert.equal(await registry.run("lookup", { value: "x" }, context), "ses_verified/plan")
    assert.equal(requests.at(-1).agent, "plan")
    assert.equal(requests.at(-1).sessionID, "ses_verified")
  }
  const withoutRoot = setup({ descriptors: [read] }).registry
  await assert.rejects(withoutRoot.run("lookup", { value: "x" }, { ...model(), sessionID: "ses_child", origin: "child" }), /verify/)
  const codeOnly = setup({ descriptors: [{ ...read, origins: ["code"] }] }).registry
  await assert.rejects(codeOnly.run("lookup", { value: "x" }, { ...model(), sessionID: "ses_child", rootAgent: "build", origin: "code" }), /can't run/)
})

test("a nested action is refused if its inherited scope narrows before dispatch", async () => {
  for (const change of ["root", "agent", "mode"]) {
    let checks = 0
    const tool = { ...descriptor, effect: "write", origins: ["code"] }
    const { registry, records } = setup({ descriptors: [tool], resolveContext: async () => {
      checks++
      return { rootID: checks > 1 && change === "root" ? "ses_different" : "ses_root",
        rootAgent: checks > 1 && change === "agent" ? "plan" : "build" }
    }, bindings: { approval: async () => checks > 1 && change === "mode" ? "ask" : "auto" } })
    await assert.rejects(registry.run("lookup", { value: "x" }, { ...model(), origin: "code" }), /permissions changed/)
    assert.equal(records.at(-1).reason, "scope_changed")
    assert.ok(!records.some(record => record.decision === "executed"))
  }
})

test("a root model action cannot dispatch on stale Auto after a switch to Ask", async () => {
  let mode = "auto"
  const { registry, requests, records } = setup({ descriptors: [{ ...descriptor, effect: "write", target: "computer" }], bindings: {
    approval: async () => mode,
    target: async () => ({ binding: computerBinding }),
    get: async () => { mode = "ask"; return computerBinding },
  } })
  await assert.rejects(registry.run("lookup", { value: "x" }, model()), /permissions changed/)
  assert.equal(records.at(-1).reason, "scope_changed")
  assert.deepEqual(requests, [])
  assert.ok(!records.some(record => record.decision === "executed"))
  assert.equal(await registry.run("lookup", { value: "x" }, model()), "x")
  assert.equal(requests.length, 1)
})

test("Library reads without a verified approval resolver never reach Den", async () => {
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context) } catch (error) {
      if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
      for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
        try { return nextResolve(specifier, { ...context, parentURL: pathToFileURL(join(directory, "package.json")).href }) }
        catch (failure) { if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure }
      }
      throw error
    }
  } })
  const { skillPlugin } = await import("./skills.mjs").finally(() => hook.deregister())
  const denied = new Error("Approval storage unavailable")
  const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:1234", OPENWORK_CHAT_DEN_TOKEN: "fixture-token" }
  let dispatched = 0
  for (const approvalMode of [undefined, async () => { throw denied }]) {
    const tools = new Map()
    const plugin = skillPlugin(env, "org_fixture:member_fixture", { approvalMode, fetcher: async () => {
      dispatched++
      return Response.json({ name: "fixture", content: "fixture" })
    } })
    await plugin.setup({ permission: { hook: async () => {} }, tool: {
      transform: async install => install({ add: tool => tools.set(tool.name, tool) }),
    } })
    await assert.rejects(tools.get("cloud_skill_get").execute({ name: "fixture" }, model()),
      approvalMode ? denied : /Could not verify the chat's Library approval mode/)
  }
  assert.equal(dispatched, 0)
})

test("feature availability is enforced even by a direct call to run", async () => {
  const { registry } = setup({ descriptors: [{ ...descriptor, available: ({ rootID }) => rootID === "ses_enabled" }] })
  assert.deepEqual(registry.list(model()), [])
  await assert.rejects(registry.run("lookup", { value: "x" }, model()), /not available/)
})

test("aborting before or while approval is pending cannot execute, even after a late Allow", async () => {
  for (const abortBefore of [true, false]) {
    const abort = new AbortController()
    const entered = Promise.withResolvers()
    const response = Promise.withResolvers()
    let executed = false
    const { registry, requests, records } = setup({ mode: "ask", descriptors: [{ ...descriptor, async execute() { executed = true } }],
      approval: () => { entered.resolve(); return response.promise },
    })
    const reason = new Error("Stopped")
    if (abortBefore) abort.abort(reason)
    const attempt = registry.run("lookup", { value: "private" }, { ...model(), signal: abort.signal })
    if (!abortBefore) { await entered.promise; abort.abort(reason) }
    await assert.rejects(attempt, reason)
    response.resolve()
    assert.equal(executed, false)
    assert.equal(requests.length, abortBefore ? 0 : 1)
    assert.equal(records.at(-1).reason, "aborted")
  }
})

test("execution uses an immutable snapshot of what was described and refuses a replaced computer", async () => {
  const raw = { value: "first" }
  const { registry } = setup({ mode: "ask", approval: () => { raw.value = "second" } })
  assert.equal(await registry.run("lookup", raw, model()), "first")
  const computer = setup({ mode: "ask", descriptors: [{ ...descriptor, target: "computer" }], bindings: {
    approval: async () => "ask", target: async () => ({ binding: computerBinding }),
    get: async () => ({ ...computerBinding, revision: "changed" }),
  } })
  await assert.rejects(computer.registry.run("lookup", { value: "first" }, model()), /computer changed during approval/)
  assert.equal(computer.records.at(-1).reason, "target_changed")
})

test("audit records contain decisions and digests, not arguments, approval detail or errors", async () => {
  const value = "secret test value"
  const denied = setup({ mode: "ask", approval: () => { throw new Error(value) } })
  await assert.rejects(denied.registry.run("lookup", { value }, model()), /secret test value/)
  const allowed = setup()
  await allowed.registry.run("lookup", { value }, model())
  const failing = setup({ descriptors: [{ ...descriptor, async execute() { throw new Error(value) } }] })
  await assert.rejects(failing.registry.run("lookup", { value }, model()), /secret test value/)
  assert.deepEqual(denied.records.map(record => [record.decision, record.outcome, record.reason]), [
    ["asked", undefined, undefined], ["answered", "denied", undefined], ["refused", undefined, "approval_denied"],
  ])
  assert.deepEqual(allowed.records.map(record => [record.decision, record.outcome]), [["allowed", undefined], ["executed", "completed"]])
  assert.deepEqual(failing.records.map(record => [record.decision, record.outcome]), [["allowed", undefined], ["executed", "failed"]])
  for (const record of [...denied.records, ...allowed.records, ...failing.records]) {
    assert.match(record.inputDigest, /^[a-f0-9]{64}$/)
    assert.equal(record.name, "lookup")
    assert.equal(record.origin, "model")
    assert.ok(!JSON.stringify(record).includes(value))
  }
})
