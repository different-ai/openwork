import assert from "node:assert/strict"
import { mock, test } from "node:test"
import type { ModuleManifest } from "@openwork/types/modules"
import type { Actor } from "../src/modules/registry.js"

const member = { organizationId: "org-a", userId: "user-a", memberId: "member-a" }
const model = "gwm_approved"
const binding = { connectionId: "emc_approved", tool: "approved_tool" }
const manifest: ModuleManifest = {
  id: "example",
  name: "Example",
  version: "1.0.0",
  reason: "Test access",
  permissions: ["models.request", "connections.call", "users.me"],
  models: [model],
  connections: [binding, { connectionId: "emc_other", tool: "other_tool" }],
  actions: [{ id: "act", title: "Act", kind: "run", input: "text" }],
  server: { act: "return input.text" },
}
let callCount = 0
let allowMember = true
let reply: unknown = null
async function handler(actor: Actor, _args: unknown, signal: AbortSignal, check: () => Promise<void>) {
  assert.deepEqual(actor, member)
  signal.throwIfAborted()
  await check()
  if (!allowMember) throw new Error("Member policy denied")
  callCount++
  return reply
}

let installed = { revision: 3, modules: [manifest] }
let current = true
let started = 0
let runner: (signal: AbortSignal) => Promise<string> = async () => "ok"
mock.module(new URL("../src/modules/models.ts", import.meta.url), { exports: {
  requestModel: handler,
  listModels: async (actor: Actor, aliases: ReadonlySet<string>) => {
    assert.deepEqual(actor, member)
    return { models: Array.from(aliases) }
  },
} })
mock.module(new URL("../src/modules/connections.ts", import.meta.url), { exports: { callConnection: handler } })
mock.module(new URL("../src/modules/inventory.ts", import.meta.url), {
  exports: { currentUser: handler, listAgents: handler, listComputers: handler },
})
mock.module(new URL("../src/modules/registry.ts", import.meta.url), {
  exports: {
    snapshot: async (org: string) => {
      assert.equal(org, member.organizationId)
      return installed
    },
    assertCurrent: async (actor: Actor, revision: number) => {
      assert.deepEqual(actor, member)
      if (!current || revision !== 3) throw new Error("No longer current")
    },
  },
})
mock.module(new URL("../src/modules/sandbox.ts", import.meta.url), {
  exports: {
    runSandbox: async (source: string, input: unknown, _invoke: unknown, signal: AbortSignal) => {
      assert.equal(source, manifest.server?.act)
      assert.deepEqual(input, { text: "draft", action: "act" })
      started++
      return runner(signal)
    },
  },
})
mock.module(new URL("../src/modules/remote.ts", import.meta.url), {
  exports: {
    runRemote: async (actor: Actor, approved: ModuleManifest, input: unknown) => {
      assert.deepEqual(actor, member)
      assert.equal(approved.id, manifest.id)
      assert.deepEqual(approved.remote, binding)
      assert.deepEqual(input, { text: "draft", action: "act" })
      return "remote"
    },
  },
})
const { createPrimitive } = await import("../src/modules/primitives.js")
const { runModule, viewOf } = await import("../src/modules/dispatch.js")
const signal = () => new AbortController().signal
const check = async () => {}

void test("primitives intersect permissions, exact bindings and member policy", async () => {
  const invoke = createPrimitive(member, manifest, signal(), check)
  await assert.rejects(invoke("agents.list", {}), /not permitted/)
  await assert.rejects(invoke("constructor", {}), /not permitted/)
  await assert.rejects(invoke("models.request", { model: "gwm_unapproved" }), /model not permitted/)
  await assert.rejects(invoke("connections.call", { ...binding, tool: "other_tool", args: {} }), /tool not permitted/)
  await assert.rejects(invoke("users.me", { userId: "someone-else" }), /Unexpected/)
  assert.equal(callCount, 0)
  allowMember = false
  try {
    await assert.rejects(invoke("connections.call", { ...binding, args: {} }), /Member policy denied/)
  } finally {
    allowMember = true
  }
  await invoke("connections.call", { ...binding, args: {} })
  await invoke("models.request", { model, operation: "chat/completions", body: {} })
  assert.equal(callCount, 2)
})

void test("checking declared model availability and running inference require independent grants", async () => {
  const listed = createPrimitive(member, { ...manifest, permissions: ["models.list"] }, signal(), check)
  const requestOnly = createPrimitive(member, manifest, signal(), check)
  await assert.rejects(requestOnly("models.list", {}), /not permitted/)
  await assert.rejects(listed("models.list", { memberId: "other" }), /Unexpected/)
  assert.deepEqual(await listed("models.list", {}), { models: [model] })
  await assert.rejects(listed("models.request", { model, operation: "embeddings", body: {} }), /not permitted/)
})

void test("primitives bound input, output, total data and parallel call count", async () => {
  const invoke = createPrimitive(member, manifest, signal(), check)
  const count = callCount
  await assert.rejects(invoke("connections.call", { ...binding, args: { text: "é".repeat(40_000) } }), /data limit/)
  const loop: { self?: unknown } = {}
  loop.self = loop
  await assert.rejects(invoke("connections.call", { ...binding, args: loop }), /data limit/)
  assert.equal(callCount, count)
  try {
    reply = "x".repeat(256 * 1024)
    await assert.rejects(invoke("users.me", {}), /data limit/)
    reply = "x".repeat(200 * 1024)
    await invoke("users.me", {})
    await invoke("users.me", {})
    await assert.rejects(invoke("users.me", {}), /data limit/)
  } finally {
    reply = null
  }
  const parallel = createPrimitive(member, manifest, signal(), check)
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => parallel("users.me", {})))
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 12)
})

void test("primitives block revoked access before dispatch and discard results after revocation", async () => {
  const count = callCount
  const denied = createPrimitive(member, manifest, signal(), async () => { throw new Error("Revoked") })
  await assert.rejects(denied("users.me", {}), /Revoked/)
  assert.equal(callCount, count)
  let checks = 0
  const revoked = createPrimitive(member, manifest, signal(), async () => {
    if (++checks === 3) throw new Error("Revoked")
  })
  await assert.rejects(revoked("users.me", {}), /Revoked/)
  assert.equal(callCount, count + 1)
})

const request = { revision: 3, moduleId: "example", action: "act", text: "draft" }

void test("run resolves approved identity and rejects stale revisions, non-run actions, and invalid input", async () => {
  assert.equal(viewOf(manifest).id, manifest.id)
  assert.equal(viewOf(manifest).hosting, "sandbox")
  assert.equal("server" in viewOf(manifest), false)
  const count = started
  await assert.rejects(runModule(member, { ...request, revision: 2 }, signal()), /No longer current/)
  await assert.rejects(runModule(member, { ...request, text: undefined }, signal()), /Invalid module run input/)
  installed = { revision: 4, modules: [manifest] }
  try {
    await assert.rejects(runModule(member, request, signal()), /revision is no longer current/)
  } finally {
    installed = { revision: 3, modules: [manifest] }
  }
  installed.modules = [{ ...manifest, actions: [{ id: "act", title: "Act", kind: "insert", text: "hi" }] }]
  try {
    await assert.rejects(runModule(member, request, signal()), /action not found/)
  } finally {
    installed.modules = [manifest]
  }
  assert.equal(started, count)
  assert.equal(await runModule(member, request, signal()), "ok")
  const remote = { ...manifest, remote: binding, server: undefined }
  installed.modules = [remote]
  try {
    assert.equal(viewOf(remote).hosting, "remote")
    assert.equal("remote" in viewOf(remote), false)
    assert.equal(await runModule(member, request, signal()), "remote")
    installed.modules = [{ ...remote, connections: [] }]
    await assert.rejects(runModule(member, request, signal()), /remote runner not permitted/)
  } finally {
    installed.modules = [manifest]
  }
})

void test("run drops results after revision revocation and terminates on abort or timeout", async (t) => {
  runner = async () => {
    current = false
    return "stale"
  }
  try {
    await assert.rejects(runModule(member, request, signal()), /No longer current/)
  } finally {
    current = true
  }
  try {
    const controller = new AbortController()
    runner = async () => {
      controller.abort(new Error("Cancelled"))
      return new Promise<string>(() => {})
    }
    await assert.rejects(runModule(member, request, controller.signal), /Cancelled/)

    t.mock.timers.enable({ apis: ["setTimeout"] })
    const { promise: entered, resolve } = Promise.withResolvers<AbortSignal>()
    runner = async (signal) => {
      resolve(signal)
      return new Promise<string>(() => {})
    }
    const run = runModule(member, request, signal())
    const runSignal = await entered
    t.mock.timers.tick(30_000)
    await assert.rejects(run, /timed out/)
    assert.equal(runSignal.aborted, true)
  } finally {
    runner = async () => "ok"
  }
})
