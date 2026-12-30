import assert from "node:assert/strict"
import test from "node:test"
import { createBindingStore } from "./bindings.mjs"
import { createToolRegistry } from "./tool-registry.mjs"

const owner = "org_fixture:member_fixture"
const session = "ses_fixture"
const call = { tool: "read", input: { path: "/shared/notes.txt", limit: 1 } }
const env = {
  OPENWORK_CHAT_COMPUTER_URL: "http://127.0.0.1:1234",
  OPENWORK_CHAT_COMPUTER_TOKEN: "test-service-token",
}

const denEnv = {
  OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:2345",
  OPENWORK_CHAT_DEN_TOKEN: "test-den-token",
}
const denPath = "/v1/internal/cloud-chats"
const registeredId = "rdv_00000000000000000000000001"
const registeredFolder = `/shared/${"a".repeat(64)}`

function memoryStorage() {
  const data = new Map()
  const storage = {
    get: async key => structuredClone(data.get(key)),
    put: async (key, value) => { data.set(key, structuredClone(value)) },
  }
  let tail = Promise.resolve()
  storage.transaction = action => {
    const result = tail.then(() => action(storage))
    tail = result.catch(() => {})
    return result
  }
  return storage
}

function fixture(t, config = env) {
  const operations = []
  const ctx = { storage: memoryStorage() }
  const bridge = {
    computers: [
      { id: "laptop", label: "Laptop", online: true, folder: "/shared", ignored: "not public" },
      { id: "studio", label: "Studio", online: true, folder: "/shared" },
    ],
    directory: () => Response.json({ computers: bridge.computers }),
    execute: () => Response.json({ output: "note", truncated: false }),
  }
  const den = {
    computers: [{ id: registeredId, label: "Registered", online: true, folder: registeredFolder, kind: "member_machine" }],
    directory: () => Response.json({ computers: den.computers }),
    execute: () => Response.json({ output: "registered note", truncated: false }),
  }
  t.mock.method(globalThis, "fetch", (url, init) => {
    const { pathname, origin } = new URL(url)
    const registered = pathname.startsWith(`${denPath}/`)
    const source = registered ? den : bridge
    const prefix = registered ? denPath : ""
    assert.equal(origin, registered ? denEnv.OPENWORK_CHAT_DEN_URL : env.OPENWORK_CHAT_COMPUTER_URL)
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${registered ? denEnv.OPENWORK_CHAT_DEN_TOKEN : env.OPENWORK_CHAT_COMPUTER_TOKEN}`)
    assert.equal(new Headers(init.headers).get("x-openwork-chat-owner"), owner)
    assert.equal(init.redirect, "manual")
    operations.push({ path: pathname, method: init.method, body: init.body && JSON.parse(init.body), signal: init.signal })
    if (pathname === `${prefix}/computers`) return source.directory()
    assert.equal(pathname, `${prefix}/execute`)
    return source.execute(init)
  })
  const open = (overrides = config) => createBindingStore(ctx, overrides, owner)
  const store = open()
  const select = (computerId = "laptop", revision = null) => store.set(session, { computerId, revision })
  const executes = () => operations.filter(entry => entry.path.endsWith("/execute"))
  return { store, operations, open, select, bridge, den, executes, storage: ctx.storage }
}

const changed = { status: 409, code: "binding_changed" }
const pending = { status: 409, code: "computer_outcome_unknown" }
const notAllowed = { status: 403, code: "computer_not_allowed" }

test("an unbound chat never calls the bridge, and unbinding keeps a fresh revision", async t => {
  const { store, operations, select, open } = fixture(t)
  assert.deepEqual(await store.get(session), { computerId: null, revision: null, label: null, folder: null })
  await assert.rejects(store.run(session, null, call, undefined, "unbound"), { status: 409, code: "computer_not_selected" })
  assert.deepEqual(operations, [])
  const selected = await select()
  const offline = open({})
  const cleared = await offline.set(session, { computerId: null, revision: selected.revision })
  assert.deepEqual(await open().get(session), cleared)
  assert.deepEqual(cleared, { computerId: null, revision: cleared.revision, label: null, folder: null })
  assert.ok(cleared.revision)
  assert.notEqual(cleared.revision, selected.revision)
  await assert.rejects(select("studio", null), changed)
  await assert.rejects(store.run(session, cleared.revision, call, undefined, "after-clear"), { code: "computer_not_selected" })
  assert.deepEqual(operations.map(item => item.path), ["/computers"])
})

test("a chat starts in Auto, remembers Ask before actions across restarts and refuses unknown modes", async t => {
  const { store, open, select } = fixture(t)
  assert.equal(await store.approval(session), "auto")
  const selected = await select()
  assert.equal(await store.setApproval(session, "ask"), "ask")
  assert.equal(await open().approval(session), "ask")
  assert.deepEqual(await open().get(session), selected, "Changing the approval mode must not change the selection or its revision")
  assert.equal(await open().approval("ses_other"), "auto")
  for (const mode of ["always", "", null, undefined]) await assert.rejects(store.setApproval(session, mode), { status: 400 })
  assert.equal(await store.approval(session), "ask")
})

test("invalid persisted approval values recover to Ask; only a missing value defaults to Auto", async t => {
  const { store, storage } = fixture(t)
  assert.equal(await store.approval(session), "auto")
  for (const invalid of [null, "", "always", false, {}]) {
    await storage.put(`cloud-chat:approval:${session}`, invalid)
    assert.equal(await store.approval(session), "ask")
  }
  await store.setApproval(session, "auto")
  assert.equal(await store.approval(session), "auto")
})

test("a switch to Ask cannot land between registry authorization and Computer dispatch", async t => {
  const { select, store, executes } = fixture(t)
  await select()
  const { promise: authorized, resolve: markAuthorized } = Promise.withResolvers()
  const { promise: dispatch, resolve: release } = Promise.withResolvers()
  const requests = []
  const registry = createToolRegistry({ bindings: store, permission: { assert: request => requests.push(request) }, descriptors: [{
    name: "read", effect: "read", target: "computer", permission: "read", input: { type: "object" },
    describe: () => ({ detail: "Read a shared file", resources: [call.input.path], metadata: {} }),
    async execute(_, { binding, signal, callID }) {
      if (callID === "first") { markAuthorized(); await dispatch }
      return store.run(session, binding.revision, call, signal, callID)
    },
  }] })
  const context = { sessionID: session, messageID: "msg_fixture", callID: "first", agent: "build", origin: "model",
    signal: new AbortController().signal }
  const first = registry.run("read", {}, context)
  await authorized
  try {
    assert.deepEqual(executes(), [])
    await assert.rejects(store.setApproval(session, "ask"), { status: 409, code: "cloud_run_busy" })
    assert.equal(await store.approval(session), "auto")
  } finally {
    release()
    await first
  }
  assert.equal(requests.length, 0)
  assert.equal(await store.setApproval(session, "ask"), "ask")
  assert.equal(await registry.run("read", {}, { ...context, callID: "second" }), "note")
  assert.equal(requests.length, 1)
  assert.equal(executes().length, 2)
})

test("exact revision CAS rejects a concurrent selection after it has checked the directory", async t => {
  const { select, store, open, bridge, operations } = fixture(t)
  const { promise: checked, resolve: markChecked } = Promise.withResolvers()
  const { promise: directory, resolve: release } = Promise.withResolvers()
  const ask = bridge.directory
  bridge.directory = () => {
    bridge.directory = ask
    markChecked()
    return directory
  }
  const losingSelection = select("laptop")
  await checked
  const selected = await select("studio")
  release(ask())
  await assert.rejects(losingSelection, changed)
  assert.deepEqual(await open().get(session), { computerId: "studio", revision: selected.revision, label: "Studio", folder: "/shared" })
  const before = operations.length
  await assert.rejects(store.run(session, null, call, undefined, "old-approval"), changed)
  assert.equal(operations.length, before)
  assert.deepEqual((await store.list()).computers[0], { id: "laptop", label: "Laptop", online: true, folder: "/shared" })
})

test("configuration and malformed or unauthorized directory data fail closed", async t => {
  const { store, operations, open, select, bridge } = fixture(t)
  for (const config of [{}, { ...env, OPENWORK_CHAT_COMPUTER_URL: "http://192.0.2.1" },
    { ...env, OPENWORK_CHAT_COMPUTER_URL: "http://127.0.0.1@192.0.2.1" },
    { ...env, OPENWORK_CHAT_COMPUTER_URL: "http://127.0.0.1/elsewhere" }]) {
    await assert.rejects(open(config).list(), { status: 503 })
  }
  await assert.rejects(store.set(session, { computerId: "laptop" }), { status: 400 })
  assert.deepEqual(operations, [])
  await assert.rejects(select("other"), notAllowed)
  bridge.computers[1].online = false
  await assert.rejects(select("studio"), { code: "computer_offline" })
  bridge.computers.push(bridge.computers[0])
  await assert.rejects(store.list(), { status: 502 })
  assert.equal((await store.get(session)).revision, null)
})

test("each run checks current access, online state and folder; the bridge can still refuse at dispatch", async t => {
  const { select, store, bridge, executes } = fixture(t)
  const { revision } = await select()
  const [laptop, studio] = bridge.computers
  bridge.computers = [studio]
  await assert.rejects(store.run(session, revision, call, undefined, "revoked"), notAllowed)
  bridge.computers = [laptop, studio]
  laptop.online = false
  await assert.rejects(store.run(session, revision, call, undefined, "offline"), { code: "computer_offline" })
  laptop.online = true
  laptop.folder = "/other"
  await assert.rejects(store.run(session, revision, call, undefined, "folder"), changed)
  assert.deepEqual(executes(), [])
  laptop.folder = "/shared"
  bridge.execute = () => Response.json({ error: "computer_not_allowed", message: "Grant was revoked" }, { status: 403 })
  await assert.rejects(store.run(session, revision, call, undefined, "denied"), { ...notAllowed, message: "Grant was revoked" })
  assert.equal(executes().length, 1)
  assert.equal(executes()[0].body.computerId, "laptop")
})

test("a running call blocks rebinding and duplicate dispatch, and its receipt survives a new store", async t => {
  const { select, store, open, bridge, executes } = fixture(t)
  const { revision } = await select()
  const { signal } = new AbortController()
  const { promise: dispatched, resolve: started } = Promise.withResolvers()
  const { promise: output, resolve: finish } = Promise.withResolvers()
  bridge.execute = () => {
    started()
    return output
  }
  const first = store.run(session, revision, call, signal, "once")
  await dispatched
  await assert.rejects(select("studio", revision), { code: "computer_busy" })
  await assert.rejects(open().run(session, revision, call, undefined, "once"), pending)
  assert.deepEqual(executes(), [{ path: "/execute", method: "POST", body: {
    sessionId: session, computerId: "laptop", revision, call, callId: "once",
  }, signal }])
  finish(Response.json({ output: "actual note", truncated: true }))
  assert.equal(await first, "actual note")
  assert.equal(await open().run(session, revision, { input: { limit: 1, path: "/shared/notes.txt" }, tool: "read" }, undefined, "once"), "actual note")
  await assert.rejects(open().run(session, revision, { ...call, input: { path: "/shared/other" } }, undefined, "once"), {
    status: 409, code: "computer_call_conflict",
  })
  bridge.computers.shift()
  await assert.rejects(open().run(session, revision, call, undefined, "once"), notAllowed)
  const next = await select("studio", revision)
  await assert.rejects(open().run(session, next.revision, call, undefined, "once"), { code: "computer_call_conflict" })
  assert.equal(executes().length, 1)
})

test("runResult preserves shell metadata across duplicate calls and reopen, sharing receipts with run", async t => {
  const { select, store, open, bridge, executes } = fixture(t)
  const { revision } = await select()
  const shell = { tool: "shell", input: { command: "exit 7", cwd: "/shared" } }
  const result = { output: "stderr: résumé", truncated: true, exitCode: 7 }
  bridge.execute = () => Response.json(result)
  assert.deepEqual(await store.runResult(session, revision, shell, undefined, "shell-once"), result)
  assert.deepEqual(await store.runResult(session, revision, shell, undefined, "shell-once"), result)
  assert.equal(await open().run(session, revision, shell, undefined, "shell-once"), result.output)
  assert.deepEqual(await open().runResult(session, revision, shell, undefined, "shell-once"), result)
  assert.equal(executes().length, 1)

  const success = { output: "ok", truncated: false, exitCode: 0 }
  bridge.execute = () => Response.json(success)
  assert.equal(await store.run(session, revision, shell, undefined, "shell-legacy-entry"), success.output)
  assert.deepEqual(await open().runResult(session, revision, shell, undefined, "shell-legacy-entry"), success)
  assert.equal(executes().length, 2)
})

test("runResult accepts results and old done receipts without metadata, but does not replay a malformed receipt", async t => {
  const { select, store, open, bridge, executes, storage } = fixture(t)
  const { revision } = await select()
  bridge.execute = () => Response.json({ output: "legacy note" })
  const run = store => store.runResult(session, revision, call, undefined, "legacy")
  assert.deepEqual(await run(store), { output: "legacy note", truncated: false })

  const key = `cloud-chat:receipt:${JSON.stringify([session, "legacy"])}`
  const { hash } = await storage.get(key)
  const old = { hash, state: "done", output: "legacy note" }
  await storage.put(key, old)
  assert.deepEqual(await run(open()), { output: "legacy note", truncated: false })
  assert.equal(await open().run(session, revision, call, undefined, "legacy"), "legacy note")
  await storage.put(key, { ...old, exitCode: "7" })
  await assert.rejects(run(open()), pending)
  assert.equal(executes().length, 1)
})

test("look keeps its preview shape and does not store a receipt", async t => {
  const { select, store, bridge, executes, storage } = fixture(t)
  const { revision } = await select()
  bridge.execute = () => Response.json({ output: "preview", truncated: true, exitCode: 0 })
  assert.deepEqual(await store.look(session, revision, call), { output: "preview", truncated: true })
  const [{ body: { callId } }] = executes()
  assert.match(callId, /^look-/)
  assert.equal(await storage.get(`cloud-chat:receipt:${JSON.stringify([session, callId])}`), undefined)
})

test("malformed result metadata stays unknown and is never redispatched", async t => {
  const { select, store, open, bridge, executes } = fixture(t)
  const { revision } = await select()
  const malformed = [{ truncated: null }, { truncated: "true" }, { exitCode: null }, { exitCode: "7" }, { exitCode: 1.5 }, { exitCode: 2 ** 53 }]
  for (const [i, metadata] of malformed.entries()) {
    const id = `malformed-${i}`
    bridge.execute = () => Response.json({ output: "note", ...metadata })
    await assert.rejects(store.runResult(session, revision, call, undefined, id), pending)
    await assert.rejects(open().run(session, revision, call, undefined, id), pending)
  }
  assert.equal(executes().length, malformed.length)
})

test("a durable pending receipt never re-sends a call with an uncertain outcome", async t => {
  const { select, store, open, bridge, executes } = fixture(t)
  const { revision } = await select()
  bridge.execute = () => { throw new Error("connection reset after a possible execution") }
  await assert.rejects(store.run(session, revision, call, undefined, "uncertain"), pending)
  await assert.rejects(open().run(session, revision, call, undefined, "uncertain"), pending)
  bridge.execute = () => Response.json({ output: 42 })
  await assert.rejects(store.run(session, revision, call, undefined, "invalid-receipt"), pending)
  await assert.rejects(open().run(session, revision, call, undefined, "invalid-receipt"), pending)
  bridge.execute = () => Response.json({ error: "outcome_unknown", message: "May have run" }, { status: 409 })
  await assert.rejects(store.run(session, revision, call, undefined, "unknown-receipt"), pending)
  await assert.rejects(open().run(session, revision, call, undefined, "unknown-receipt"), pending)
  assert.equal(executes().length, 3)
})

test("confirmed failures replay as failures and pre-dispatch cancellation makes no execution", async t => {
  const { store, select, open, bridge, executes } = fixture(t)
  const { revision } = await select()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(store.run(session, revision, call, controller.signal, "canceled"), { status: 409, message: /canceled/ })
  assert.deepEqual(executes(), [])
  bridge.execute = () => Response.json({ error: "folder_read_only", message: "Folder is read-only" }, { status: 403 })
  const expected = { status: 403, code: "folder_read_only", message: "Folder is read-only" }
  await assert.rejects(store.run(session, revision, call, undefined, "canceled"), expected)
  await assert.rejects(open().run(session, revision, call, undefined, "canceled"), expected)
  assert.equal(executes().length, 1)
})

test("registered Computers merge into the directory and route with only the Den token and bound folder", async t => {
  const { store, select, den, executes, operations, open } = fixture(t, { ...env, ...denEnv })
  assert.deepEqual((await store.list()).computers.map(({ id }) => id), ["laptop", "studio", registeredId])
  assert.deepEqual(await open(denEnv).list(), { computers: den.computers })
  operations.length = 0
  const binding = await select(registeredId)
  assert.equal(binding.folder, registeredFolder)
  assert.equal(await store.run(session, binding.revision, call, undefined, "registered"), "registered note")
  assert.deepEqual(executes().map(({ path, body }) => ({ path, body })), [{ path: `${denPath}/execute`, body: {
    sessionId: session, computerId: registeredId, revision: binding.revision, call, callId: "registered", folder: registeredFolder,
  } }])
  assert.ok(operations.every(({ path }) => path.startsWith(`${denPath}/`)))
})

test("a registered binding refuses changed or revoked grants and never falls back on denial or unknown outcome", async t => {
  const { store, select, den, executes, operations, open } = fixture(t, { ...env, ...denEnv })
  const { revision } = await select(registeredId)
  den.computers[0].folder = `/shared/${"b".repeat(64)}`
  await assert.rejects(store.run(session, revision, call, undefined, "changed"), changed)
  const original = den.computers.pop()
  await assert.rejects(store.run(session, revision, call, undefined, "revoked"), notAllowed)
  den.computers.push({ ...original, folder: registeredFolder })
  assert.deepEqual(executes(), [])
  den.execute = () => Response.json({ code: "computer_not_allowed", message: "Grant was revoked" }, { status: 403 })
  await assert.rejects(store.run(session, revision, call, undefined, "denied"), notAllowed)
  den.execute = () => Response.json({ error: "unavailable", message: "Unconfirmed" }, { status: 503 })
  await assert.rejects(store.run(session, revision, call, undefined, "unknown"), pending)
  await assert.rejects(open().run(session, revision, call, undefined, "unknown"), pending)
  assert.deepEqual(executes().map(({ path }) => path), [`${denPath}/execute`, `${denPath}/execute`])
  assert.ok(operations.every(({ path }) => path.startsWith(`${denPath}/`)))
})

test("a registered dispatch denial is replayed without retrying or switching to another online registered Computer", async t => {
  const { store, select, den, operations, open } = fixture(t, { ...env, ...denEnv })
  den.computers.push({
    ...den.computers[0], id: "rdv_00000000000000000000000002", folder: `/shared/${"b".repeat(64)}`,
  })
  const binding = await select(registeredId)
  operations.length = 0

  const execute = den.execute
  const denial = { ...notAllowed, message: "Grant was revoked at dispatch" }
  den.execute = () => Response.json({ code: denial.code, message: denial.message }, { status: denial.status })
  await assert.rejects(store.run(session, binding.revision, call, undefined, "denied-once"), denial)
  den.execute = execute
  await assert.rejects(open().run(session, binding.revision, call, undefined, "denied-once"), denial)

  assert.deepEqual(await open().get(session), binding)
  assert.deepEqual(operations.map(({ path, method, body }) => ({ path, method, body })), [
    { path: `${denPath}/computers`, method: "GET", body: undefined },
    { path: `${denPath}/execute`, method: "POST", body: {
      sessionId: session, computerId: registeredId, revision: binding.revision, call, callId: "denied-once", folder: registeredFolder,
    } },
    { path: `${denPath}/computers`, method: "GET", body: undefined },
  ])
})

for (const suffix of ["", "_ext"]) test(`a ${suffix ? "provider" : "member"} sandbox requires explicit selection, survives reopen and never falls back on revocation`, async t => {
  const { store, den, select, open, executes } = fixture(t, denEnv)
  const id = `sandbox_${"b".repeat(64)}${suffix}`
  const workspace = { id, label: "Cloud (Daytona)", kind: "cloud_sandbox", folder: "/shared", online: true, startsWhenNeeded: true }
  den.computers.push(workspace)
  assert.deepEqual((await store.list()).computers.find(row => row.id === id), workspace)
  assert.equal((await store.target(session)).binding.computerId, null)
  const binding = await select(id)
  assert.deepEqual(await open().get(session), binding)
  assert.deepEqual(executes(), [])
  await open().run(session, binding.revision, call, undefined, "sandbox-call")
  assert.equal(executes()[0].body.computerId, id)
  den.computers.pop()
  await assert.rejects(open().run(session, binding.revision, call, undefined, "another"), notAllowed)
  assert.equal(executes().length, 1)
  await select(null, binding.revision)
  assert.equal((await store.target(session)).binding.computerId, null)
})

test("the managed Cloud sandbox comes only from Den, binds /shared and keeps revision and receipt rules", async t => {
  const { bridge, den, store, select, executes, operations } = fixture(t, { ...env, ...denEnv })
  const managed = { id: "managed", label: "Cloud sandbox", online: true, folder: "/shared", kind: "cloud_sandbox" }
  den.computers.unshift(managed)
  assert.deepEqual((await store.list()).computers.map(({ id }) => id), ["laptop", "studio", "managed", registeredId])
  operations.length = 0
  const binding = await select("managed")
  assert.deepEqual(binding, { computerId: "managed", revision: binding.revision, label: "Cloud sandbox", folder: "/shared" })
  assert.equal(executes().length, 0)
  den.execute = () => Response.json({ output: "managed note", truncated: false })
  assert.equal(await store.run(session, binding.revision, call, undefined, "managed-call"), "managed note")
  assert.equal(await store.run(session, binding.revision, call, undefined, "managed-call"), "managed note")
  assert.deepEqual(executes().map(({ path, body }) => ({ path, body })), [{ path: `${denPath}/execute`, body: {
    sessionId: session, computerId: "managed", revision: binding.revision, call, callId: "managed-call", folder: "/shared",
  } }])
  assert.ok(operations.every(({ path }) => path.startsWith(`${denPath}/`)))
  await assert.rejects(store.run(session, "stale", call, undefined, "stale-call"), { status: 409, code: "binding_changed" })
  den.execute = () => Response.json({ error: "workspace_too_large", message: "Too large." }, { status: 409 })
  const refused = { status: 409, code: "workspace_too_large", message: "Too large." }
  await assert.rejects(store.run(session, binding.revision, call, undefined, "refused-call"), refused)
  await assert.rejects(store.run(session, binding.revision, call, undefined, "refused-call"), refused)
  assert.equal(executes().length, 2)

  for (const invalid of [{ ...managed, kind: "member_machine" }, { ...managed, folder: registeredFolder }, { ...managed, kind: undefined }]) {
    den.computers[0] = invalid
    await assert.rejects(store.list(), { status: 502 })
  }
  den.computers.shift()
  bridge.computers.push(managed)
  await assert.rejects(store.list(), { status: 502 })
})

test("a chat that never chose uses the Cloud sandbox on its first tool call, once, and an explicit No computer keeps tools off", async t => {
  const { den, store, open, operations } = fixture(t, { ...env, ...denEnv })
  const managed = { id: "managed", label: "Cloud sandbox", online: true, folder: "/shared", kind: "cloud_sandbox" }
  assert.deepEqual(await store.target(session), { binding: { computerId: null, revision: null, label: null, folder: null }, adopted: false })
  assert.deepEqual(operations.map(({ path }) => path), [`${denPath}/computers`], "Only Den is asked, and only when a tool needs a target")
  den.computers.unshift({ ...managed, online: false })
  assert.equal((await store.target(session)).binding.computerId, null)
  den.computers[0] = managed
  const [first, second] = await Promise.all([store.target(session), store.target(session)])
  assert.deepEqual(first.binding, { computerId: "managed", revision: first.binding.revision, label: "Cloud sandbox", folder: "/shared", automatic: true })
  assert.deepEqual([first.adopted, second.adopted], [true, false])
  assert.deepEqual(second.binding, first.binding)
  assert.deepEqual(await open().get(session), first.binding, "The default is stored like a manual choice")
  const asked = operations.length
  assert.deepEqual(await store.target(session), { binding: first.binding, adopted: false })
  assert.equal(operations.length, asked)
  assert.equal(await store.run(session, first.binding.revision, call, undefined, "default-call"), "registered note")

  const manual = await store.set(session, { computerId: "laptop", revision: first.binding.revision })
  assert.deepEqual(manual, { computerId: "laptop", revision: manual.revision, label: "Laptop", folder: "/shared" })
  assert.deepEqual(await store.target(session), { binding: manual, adopted: false })
  const none = await store.set(session, { computerId: null, revision: manual.revision })
  assert.deepEqual(await store.target(session), { binding: none, adopted: false }, "No computer chosen on purpose is never replaced")

  const other = "ses_explicit_none"
  const cleared = await store.set(other, { computerId: null, revision: null })
  assert.ok(cleared.revision)
  assert.deepEqual(await store.target(other), { binding: cleared, adopted: false })
})

test("an unbound local chat cannot adopt a managed sandbox without Den", async t => {
  const local = fixture(t, env)
  assert.deepEqual(await local.store.target(session), { binding: { computerId: null, revision: null, label: null, folder: null }, adopted: false })
  assert.deepEqual(local.operations, [], "Without Den there is no Cloud sandbox to default to")
})

test("only Den can supply registered targets and its credentials are never routed to a non-loopback origin", async t => {
  const { bridge, den, store, operations, open } = fixture(t, { ...env, ...denEnv })
  await assert.rejects(open({ ...denEnv, OPENWORK_CHAT_DEN_URL: "http://127.0.0.1@192.0.2.1" }).list(), { status: 503 })
  assert.deepEqual(operations, [])
  den.computers[0].folder = "/private/host/folder"
  await assert.rejects(store.list(), { status: 502 })
  den.computers[0].folder = registeredFolder
  bridge.computers.push(den.computers[0])
  await assert.rejects(store.list(), { status: 502 })
  assert.equal(operations.some(({ method }) => method !== "GET"), false)
})

test("a registered test Computer reads a real shared file under explicit Den consent", {
  skip: process.env.OPENWORK_CHAT_REGISTERED_LIVE !== "1", timeout: 120_000,
}, async t => {
  const { startLocalCloud } = await import("./local.mjs")
  const { registeredTestNote } = await import("./local-registered.mjs")
  const cloud = await startLocalCloud({ web: false, registeredTestComputer: true })
  t.after(() => cloud.close())
  const bindings = createBindingStore({ storage: memoryStorage() }, {
    OPENWORK_CHAT_DEN_URL: cloud.denUrl,
    OPENWORK_CHAT_DEN_TOKEN: process.env.OPENWORK_CHAT_DEN_TOKEN,
  }, `${cloud.orgId}:${cloud.owner.userId}`)
  const sessionId = "ses_registeredfixture"
  const { computers } = await bindings.list()
  assert.deepEqual(computers.map(({ id }) => id), [cloud.registered.id])
  const { revision } = await bindings.set(sessionId, { computerId: cloud.registered.id, revision: null })
  await assert.rejects(bindings.run(sessionId, revision, {
    tool: "write", input: { path: cloud.registered.readOnlyNote, content: "must not be written" },
  }, undefined, "write-denied"), { status: 403, code: "folder_read_only" })
  const output = await bindings.run(sessionId, revision, call, undefined, "read-consented")
  assert.ok(output.includes(registeredTestNote))
  const mounted = await bindings.run(sessionId, revision, {
    tool: "read", input: { path: cloud.registered.readOnlyNote },
  }, undefined, "read-mounted")
  assert.ok(mounted.includes("Read-only fixture"))

  const { managedChats, requireStatus } = await import("./managed-chat.mjs")
  const thread = managedChats(t)(cloud.request, "Desktop file preview")
  await thread.create()
  const selection = requireStatus(await cloud.request("PUT", thread.bindingPath, { computerId: cloud.registered.id, revision: null }), 200, "select Desktop")
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")
  const header = Buffer.concat([gif.subarray(0, 19), Buffer.from([0x21, 0xfe])])
  const footer = Buffer.concat([Buffer.from([0]), gif.subarray(19)])
  const emit = bytes => `printf %s ${bytes.toString("base64")} | base64 -d`
  const command = `{ ${emit(header)}; head -c 4194304 /dev/zero | tr '\\000' '\\377'; ${emit(footer)}; } > animation.gif; truncate -s 12582913 large.bin`
  await bindings.run(sessionId, revision, { tool: "shell", input: { command, cwd: "/shared" } }, undefined, "prepare-preview")
  const open = (path, revision = selection.revision) => fetch(`${cloud.denUrl}${thread.bindingPath}/file/bytes`, {
    method: "POST", signal: t.signal,
    headers: { authorization: `Bearer ${cloud.owner.token}`, "x-openwork-org-id": cloud.orgId, origin: "http://localhost:3005", "content-type": "application/json" },
    body: JSON.stringify({ path, revision }),
  })
  const response = await open("/shared/animation.gif")
  assert.equal(response.status, 200, response.ok ? undefined : (await response.json()).error)
  assert.equal(response.headers.get("content-type"), "image/gif")
  assert.equal(response.headers.get("cache-control"), "no-store")
  const expected = Buffer.concat([header, Buffer.alloc(4194304, 255), footer])
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(expected))
  assert.equal((await (await open("large.bin")).json()).error, "file_too_large")
  assert.equal((await open("../animation.gif")).status, 403)
  assert.equal((await open("animation.gif", "stale")).status, 409)
  assert.equal((await thread.load()).messages.length, 0)
})
