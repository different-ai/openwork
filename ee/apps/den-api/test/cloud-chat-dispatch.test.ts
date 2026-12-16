import assert from "node:assert/strict"
import test from "node:test"
import { createFakeProvider } from "@openwork/sandbox/testing"
import { registeredSandbox, sandboxDirectory } from "../src/computers/chat-sandboxes.js"
import type { ComputerExecution, ComputerToolCall, ListedComputer } from "@openwork/types/den/computers"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createCloudChatDispatch, managedWorkspace } from "../src/computers/cloud-chat-dispatch.js"
import { ManagedSandboxFailure, type ManagedSandbox } from "../src/computers/managed-sandbox.js"
import type { CloudActor } from "../src/remote-sessions/cloud-actor.js"

const actor: CloudActor = {
  organizationId: createDenTypeId("organization"), userId: createDenTypeId("user"), memberId: createDenTypeId("member"),
}
const targetId = createDenTypeId("remoteDevice")
const sourceId = createDenTypeId("remoteDevice")
const root = "/private/synthetic"
const other = "/private/alternate"
const base = { sessionId: "ses_fixture", revision: "selection-1", callId: "call-1", computerId: targetId }
const readCall: ComputerToolCall = { tool: "read", input: { path: "/shared/notes.txt" } }

function target(overrides: Partial<ListedComputer> = {}): ListedComputer {
  return {
    id: targetId, label: "Example desktop", ownerMemberId: actor.memberId, kind: "member_machine", provider: "other",
    availability: "online", state: "online", lastSeenAt: null, access: null,
    reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", folders: [root, other], writableFolders: [root] } },
    ...overrides,
  }
}

function fixture(computers: ListedComputer[], execution: ComputerExecution = { state: "running", id: "command-1", expiresAt: "" }) {
  const calls: ComputerToolCall[] = []
  const followed: string[] = []
  const dispatch = createCloudChatDispatch({
    cloudChatSource: (memberId) => ({ id: sourceId, computer: { id: sourceId, kind: "cloud_sandbox", provider: "other", label: "Cloud chats", ownerMemberId: memberId, availability: "online" } }),
    listComputers: async ({ source }) => ({ self: source?.computer ?? null, computers }),
    runComputerTool: async ({ source }, id, call, _waitMs, _signal, expectedScope) => {
      assert.equal(source?.id, sourceId)
      assert.equal(id, targetId)
      assert.deepEqual(expectedScope, { surface: "sandbox", folders: [root, other], writableFolders: [root] })
      calls.push(call)
      return execution
    },
    followComputerCommand: async ({ source }, id) => {
      assert.equal(source?.id, sourceId)
      followed.push(id)
      return { state: "done", id, output: `${root}/notes.txt\n${other}`, truncated: false, exitCode: 0 }
    },
  })
  return { dispatch, calls, followed }
}

test("sandbox listing does not wake; selected workspace alone receives files and commands", async () => {
  let writes = 0
  const provider = createFakeProvider({
    onOperation: op => { if (op.name === "files.write") writes++ },
    onRun: spec => ({ stdout: spec.cwd ?? "", stderr: "", exitCode: 0 }),
  })
  const records = ["first", "second"].map(idempotencyKey => provider.fake.seed({ idempotencyKey, state: "stopped" }))
  let revoked = false
  const sandboxes = sandboxDirectory(async () => revoked ? [] : records.map(record => ({
    label: record.id, identity: record.id, root: "/workspace", online: true,
    async acquire() {
      const handle = await provider.get({ providerId: provider.id, ref: { sandboxId: record.id } })
      assert.ok(handle)
      if (handle.state === "stopped") await provider.start(handle, { timeoutMs: 1000 })
      return { provider, handle: await provider.inspect(handle) }
    },
  })))
  const dispatch = createCloudChatDispatch({
    sandboxes, listComputers: async () => ({ self: null, computers: [] }),
    cloudChatSource: () => ({ id: sourceId, computer: target() }),
    runComputerTool: async () => assert.fail(), followComputerCommand: async () => assert.fail(),
  })
  assert.deepEqual(await dispatch.listChatComputers(actor, false), { computers: [] })
  const { computers } = await dispatch.listChatComputers(actor)
  assert.equal(provider.fake.count("start"), 0)
  const request = { ...base, computerId: computers[1].id, folder: "/shared", call: { tool: "write", input: { path: "/shared/test-artifact.md", content: "# Hello" } } }
  for (const other of [{ ...actor, memberId: createDenTypeId("member") }, { ...actor, organizationId: createDenTypeId("organization") }]) {
    await assert.rejects(dispatch.dispatchChatComputer(other, request))
  }
  assert.equal(provider.fake.count("start"), 0)
  await dispatch.dispatchChatComputer(actor, request)
  assert.equal(provider.fake.count("start", records[1].id), 1)
  assert.equal(provider.fake.count("start", records[0].id), 0)
  const bytes = await sandboxes.readFile(actor, request.computerId, request.call.input.path, new AbortController().signal)
  assert.equal(new TextDecoder().decode(bytes), "# Hello")
  const shell = await dispatch.dispatchChatComputer(actor, { ...request, call: { tool: "shell", input: { cwd: "/shared", command: "pwd" } } })
  assert.equal(shell.output, "/workspace")
  revoked = true
  await assert.rejects(dispatch.dispatchChatComputer(actor, request))
  assert.equal(writes, 1)
})

test("a provider ID cannot claim another sandbox; the provider must attest the registration before wake", async () => {
  const provider = createFakeProvider()
  const device = { id: targetId, label: "Build", externalId: "build" }
  const record = provider.fake.seed({ idempotencyKey: "build", state: "stopped", labels: { "openwork-cloud-chat": targetId } })
  assert.equal(await registeredSandbox(provider, { ...device, id: sourceId }, root), null)
  const target = await registeredSandbox(provider, device, root)
  assert.ok(target)
  assert.equal(provider.fake.count("start"), 0)
  const signal = new AbortController().signal
  assert.equal((await target.acquire(signal)).handle.ref.ref.sandboxId, record.id)
  assert.equal(provider.fake.count("start"), 1)
  provider.fake.setVisible(record.id, false)
  await assert.rejects(target.acquire(signal))
})

test("directory exposes only sandbox-granted personal machines and no host path", async () => {
  const { dispatch } = fixture([
    target(), target({ ownerMemberId: createDenTypeId("member") }), target({ kind: "registered_vm" }),
    target({ reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", folders: [] } } }),
    target({ reach: { outcome: "allow", route: "direct", scope: null } }),
  ])
  const { computers } = await dispatch.listChatComputers(actor)
  assert.deepEqual(computers.map(({ id, label, online, kind }) => ({ id, label, online, kind })), [
    { id: targetId, label: "Example desktop", online: true, kind: "member_machine" },
  ])
  assert.match(computers[0].folder, /^\/shared\/[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(computers).includes(root))
})

test("passes the full authorized scope with the translated call and follows without resending", async () => {
  const { dispatch, calls, followed } = fixture([target()])
  const { computers: [{ folder }] } = await dispatch.listChatComputers(actor)
  assert.deepEqual(await dispatch.dispatchChatComputer(actor, { ...base, folder, call: readCall }), {
    output: "/shared/notes.txt\n[shared folder]", truncated: false,
  })
  assert.deepEqual(calls, [{ tool: "read", input: { path: `${root}/notes.txt` } }])
  assert.deepEqual(followed, ["command-1"])
})

test("changed order, changed access, and missing bindings never dispatch", async () => {
  const computers = [target()]
  const { dispatch, calls } = fixture(computers)
  const { computers: [{ folder }] } = await dispatch.listChatComputers(actor)
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...base, call: readCall }), { status: 400, code: "invalid_computer_call" })
  for (const scope of [
    { folders: [other, root], writableFolders: [root] },
    { folders: [root, other], writableFolders: [] },
  ]) {
    computers[0] = target({ reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", ...scope } } })
    await assert.rejects(dispatch.dispatchChatComputer(actor, { ...base, folder, call: readCall }), { status: 409, code: "binding_changed" })
  }
  assert.deepEqual(calls, [])
})

test("invalid paths, offline Computers and cancellation never dispatch", async () => {
  const computers = [target()]
  const { dispatch, calls } = fixture(computers)
  const { computers: [{ folder }] } = await dispatch.listChatComputers(actor)
  const input = { ...base, folder, call: readCall }
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...input, call: { tool: "read", input: { path: "/shared-other/file" } } }), { code: "folder_not_shared" })
  await assert.rejects(dispatch.dispatchChatComputer(actor, input, AbortSignal.abort()), { code: "computer_canceled" })
  computers[0] = target({ availability: "offline" })
  await assert.rejects(dispatch.dispatchChatComputer(actor, input), { code: "computer_offline" })
  assert.deepEqual(calls, [])
})

test("unknown execution remains unknown and is never automatically followed or reissued", async () => {
  const { dispatch, calls, followed } = fixture([target()], { state: "unknown", id: "command-1", message: "Unknown" })
  const { computers: [{ folder }] } = await dispatch.listChatComputers(actor)
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...base, folder, call: readCall }), { code: "outcome_unknown" })
  assert.equal(calls.length, 1)
  assert.deepEqual(followed, [])
})

test("the managed sandbox is listed only when configured and runs in the member's own workspace", async () => {
  const executed: Array<{ workspace: string; call: ComputerToolCall }> = []
  const managed: ManagedSandbox = {
    execute: async ({ workspace, call }) => {
      executed.push({ workspace, call })
      return { output: "managed output", truncated: false }
    },
  }
  const services = {
    cloudChatSource: (memberId: CloudActor["memberId"]) => ({ id: sourceId, computer: { id: sourceId, kind: "cloud_sandbox" as const, provider: "other" as const, label: "Cloud chats", ownerMemberId: memberId, availability: "online" as const } }),
    listComputers: async () => ({ self: null, computers: [target()] }),
    runComputerTool: async () => assert.fail("The managed sandbox must not use a registered Computer"),
    followComputerCommand: async () => assert.fail("The managed sandbox must not use a registered Computer"),
  }
  const call = { sessionId: "ses_fixture", revision: "selection-1", callId: "call-1", computerId: "managed", folder: "/shared", call: readCall }

  const off = createCloudChatDispatch(services)
  assert.deepEqual((await off.listChatComputers(actor)).computers.map(({ id }) => id), [targetId])
  await assert.rejects(off.dispatchChatComputer(actor, call), { status: 403, code: "computer_not_allowed" })
  const unset = createCloudChatDispatch({ ...services, managedSandbox: () => null })
  assert.deepEqual((await unset.listChatComputers(actor)).computers.map(({ id }) => id), [targetId])
  await assert.rejects(unset.dispatchChatComputer(actor, call), { status: 403, code: "computer_not_allowed" })

  const on = createCloudChatDispatch({ ...services, managedSandbox: () => managed })
  const { computers } = await on.listChatComputers(actor)
  assert.deepEqual(computers[0], { id: "managed", label: "Cloud sandbox", kind: "cloud_sandbox", online: true, folder: "/shared" })
  assert.deepEqual(computers.map(({ id }) => id), ["managed", targetId])
  assert.equal(executed.length, 0)
  assert.deepEqual(await on.dispatchChatComputer(actor, call), { output: "managed output", truncated: false })
  assert.deepEqual(executed, [{ workspace: `${actor.organizationId}/${actor.memberId}`, call: readCall }])
  assert.equal(managedWorkspace({ ...actor, memberId: createDenTypeId("member") }) === managedWorkspace(actor), false)

  await assert.rejects(on.dispatchChatComputer(actor, { ...call, call: { tool: "read", input: { path: "/etc/passwd" } } }), { status: 403, code: "folder_not_shared" })
  await assert.rejects(on.dispatchChatComputer(actor, { ...call, call: { tool: "shell", input: { command: "ls", cwd: "/etc" } } }), { status: 403, code: "folder_not_shared" })
  await assert.rejects(on.dispatchChatComputer(actor, { ...call, folder: `/shared/${"a".repeat(64)}` }), { status: 400 })
  await assert.rejects(on.dispatchChatComputer(actor, { ...call, computerId: targetId }), { status: 400 })
  assert.equal(executed.length, 1)

  const failing = createCloudChatDispatch({ ...services, managedSandbox: () => ({
    execute: async () => { throw new ManagedSandboxFailure(409, "workspace_too_large", "Too large.") },
  }) })
  await assert.rejects(failing.dispatchChatComputer(actor, call), { status: 409, code: "workspace_too_large", message: "Too large." })
})
