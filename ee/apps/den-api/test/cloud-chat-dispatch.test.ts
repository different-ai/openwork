import assert from "node:assert/strict"
import test from "node:test"
import { computerActionForToolCall } from "@openwork/computers"
import { createFakeProvider } from "@openwork/sandbox/testing"
import { createSandboxToolHost, SandboxToolError } from "@openwork/sandbox/tool-host"
import type { ComputerSharingSettings } from "@openwork/types/computer-sharing"
import type { ComputerExecution, ComputerToolCall, ListedComputer } from "@openwork/types/den/computers"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { runIncomingAssignment } from "../../../../apps/server/src/computers/incoming-runner.js"
import { incomingFolderGrant } from "../../../../apps/server/src/computers/sharing-settings.js"
import { registeredSandbox, sandboxDirectory } from "../src/computers/chat-sandboxes.js"
import { createCloudChatDispatch, managedWorkspace } from "../src/computers/cloud-chat-dispatch.js"
import { cloudChatSource } from "../src/computers/cloud-chat-source.js"
import { MANAGED_FILE_OPEN_LIMIT, ManagedSandboxFailure, type ManagedSandbox } from "../src/computers/managed-sandbox.js"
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

test("a missing or oversized preview is distinct from an offline sandbox", async () => {
  const provider = createFakeProvider()
  const record = provider.fake.seed({ idempotencyKey: "preview", state: "running" })
  const handle = await provider.get({ providerId: provider.id, ref: { sandboxId: record.id } })
  assert.ok(handle)
  let online = true
  const directory = sandboxDirectory(async () => [{
    label: "Preview", identity: record.id, root, online, acquire: async () => ({ provider, handle }),
  }])
  const [{ id }] = await directory.entries(actor)
  const open = () => directory.readFile(actor, id, "/shared/sample.mp4", new AbortController().signal)
  await assert.rejects(open(), { code: "file_not_found", status: 409 })
  const files = provider.blocks?.files
  assert.ok(files)
  files.stat = async () => ({ size: MANAGED_FILE_OPEN_LIMIT + 1, kind: "file" })
  await assert.rejects(open(), { code: "file_too_large" })
  assert.equal(provider.fake.count("files.read"), 0)
  files.stat = async () => ({ size: MANAGED_FILE_OPEN_LIMIT, kind: "file" })
  files.read = async () => new Uint8Array(MANAGED_FILE_OPEN_LIMIT + 1)
  await assert.rejects(open(), { code: "file_too_large" })
  online = false
  await assert.rejects(open(), { code: "computer_offline" })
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

test("legacy Desktop scopes reject explicit personal paths and still translate /shared", async () => {
  const { dispatch, calls } = fixture([target()])
  const { computers: [{ folder }] } = await dispatch.listChatComputers(actor)
  for (const path of [`${root}/notes.txt`, `${other}/notes.txt`]) {
    await assert.rejects(dispatch.dispatchChatComputer(actor, { ...base, folder, call: { tool: "read", input: { path } } }), {
      status: 403, code: "folder_not_shared", message: "Use a path inside /shared.",
    })
  }
  assert.deepEqual(calls, [])
  await dispatch.dispatchChatComputer(actor, { ...base, folder, call: readCall })
  assert.deepEqual(calls, [{ tool: "read", input: { path: `${root}/notes.txt` } }])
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

const shared = "/shared"
const shellCall = (command: string): ComputerToolCall => ({ tool: "shell", input: { command, cwd: shared } })
const writeCall: ComputerToolCall = { tool: "write", input: { path: "/shared/notes.txt", content: "fixture text" } }
const missingPath = "That path does not exist on this computer."
const privateDiagnostic = "runner diagnostic: /private/fixture.log"
const routes = ["member_machine", "cloud_sandbox"] as const

function parityFixture() {
  const sandboxRoot = "/workspace"
  function shellResult(command: string) {
    switch (command) {
      case "printf ok": return { stdout: "ok", stderr: "", exitCode: 0 }
      case "exit 7": return { stdout: "partial", stderr: "fixture stderr", exitCode: 7 }
      case "printf large": return { stdout: "é".repeat(18_000), stderr: "", exitCode: 0 }
      case "printf lost": throw new Error(privateDiagnostic)
      case "printf unsafe": throw new SandboxToolError(`${missingPath} ${privateDiagnostic}`)
      default: assert.fail(`Unexpected shell fixture: ${command}`)
    }
  }
  const operations = { member_machine: [] as string[], cloud_sandbox: [] as string[] }
  const makeProvider = (kind: typeof routes[number], cwd: string) => createFakeProvider({
    onOperation: ({ name }) => { operations[kind].push(name) },
    onRun(spec) {
      assert.equal(spec.cwd, cwd)
      return shellResult(spec.command)
    },
  })
  const desktopProvider = makeProvider("member_machine", shared)
  const provider = makeProvider("cloud_sandbox", sandboxRoot)
  const desktopRecord = desktopProvider.fake.seed({ idempotencyKey: "desktop", state: "running" })
  const desktopHost = createSandboxToolHost({
    provider: desktopProvider, cwd: shared,
    async acquire() {
      const handle = await desktopProvider.get({ providerId: desktopProvider.id, ref: { sandboxId: desktopRecord.id } })
      assert.ok(handle)
      return handle
    },
  })
  const device = { id: createDenTypeId("remoteDevice"), label: "Provider fixture", externalId: "provider" }
  provider.fake.seed({ idempotencyKey: device.externalId, state: "running", labels: { "openwork-cloud-chat": device.id } })
  const sandboxes = sandboxDirectory(async () => {
    const registered = await registeredSandbox(provider, device, sandboxRoot)
    assert.ok(registered)
    return [registered]
  })
  const settings: ComputerSharingSettings & { workspaceKey: string } = {
    enabled: true, folders: [], sources: [{ kind: "computer", id: cloudChatSource(actor.memberId).id }], workspaceKey: "fixture",
  }
  const desktopScope = () => {
    const grant = incomingFolderGrant(settings.folders, true)
    assert.ok(grant)
    return { surface: "sandbox" as const, ...grant }
  }
  const submitted: ComputerToolCall[] = []
  const followed: string[] = []
  const completions = new Map<string, ComputerExecution>()
  const dispatch = createCloudChatDispatch({
    cloudChatSource, sandboxes,
    listComputers: async () => ({ self: null, computers: [target({ reach: { outcome: "allow", route: "checked", scope: desktopScope() } })] }),
    runComputerTool: async ({ source }, id, call, _waitMs, signal, scope) => {
      assert.equal(id, targetId)
      assert.ok(source && scope?.surface === "sandbox")
      assert.deepEqual(scope, desktopScope())
      submitted.push(call)
      const commandId = `command-${submitted.length}`
      const expiresAt = new Date(Date.now() + 10_000).toISOString()
      const completed = await runIncomingAssignment({ id: commandId, source: source.computer, action: computerActionForToolCall(call), call, scope, expiresAt }, settings, {
        run: (call, _folders, signal) => desktopHost.execute(call.tool, call.input, { sessionID: "", signal }),
      }, signal ?? new AbortController().signal)
      if (completed.status === "done") {
        const { exitCode, output, truncated } = completed
        completions.set(commandId, { state: "done", id: commandId, exitCode, output, truncated })
      } else if (completed.status === "failed") {
        completions.set(commandId, { state: "failed", id: commandId, error: completed.error })
      } else {
        assert.fail(`Desktop fixture refused the assignment: ${completed.code}`)
      }
      if (call.tool === "shell" && call.input.command === "printf lost") {
        completions.set(commandId, { state: "unknown", id: commandId, message: privateDiagnostic })
      }
      return { state: "running", id: commandId, expiresAt }
    },
    followComputerCommand: async (_caller, id) => {
      followed.push(id)
      return completions.get(id) ?? null
    },
  })
  async function binding(kind: typeof routes[number], revision = base.revision) {
    const { computers } = await dispatch.listChatComputers(actor)
    const selected = computers.find(computer => computer.kind === kind)
    assert.ok(selected)
    return { ...base, computerId: selected.id, folder: selected.folder, revision }
  }
  return { dispatch, binding, settings, operations, submitted, followed }
}

test("registered Desktop and provider sandbox dispatch agree on tool results", async (t) => {
  const fixture = parityFixture()
  const bindings = await Promise.all(routes.map(kind => fixture.binding(kind)))
  const cases: { name: string; call: ComputerToolCall; expected: { output?: string; exitCode?: number; truncated: boolean } }[] = [
    { name: "write", call: writeCall, expected: { output: "Guest file written.", truncated: false } },
    { name: "edit", call: { tool: "edit", input: { path: "/shared/notes.txt", oldString: "fixture", newString: "updated" } }, expected: { output: "Replaced 1 occurrence in the guest file.", truncated: false } },
    { name: "read", call: readCall, expected: { output: "1: updated text", truncated: false } },
    { name: "successful shell keeps exit code zero", call: shellCall("printf ok"), expected: { output: "ok", exitCode: 0, truncated: false } },
    { name: "failed shell keeps exit code, text prefix, and stderr", call: shellCall("exit 7"), expected: { output: "Exited with code 7.\npartial\n[stderr]\nfixture stderr", exitCode: 7, truncated: false } },
    { name: "oversized UTF-8 shell output keeps its truncation flag", call: shellCall("printf large"), expected: { exitCode: 0, truncated: true } },
  ]
  for (const [index, { name, call, expected }] of cases.entries()) {
    await t.test(name, async () => {
      const results = []
      for (const [route, binding] of bindings.entries()) {
        results.push(await fixture.dispatch.dispatchChatComputer(actor, { ...binding, callId: `parity-${route}-${index}`, call }))
      }
      assert.deepEqual(results[0], results[1])
      for (const result of results) {
        const { output, ...metadata } = result
        const { output: expectedOutput, ...expectedMetadata } = expected
        assert.deepEqual(metadata, expectedMetadata)
        if (expectedOutput !== undefined) assert.equal(output, expectedOutput)
        else {
          assert.ok(output.startsWith("é"))
          assert.match(output, /\[Sandbox output truncated\]$/)
          assert.ok(!output.includes("\uFFFD"))
        }
      }
    })
  }
  assert.deepEqual(fixture.submitted, cases.map(({ call }) => call))
  assert.deepEqual(fixture.followed, cases.map((_, index) => `command-${index + 1}`))
})

test("Desktop keeps the private workspace writable when personal grants change and rejects stale bindings", async () => {
  const { dispatch, binding, settings, submitted } = parityFixture()
  const initial = await binding("member_machine")
  await dispatch.dispatchChatComputer(actor, { ...initial, call: writeCall })

  const readOnly = { path: root, access: "read" as const }
  const editable = { path: other, access: "edit" as const }
  const grants = [
    { folders: [readOnly], writableFolders: [] },
    { folders: [readOnly, editable], writableFolders: [other] },
    { folders: [editable, readOnly], writableFolders: [other] },
  ]
  let previous = initial
  for (const [index, { folders, writableFolders }] of grants.entries()) {
    settings.folders = folders
    const personal = folders.map(({ path }) => path)
    assert.deepEqual(incomingFolderGrant(folders, true), { folders: [shared, ...personal], writableFolders: [shared, ...writableFolders] })
    assert.deepEqual(incomingFolderGrant(folders, false), { folders: personal, writableFolders })
    const before = submitted.length
    await assert.rejects(dispatch.dispatchChatComputer(actor, { ...previous, call: readCall }), { status: 409, code: "binding_changed" })
    assert.equal(submitted.length, before)
    const current = await binding("member_machine", `reselected-${index + 1}`)
    assert.notEqual(current.folder, previous.folder)
    assert.deepEqual(await dispatch.dispatchChatComputer(actor, { ...current, call: readCall }), { output: "1: fixture text", truncated: false })
    assert.deepEqual(submitted.at(-1), readCall)
    await dispatch.dispatchChatComputer(actor, { ...current, call: writeCall })
    assert.deepEqual(submitted.at(-1), writeCall)
    previous = current
  }
})

test("explicit personal paths stay inside their Desktop grants with read-only access enforced before dispatch", async () => {
  const { dispatch, binding, settings, submitted, operations } = parityFixture()
  const path = `${root}/notes.txt`
  const read: ComputerToolCall = { tool: "read", input: { path } }
  const write: ComputerToolCall = { tool: "write", input: { path, content: `personal text at ${root}` } }
  const edit: ComputerToolCall = { tool: "edit", input: { path, oldString: "personal", newString: "changed" } }
  settings.folders = [{ path: root, access: "edit" }]
  const editable = await binding("member_machine")
  await dispatch.dispatchChatComputer(actor, { ...editable, call: write })

  settings.folders = [{ path: root, access: "read" }]
  const readOnly = await binding("member_machine", "read-only")
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...editable, call: read }), { status: 409, code: "binding_changed" })
  assert.deepEqual(await dispatch.dispatchChatComputer(actor, { ...readOnly, call: read }), {
    output: "1: personal text at [shared folder]", truncated: false,
  })
  assert.deepEqual(submitted, [write, read])

  for (const call of [write, edit]) {
    await assert.rejects(dispatch.dispatchChatComputer(actor, { ...readOnly, call }), { status: 403, code: "folder_read_only" })
  }
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...readOnly, call: { tool: "read", input: { path: `${root}-other/notes.txt` } } }), {
    status: 403, code: "folder_not_shared",
  })
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...readOnly, call: { tool: "read", input: { path: `${root}/../notes.txt` } } }), {
    status: 400, code: "invalid_computer_call",
  })
  const providerBinding = await binding("cloud_sandbox")
  const providerOperations = operations.cloud_sandbox.length
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...providerBinding, call: read }), { status: 403, code: "folder_not_shared" })
  assert.deepEqual(submitted, [write, read])
  assert.equal(operations.cloud_sandbox.length, providerOperations)
  const { computers } = await dispatch.listChatComputers(actor)
  assert.ok(!JSON.stringify(computers).includes(root))
})

test("registered routes preserve known tool failures and never replay unknown outcomes", async (t) => {
  for (const kind of routes) {
    await t.test(kind, async () => {
      const { dispatch, binding, operations, submitted, followed } = parityFixture()
      const selected = await binding(kind)
      await assert.rejects(dispatch.dispatchChatComputer(actor, { ...selected, call: readCall }), {
        status: 409, code: "tool_failed", message: missingPath,
      })
      await assert.rejects(dispatch.dispatchChatComputer(actor, { ...selected, callId: "call-lost", call: shellCall("printf lost") }), {
        status: 409, code: "outcome_unknown", message: /^(?!.*runner diagnostic:).*did not confirm/,
      })
      assert.deepEqual(operations[kind].filter(name => name === "files.stat" || name === "run"), ["files.stat", "run"])
      assert.equal(submitted.length, kind === "member_machine" ? 2 : 0)
      assert.deepEqual(followed, kind === "member_machine" ? ["command-1", "command-2"] : [])
    })
  }
})

test("Desktop does not forward runner diagnostics even when prefixed by an allowlisted tool message", async () => {
  const { dispatch, binding } = parityFixture()
  await assert.rejects(dispatch.dispatchChatComputer(actor, { ...await binding("member_machine"), call: shellCall("printf unsafe") }), {
    status: 409, code: "tool_failed",
    message: "The sandbox tool could not finish this call. Check the requested file or tool input before trying again.",
  })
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
