import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { gzipSync } from "node:zlib"
import type { RunResult, RunSpec, SandboxFiles, SandboxHandle, SandboxProvider } from "@openwork/sandbox"
import { createFakeProvider } from "@openwork/sandbox/testing"
import { createSandboxToolHost, SandboxToolError } from "@openwork/sandbox/tool-host"
import type { ComputerToolCall } from "@openwork/types/den/computers"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { sandboxDirectory } from "../src/computers/chat-sandboxes.js"
import {
  MANAGED_FILE_OPEN_LIMIT, ManagedSandboxFailure, createManagedSandbox, manifestKey, type WorkspaceBlobs, type WorkspaceLimits,
} from "../src/computers/managed-sandbox.js"
import { readArchivedFile } from "../src/computers/workspace-archive.js"

const workspace = "org_fixture/mem_fixture"
const state = "/var/lib/openwork-workspace"
const timeout = { timeoutMs: 1_000 }
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const write = (path: string, content: string): ComputerToolCall => ({ tool: "write", input: { path, content } })
const read = (path: string): ComputerToolCall => ({ tool: "read", input: { path } })
const shell = (command: string): ComputerToolCall => ({ tool: "shell", input: { command, cwd: "/shared" } })

function memoryBlobs() {
  const stored = new Map<string, Uint8Array>()
  const puts: string[] = []
  const blobs: WorkspaceBlobs = {
    async put(key, bytes) { puts.push(key); stored.set(key, bytes.slice()) },
    async get(key) { return stored.get(key)?.slice() ?? null },
    async delete(key) { stored.delete(key) },
  }
  return { blobs, stored, puts }
}

function fixture(limits?: WorkspaceLimits) {
  const shared = new Map<string, Set<string>>()
  let running = ""
  const commands: string[] = []
  const fake = createFakeProvider({
    onOperation: ({ name, sandboxId }) => { if (name === "run" && sandboxId) running = sandboxId },
    onRun: spec => {
      commands.push(spec.command)
      return guestRun(running, spec)
    },
  })
  const guestFiles = fake.blocks?.files
  assert.ok(guestFiles)
  const handleOf = (sandboxId: string): SandboxHandle => ({ ref: { providerId: fake.id, ref: { sandboxId } }, state: "running", region: null, observedAt: 0 })
  const sandboxOf = (handle: SandboxHandle) => handle.ref.ref.sandboxId ?? ""
  const visible = (handle: SandboxHandle, path: string) => !path.startsWith("/shared/") || shared.get(sandboxOf(handle))?.has(path) === true
  const files: SandboxFiles = {
    async read(handle, path, opts) {
      if (!visible(handle, path)) throw new Error("file not found")
      return guestFiles.read(handle, path, opts)
    },
    async write(handle, path, bytes, opts) {
      await guestFiles.write(handle, path, bytes, opts)
      if (path.startsWith("/shared/")) shared.set(sandboxOf(handle), (shared.get(sandboxOf(handle)) ?? new Set()).add(path))
    },
    async stat(handle, path, opts) {
      return visible(handle, path) ? guestFiles.stat(handle, path, opts) : null
    },
  }

  async function guestRun(sandboxId: string, spec: RunSpec): Promise<RunResult> {
    const handle = handleOf(sandboxId)
    const done = (stdout = ""): RunResult => ({ exitCode: 0, stdout, stderr: "" })
    const fingerprinting = spec.command.includes("tar -cf - ")
    const packing = !fingerprinting && spec.command.includes("tar -cf ")
    if (packing || fingerprinting) {
      const paths = [...shared.get(sandboxId) ?? []].sort()
      const entries: Array<{ path: string; content: string }> = []
      for (const path of paths) entries.push({ path, content: Buffer.from(await guestFiles.read(handle, path, timeout)).toString("base64") })
      if (!packing) return done(`${sha256(Buffer.from(JSON.stringify(entries)))}  -\n`)
      const maxFiles = Number(/-le (\d+) \] \|\| exit 66/.exec(spec.command)?.[1])
      const maxBytes = Number(/-le (\d+) \] \|\| exit 67/.exec(spec.command)?.[1])
      const sizes = entries.map(entry => Buffer.from(entry.content, "base64").byteLength)
      if (entries.length > maxFiles) return { exitCode: 66, stdout: "", stderr: "" }
      if (sizes.reduce((total, size) => total + size, 0) > maxBytes) return { exitCode: 67, stdout: "", stderr: "" }
      const tar = Buffer.from(JSON.stringify(entries))
      const archive = Buffer.concat([Buffer.from("gz:"), tar])
      const relative = (path: string) => `./${path.slice("/shared/".length)}`
      const listing = [
        ...entries.map((entry, index) => `${sizes[index]} ${relative(entry.path)}`), "",
        ...entries.map(entry => `${sha256(Buffer.from(entry.content, "base64"))}  ${relative(entry.path)}`), "",
      ].join("\n")
      await guestFiles.write(handle, `${state}/listing`, Buffer.from(entries.length ? listing : "\n"), timeout)
      await guestFiles.write(handle, `${state}/workspace.tar.gz`, archive, timeout)
      return done(`${sha256(tar)} ${sha256(archive)}\n`)
    }
    if (spec.command.includes("-mindepth 1 -delete")) {
      const restored = new Set<string>()
      if (spec.command.includes("tar -xzf")) {
        const archive = Buffer.from(await guestFiles.read(handle, "/tmp/openwork-workspace.tar.gz", timeout)).subarray(3).toString()
        const entries: Array<{ path: string; content: string }> = JSON.parse(archive)
        for (const entry of entries) {
          await guestFiles.write(handle, entry.path, Buffer.from(entry.content, "base64"), timeout)
          restored.add(entry.path)
        }
      }
      shared.set(sandboxId, restored)
      return done()
    }
    if (spec.command === "exit 7") return { exitCode: 7, stdout: "hello", stderr: "reason" }
    if (spec.command === "large output") return { exitCode: 7, stdout: "界".repeat(12_000), stderr: "" }
    if (spec.command === "transport failure") throw new Error("raw provider diagnostic")
    return done()
  }

  const provider: SandboxProvider = { ...fake, blocks: { ...fake.blocks, files } }
  const store = memoryBlobs()
  const sandbox = createManagedSandbox({
    provider, blobs: store.blobs, scope: "unit", limits,
    createToolHost: createSandboxToolHost,
    isToolFailure: error => error instanceof SandboxToolError,
  })
  const run = (call: ComputerToolCall, target = workspace) => sandbox.execute({ workspace: target, call })
  const manifest = (target = workspace) => {
    const bytes = store.stored.get(manifestKey(target))
    return bytes ? JSON.parse(Buffer.from(bytes).toString()) : null
  }
  const guest = () => {
    const [record] = fake.fake.sandboxes().filter(candidate => candidate.state !== "missing")
    assert.ok(record)
    return handleOf(record.id)
  }
  const marker = async () => Buffer.from(await guestFiles.read(guest(), `${state}/generation`, timeout)).toString()
  return { fake, provider, sandbox, run, manifest, guest, marker, commands, ...store }
}

async function refused(work: Promise<unknown>, code: string, status = 409) {
  await assert.rejects(work, error => {
    assert.ok(error instanceof ManagedSandboxFailure)
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    return true
  })
}

function tarEntry(name: string, body: Uint8Array, type = "0", prefix = "", magic = "ustar\u000000") {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100)
  header.write("0000644\0", 100)
  header.write(body.byteLength.toString(8).padStart(11, "0") + "\0", 124)
  header.write(type, 156)
  header.write(magic, 257)
  header.write(prefix, 345, 155)
  return Buffer.concat([header, body, Buffer.alloc((512 - body.byteLength % 512) % 512)])
}

function storedWorkspace(files: Record<string, Uint8Array>, entries: Buffer[]) {
  const store = memoryBlobs()
  const archive = gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]))
  const key = `${workspace}/generation-3.tar.gz`
  store.stored.set(key, archive)
  store.stored.set(manifestKey(workspace), Buffer.from(JSON.stringify({
    version: 1, workspace, generation: 3, fingerprint: sha256(Buffer.from("tar")), savedAt: new Date(0).toISOString(),
    archive: { key, size: archive.byteLength, sha256: sha256(archive) },
    files: Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.byteLength, sha256: sha256(bytes) })),
  })))
  const fake = createFakeProvider()
  const sandbox = createManagedSandbox({
    provider: fake, blobs: store.blobs, scope: "unit", createToolHost: createSandboxToolHost, isToolFailure: error => error instanceof SandboxToolError,
  })
  return { ...store, fake, sandbox, key }
}

test("no guest exists until a call needs one, and a write is durable before it reports success", async () => {
  const { fake, run, manifest, stored, marker } = fixture()
  assert.equal(fake.fake.count("create"), 0)
  assert.equal(fake.fake.count("find"), 0)
  assert.deepEqual(await run(write("/shared/notes.txt", "kept")), { output: "Guest file written.", truncated: false })
  assert.equal(fake.fake.count("create"), 1)
  const saved = manifest()
  assert.deepEqual({ ...saved, savedAt: null, fingerprint: null }, {
    version: 1, workspace, generation: 1, fingerprint: null, savedAt: null,
    archive: { key: `${workspace}/generation-1.tar.gz`, size: saved.archive.size, sha256: saved.archive.sha256 },
    files: [{ path: "notes.txt", size: 4, sha256: sha256(Buffer.from("kept")) }],
  })
  const archive = stored.get(saved.archive.key)
  assert.ok(archive)
  assert.equal(sha256(archive), saved.archive.sha256)
  assert.equal(archive.byteLength, saved.archive.size)
  assert.equal(await marker(), "1")
})

test("reads and commands that change nothing do not store a new generation", async () => {
  const { run, manifest, puts, commands } = fixture()
  await run(write("/shared/notes.txt", "kept"))
  const before = [...puts]
  const ran = commands.length
  assert.match((await run(read("/shared/notes.txt"))).output, /^1: kept$/)
  assert.equal(commands.length, ran)
  await run(shell("true"))
  assert.deepEqual(commands.slice(ran).map(command => command.split("\n").at(-1)), ["true", "tar -cf - . | sha256sum"])
  assert.deepEqual(puts, before)
  assert.equal(manifest().generation, 1)
  await run(write("/shared/notes.txt", "changed"))
  assert.equal(manifest().generation, 2)
  assert.deepEqual(puts.slice(before.length), [`${workspace}/generation-2.tar.gz`, manifestKey(workspace)])
})

test("managed shell preserves exit codes, stderr, and truncation without surfacing raw host failures", async () => {
  const { run } = fixture()
  assert.deepEqual(await run(shell("true")), { output: "", truncated: false, exitCode: 0 })
  assert.deepEqual(await run(shell("exit 7")), { output: "Exited with code 7.\nhello\n[stderr]\nreason", truncated: false, exitCode: 7 })
  const result = await run(shell("large output"))
  assert.equal(result.exitCode, 7)
  assert.equal(result.truncated, true)
  assert.match(result.output, /^Exited with code 7\.\n界+[\s\S]*\[Sandbox output truncated\]$/)
  await assert.rejects(run(shell("transport failure")), {
    code: "sandbox_operation_failed",
    message: "The Cloud sandbox couldn't finish the operation; check the file or folder before trying it again.",
  })
})

test("managed storage failures distinguish a completed change from an unconfirmed save", async () => {
  const { run, blobs, sandbox } = fixture()
  blobs.put = async () => { throw new Error("raw storage diagnostic") }
  await assert.rejects(run(write("/shared/notes.txt", "still in the guest")), {
    code: "workspace_not_saved",
    message: "The change ran in the Cloud sandbox but its save could not be confirmed and can be lost.",
  })
  assert.deepEqual(await sandbox.readFile({ workspace, path: "/shared/notes.txt" }), new TextEncoder().encode("still in the guest"))
})

test("provider tools preserve path-like content and return structured shell status and safe failures", async () => {
  const actor = {
    organizationId: createDenTypeId("organization"), userId: createDenTypeId("user"), memberId: createDenTypeId("member"),
  }
  const root = "/workspace"
  const command = "printf '%s' /shared/notes.txt"
  const note = `Literal ${root}/notes.txt and /shared/notes.txt`
  const provider = createFakeProvider({
    onRun: spec => {
      if (spec.command === "transport failure") throw new Error("raw provider diagnostic")
      if (spec.command === "exit 7") return { exitCode: 7, stdout: "界".repeat(12_000), stderr: "" }
      if (spec.command === command) {
        assert.equal(spec.cwd, `${root}/subdir`)
        return { exitCode: 0, stdout: "/shared/notes.txt", stderr: "" }
      }
      return { exitCode: 0, stdout: `${root}/notes.txt:1:${note}\n`, stderr: "" }
    },
  })
  const record = provider.fake.seed({ idempotencyKey: "fixture", state: "running" })
  const handle = await provider.get({ providerId: provider.id, ref: { sandboxId: record.id } })
  assert.ok(handle)
  const directory = sandboxDirectory(async () => [{ identity: "fixture", root, label: "Fixture", online: true, acquire: async () => ({ provider, handle }) }])
  const [{ id }] = await directory.entries(actor)
  const signal = new AbortController().signal
  const run = (call: ComputerToolCall) => directory.execute(actor, id, call, signal)

  assert.deepEqual(await run({ tool: "shell", input: { cwd: "/shared/subdir", command } }), { output: "/shared/notes.txt", truncated: false, exitCode: 0 })
  const failure = await run(shell("exit 7"))
  assert.equal(failure.exitCode, 7)
  assert.equal(failure.truncated, true)
  assert.match(failure.output, /^Exited with code 7\.\n界+[\s\S]*\[Sandbox output truncated\]$/)
  await run(write("/shared/notes.txt", note))
  assert.deepEqual(await run(read("/shared/notes.txt")), { output: `1: ${note}`, truncated: false })
  assert.deepEqual(await directory.readFile(actor, id, "/shared/notes.txt", signal), new TextEncoder().encode(note))
  assert.equal((await run({ tool: "grep", input: { path: "/shared", pattern: "Literal" } })).output.trimEnd(), `/shared/notes.txt:1:${note}`)
  await assert.rejects(run(read("/shared/missing.txt")), {
    code: "tool_failed", message: "That path does not exist on this computer.",
  })
  await assert.rejects(run(shell("transport failure")), {
    code: "outcome_unknown", message: "The sandbox did not confirm the result.",
  })
})

test("a destroyed guest is replaced and restored from the stored generation", async () => {
  const { fake, provider, run, manifest, guest, marker, stored } = fixture()
  await run(write("/shared/notes.txt", "survives"))
  await run(write("/shared/second.txt", "also"))
  assert.deepEqual([...stored.keys()].sort(), [`${workspace}/generation-2.tar.gz`, manifestKey(workspace)])
  const first = guest()
  await provider.destroy(first, timeout)
  assert.match((await run(read("/shared/notes.txt"))).output, /^1: survives$/)
  assert.match((await run(read("/shared/second.txt"))).output, /^1: also$/)
  assert.notEqual(guest().ref.ref.sandboxId, first.ref.ref.sandboxId)
  assert.equal(fake.fake.count("create"), 2)
  assert.equal(manifest().generation, 2)
  assert.equal(await marker(), "2")
})

test("a stopped guest is started again without a restore", async () => {
  const { fake, provider, run, guest, commands } = fixture()
  await run(write("/shared/notes.txt", "kept"))
  await provider.stop(guest(), timeout)
  const before = commands.length
  assert.match((await run(read("/shared/notes.txt"))).output, /^1: kept$/)
  assert.equal(fake.fake.count("create"), 1)
  assert.equal(fake.fake.count("start"), 1)
  assert.equal(commands.length, before)
})

test("a guest whose marker disagrees with storage is wiped back to the stored files", async () => {
  const { run, stored, marker, fake } = fixture()
  await run(write("/shared/notes.txt", "stale"))
  stored.clear()
  await refused(run(read("/shared/notes.txt")), "tool_failed")
  assert.equal(await marker(), "0")
  assert.equal(fake.fake.count("create"), 1)
})

test("workspaces are separate guests with separate files", async () => {
  const { fake, run } = fixture()
  await run(write("/shared/notes.txt", "mine"))
  await refused(run(read("/shared/notes.txt"), "org_fixture/mem_other"), "tool_failed")
  assert.equal(fake.fake.count("create"), 2)
  assert.match((await run(read("/shared/notes.txt"))).output, /^1: mine$/)
  assert.throws(() => run(read("/shared/notes.txt"), "../escape"), /workspace key/)
})

test("calls for one workspace run one at a time and each is saved", async () => {
  const { fake, run, manifest } = fixture()
  await Promise.all([run(write("/shared/a.txt", "a")), run(write("/shared/b.txt", "b"))])
  assert.equal(fake.fake.count("create"), 1)
  assert.equal(manifest().generation, 2)
  assert.deepEqual(manifest().files.map(({ path }: { path: string }) => path), ["a.txt", "b.txt"])
})

test("a workspace over its limits reports the change as not saved and keeps the last stored generation", async () => {
  const many = fixture({ maxFiles: 1, maxBytes: 1_000 })
  await many.run(write("/shared/a.txt", "a"))
  await refused(many.run(write("/shared/b.txt", "b")), "workspace_too_many_files")
  assert.deepEqual(many.manifest().files.map(({ path }: { path: string }) => path), ["a.txt"])
  await many.provider.destroy(many.guest(), timeout)
  await refused(many.run(read("/shared/b.txt")), "tool_failed")
  assert.match((await many.run(read("/shared/a.txt"))).output, /^1: a$/)

  const large = fixture({ maxFiles: 10, maxBytes: 8 })
  await refused(large.run(write("/shared/a.txt", "123456789")), "workspace_too_large")
  assert.equal(large.manifest(), null)
})

test("a missing or altered archive refuses to run instead of starting from empty files", async () => {
  const { provider, run, manifest, guest, stored, commands } = fixture()
  await run(write("/shared/notes.txt", "kept"))
  await provider.destroy(guest(), timeout)
  stored.set(manifest().archive.key, Buffer.from("gz:[]"))
  const before = commands.length
  await refused(run(write("/shared/other.txt", "lost")), "workspace_unavailable")
  assert.equal(commands.length, before)
  assert.equal(manifest().generation, 1)
  stored.set(manifestKey(workspace), Buffer.from("{}"))
  await refused(run(read("/shared/notes.txt")), "workspace_unavailable")
})

test("a guest that cannot start reports that nothing ran", async () => {
  const blobs = memoryBlobs().blobs
  const fake = createFakeProvider({ onOperation: ({ name }) => { if (name === "create") throw new Error("no capacity") } })
  const sandbox = createManagedSandbox({
    provider: fake, blobs, scope: "unit", createToolHost: createSandboxToolHost, isToolFailure: error => error instanceof SandboxToolError,
  })
  await refused(sandbox.execute({ workspace, call: read("/shared/notes.txt") }), "sandbox_unavailable")
  const canceled = new AbortController()
  canceled.abort()
  await refused(sandbox.execute({ workspace, call: read("/shared/notes.txt"), signal: canceled.signal }), "computer_canceled")
})

test("an archived file is found under a plain, prefixed, GNU long and extended-header name", () => {
  const deep = `${"d".repeat(70)}/${"e".repeat(70)}`
  const long = `${"g".repeat(120)}/deck.pptx`
  const extended = `${"p".repeat(130)}/sheet.xlsx`
  const record = ` path=./${extended}\n`
  const pax = Buffer.from(`${record.length + String(record.length + 3).length}${record}`)
  const bytes = (text: string) => Buffer.from(text)
  const tar = Buffer.concat([
    tarEntry("./", Buffer.alloc(0), "5"),
    tarEntry("./notes.txt", bytes("plain")),
    tarEntry("f.bin", bytes("prefixed"), "0", `./${deep}`),
    tarEntry("././@LongLink", bytes(`./${long}\0`), "L", "", "ustar  \0"),
    tarEntry("./truncated", bytes("gnu"), "0", "", "ustar  \0"),
    tarEntry("PaxHeaders/sheet.xlsx", pax, "x"),
    tarEntry("./short", bytes("pax")),
    tarEntry("./link", Buffer.alloc(0), "2"),
    Buffer.alloc(1024),
    tarEntry("./after-end.txt", bytes("ignored")),
  ])
  const found = (name: string) => {
    const file = readArchivedFile(tar, name)
    return file ? Buffer.from(file).toString() : null
  }
  assert.deepEqual([found("notes.txt"), found(`${deep}/f.bin`), found(long), found(extended)], ["plain", "prefixed", "gnu", "pax"])
  assert.deepEqual([found("truncated"), found("short"), found("link"), found("after-end.txt"), found("missing")], [null, null, null, null, null])
  assert.equal(readArchivedFile(tar.subarray(0, 1024 + 3), "notes.txt"), null)
})

test("a file is read byte for byte from the stored archive without creating or finding a guest", async () => {
  const deck = Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 128, 10, 13, 0])
  const notes = Buffer.from("kept")
  const { sandbox, fake, stored, key } = storedWorkspace({ "deck/q3.pptx": deck, "notes.txt": notes, "big.bin": Buffer.alloc(40) }, [
    tarEntry("./notes.txt", notes), tarEntry("./deck/q3.pptx", deck), tarEntry("./big.bin", Buffer.alloc(40)),
  ])
  assert.equal(MANAGED_FILE_OPEN_LIMIT, 12 * 1024 * 1024)
  assert.deepEqual(Buffer.from(await sandbox.readFile({ workspace, path: "/shared/deck/q3.pptx" })), deck)
  assert.deepEqual(Buffer.from(await sandbox.readFile({ workspace, path: "/shared/notes.txt" })), notes)
  assert.deepEqual(Buffer.from(await sandbox.readFile({ workspace, path: "/shared/big.bin", maxBytes: 40 })), Buffer.alloc(40))
  await refused(sandbox.readFile({ workspace, path: "/shared/big.bin", maxBytes: 39 }), "file_too_large")
  await refused(sandbox.readFile({ workspace, path: "/shared/missing.pptx" }), "file_not_found")
  await refused(sandbox.readFile({ workspace, path: "/shared/deck" }), "file_not_found")
  await refused(sandbox.readFile({ workspace: "org_fixture/mem_other", path: "/shared/notes.txt" }), "file_not_found")
  await refused(sandbox.readFile({ workspace, path: "/etc/passwd" }), "file_not_shared", 403)
  await refused(sandbox.readFile({ workspace, path: "/sharedother/notes.txt" }), "file_not_shared", 403)
  await assert.rejects(sandbox.readFile({ workspace: "../escape", path: "/shared/notes.txt" }), /workspace key/)
  assert.deepEqual(["create", "find", "start"].map(name => fake.fake.count(name)), [0, 0, 0])

  const archive = stored.get(key)
  assert.ok(archive)
  stored.set(key, gzipSync(Buffer.concat([tarEntry("./notes.txt", Buffer.from("fake")), Buffer.alloc(1024)])))
  await refused(sandbox.readFile({ workspace, path: "/shared/notes.txt" }), "workspace_unavailable")
  stored.delete(key)
  await refused(sandbox.readFile({ workspace, path: "/shared/notes.txt" }), "workspace_unavailable")
  assert.equal(fake.fake.count("create"), 0)
})

test("a file that passes the archive check but not its own hash is not served", async () => {
  const notes = Buffer.from("kept")
  const { sandbox } = storedWorkspace({ "notes.txt": notes }, [tarEntry("./notes.txt", Buffer.from("else"))])
  await refused(sandbox.readFile({ workspace, path: "/shared/notes.txt" }), "workspace_unavailable")
})

test("after a change that could not be saved, a file is read from the guest that holds it", async () => {
  const { fake, provider, sandbox, run, guest } = fixture({ maxFiles: 1, maxBytes: 1_000 })
  await run(write("/shared/a.txt", "a"))
  await refused(run(write("/shared/b.txt", "unsaved")), "workspace_too_many_files")
  assert.equal(Buffer.from(await sandbox.readFile({ workspace, path: "/shared/b.txt" })).toString(), "unsaved")
  assert.equal(Buffer.from(await sandbox.readFile({ workspace, path: "/shared/a.txt" })).toString(), "a")
  await refused(sandbox.readFile({ workspace, path: "/shared/b.txt", maxBytes: 3 }), "file_too_large")
  await refused(sandbox.readFile({ workspace, path: "/shared/c.txt" }), "file_not_found")
  assert.equal(fake.fake.count("create"), 1)
  await provider.destroy(guest(), timeout)
  await refused(sandbox.readFile({ workspace, path: "/shared/b.txt" }), "file_not_found")
  assert.equal(fake.fake.count("create"), 2)
})
