import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const remote = "/v1/remote-sessions"
const notePath = "/shared/notes.txt"
const managedEntry = { id: "managed", label: "Cloud sandbox", online: true, folder: "/shared", kind: "cloud_sandbox" }

function requireStatus(result, status, operation) {
  assert.equal(result.status, status, `${operation}: ${result.body?.error ?? "unexpected HTTP status"}`)
  return result.body
}

function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`
}

test("the managed Cloud sandbox starts on demand and its files outlive the guest", { timeout: 300_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset the model overrides to use the deterministic local fixture")
  const root = await realpath(await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-managed-")))
  const { den, orgId, owner, host, managed, close } = await startLocalCloud({ root, web: false, managedSandbox: true })
  t.after(() => close())
  const { provider, created, scope } = managed
  const guests = () => provider.list({ labels: { "openwork.sandbox.scope": scope } })
  const request = den.as(owner, orgId)

  function chat(as, title) {
    const sessionId = newId("ses")
    const reference = { cloudChat: true, sessionId }
    const bindingPath = `${chats}/${sessionId}/computer`
    const load = async () => requireStatus(await as("POST", `${remote}/read`, { ...reference, limit: 60 }), 200, "read the chat")
    const tools = snapshot => snapshot.messages.flatMap(message => message.parts ?? []).filter(part => part.type === "tool")
    return {
      sessionId, bindingPath, load, tools,
      create: async () => requireStatus(await as("POST", chats, { sessionId, title }), 200, "create the chat"),
      binding: async () => requireStatus(await as("GET", bindingPath), 200, "get the selection"),
      select: async revision => requireStatus(await as("PUT", bindingPath, { computerId: "managed", revision }), 200, "select the Cloud sandbox"),
      file: (path, revision) => as("POST", `${bindingPath}/file`, { path, revision }),
      async turn(prompt, revision) {
        const messageId = newId("msg")
        const started = performance.now()
        requireStatus(await as("POST", `${remote}/send`, { ...reference, messageId, prompt, expectedBindingRevision: revision }), 200, `send "${prompt}"`)
        for (let attempt = 0; attempt < 600; attempt++) {
          t.signal.throwIfAborted()
          const snapshot = await load()
          assert.ok(!(snapshot.pendingItems ?? []).length && !snapshot.pending, "Auto must not ask before an ordinary call in the Cloud sandbox")
          const start = snapshot.messages.findIndex(message => message.id === messageId && message.role === "user")
          const reply = start < 0 ? [] : snapshot.messages.slice(start + 1)
          const { runs } = requireStatus(await as("GET", `${chats}/${sessionId}/runs`), 200, "get run history")
          const run = runs.find(candidate => candidate.messageId === messageId)
          if (snapshot.status === "idle" && reply.length && run && ["completed", "failed", "cancelled"].includes(run.status)) {
            assert.equal(run.status, "completed", `The turn "${prompt}" did not complete: ${JSON.stringify(snapshot.terminalError ?? reply)}`)
            return { reply, run, ms: Math.round(performance.now() - started), calls: reply.flatMap(message => message.parts ?? []).filter(part => part.type === "tool") }
          }
          await delay(100, undefined, { signal: t.signal })
        }
        assert.fail(`The turn "${prompt}" did not settle`)
      },
    }
  }

  const first = chat(request, "Managed sandbox proof")
  await first.create()
  assert.deepEqual(requireStatus(await request("GET", `${chats}/computers`), 200, "list computers").computers.find(({ id }) => id === "managed"), managedEntry)
  assert.equal((await first.load()).messages.length, 0)
  const unbound = await first.binding()
  const echo = `chat-only-${randomUUID()}`
  const chatOnly = await first.turn(`Echo exactly this marker: ${echo}`, unbound.revision)
  assert.ok(chatOnly.reply.some(message => message.text?.includes(echo)))
  assert.deepEqual(chatOnly.calls, [])
  const selected = await first.select(unbound.revision)
  assert.deepEqual(selected, { computerId: "managed", revision: selected.revision, label: "Cloud sandbox", folder: "/shared", approval: "auto" })
  assert.deepEqual(await first.binding(), selected)
  requireStatus(await request("GET", `${chats}/${first.sessionId}/runs`), 200, "open run history")
  assert.equal(created.length, 0, "Chatting, listing Computers, opening history and selecting the Cloud sandbox must not create a guest")
  assert.deepEqual(await guests(), [])
  t.diagnostic("a) A chat-only turn, the Computer list, run history and selecting the Cloud sandbox created 0 guests.")

  const note = `managed-note-${randomUUID()}`
  const written = await first.turn(`write ${notePath} with ${note}`, selected.revision)
  assert.deepEqual(written.calls.map(part => part.name), ["write"])
  assert.equal(created.length, 1, "The first tool call must create exactly one guest")
  const [firstGuest] = await guests()
  assert.equal(firstGuest.state, "running")
  const reads = await first.turn(`read ${notePath}`, selected.revision)
  assert.deepEqual(reads.calls.map(part => part.name), ["read"])
  assert.ok(reads.calls[0].output?.includes(`1: ${note}`), "The read tool must return the written file")
  assert.deepEqual(requireStatus(await first.file("notes.txt", selected.revision), 200, "open the file as the member"), { path: notePath, content: note })
  assert.equal(created.length, 1)
  const workspaceRoot = join(managed.workspaces, orgId, owner.memberId)
  const manifest = JSON.parse(await readFile(join(workspaceRoot, "manifest.json"), "utf8"))
  assert.equal(manifest.generation, 1)
  assert.deepEqual(manifest.files.map(({ path, size }) => ({ path, size })), [{ path: "notes.txt", size: Buffer.byteLength(note) }])
  assert.deepEqual((await readdir(workspaceRoot)).sort(), ["generation-1.tar.gz", "manifest.json"])
  t.diagnostic(`b) The write created the guest on demand (${written.ms} ms for the cold turn); the read tool and the member file route returned the file.`)

  const before = await first.load()
  await provider.destroy(firstGuest, { timeoutMs: 30_000 })
  assert.deepEqual(await guests(), [])
  await host.restart()
  assert.deepEqual(await first.binding(), selected, "The selection and its revision must survive the guest and the host")
  const reopened = await first.load()
  assert.deepEqual(reopened.messages.map(message => message.id), before.messages.map(message => message.id))
  assert.equal(created.length, 1, "Reopening the thread must not create a guest")
  const restored = await first.turn(`read ${notePath}`, selected.revision)
  assert.ok(restored.calls[0].output?.includes(`1: ${note}`), "The new guest must hold the stored file")
  const [secondGuest] = await guests()
  assert.equal(created.length, 2)
  assert.notEqual(secondGuest.ref.ref.sandboxId, firstGuest.ref.ref.sandboxId, "The file must come from a new guest")
  const after = await first.load()
  assert.deepEqual(first.tools(after).map(part => part.name), ["write", "read", "read"], "No earlier tool call may run again")
  assert.deepEqual(first.tools(after).slice(0, 2), first.tools(before), "Earlier tool results must be unchanged")
  assert.equal(JSON.parse(await readFile(join(workspaceRoot, "manifest.json"), "utf8")).generation, 1, "A replayed write would have stored a new generation")
  t.diagnostic(`c) The guest was destroyed and workerd restarted; the same thread read the file from a new guest (${restored.ms} ms including create and restore) with the same revision and no replayed call.`)

  const second = chat(request, "Second chat of the same member")
  await second.create()
  const secondSelection = await second.select(null)
  assert.notEqual(secondSelection.revision, selected.revision)
  assert.deepEqual(requireStatus(await second.file(notePath, secondSelection.revision), 200, "open the file from a second chat"), { path: notePath, content: note })
  const secondRead = await second.turn(`read ${notePath}`, secondSelection.revision)
  assert.ok(secondRead.calls[0].output?.includes(`1: ${note}`), "A second chat of the same member must read the same file")
  assert.equal(created.length, 2, "Two chats of one member share one guest")

  const member = await den.newMember(owner, orgId, "Other Local Cloud Member")
  requireStatus(await request("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }), 200, "grant the other member Web access")
  const other = den.as(member, orgId)
  requireStatus(await other("POST", `${first.bindingPath}/file`, { path: notePath, revision: selected.revision }), 404, "another member cannot reach the first member's chat")
  const theirs = chat(other, "Another member's chat")
  await theirs.create()
  const theirSelection = await theirs.select(null)
  const missing = requireStatus(await theirs.file(notePath, theirSelection.revision), 409, "another member cannot read the file")
  assert.ok(!JSON.stringify(missing).includes(note))
  assert.equal(created.length, 3, "Another member gets a separate guest")
  assert.deepEqual(requireStatus(await first.file(notePath, selected.revision), 200, "the owner still reads the file"), { path: notePath, content: note })
  t.diagnostic("d) A second chat of the same member read the same file; another member's Cloud sandbox did not have it.")

  const shellNote = `shell-note-${randomUUID()}`
  const shell = await first.turn(`run in /shared: printf %s ${shellNote} > /shared/x.txt && mkdir -p /shared/site && printf ok > site/index.html`, selected.revision)
  assert.deepEqual(shell.calls.map(part => part.name), ["shell"])
  const shellRead = await first.turn("read /shared/x.txt", selected.revision)
  assert.ok(shellRead.calls[0].output?.includes(`1: ${shellNote}`), "The read tool must see a file the shell wrote by absolute path")
  assert.deepEqual(requireStatus(await first.file("site/index.html", selected.revision), 200, "open a file the shell wrote by relative path"), { path: "/shared/site/index.html", content: "ok" })
  const saved = JSON.parse(await readFile(join(workspaceRoot, "manifest.json"), "utf8"))
  assert.equal(saved.generation, 2)
  assert.deepEqual(saved.files.map(({ path }) => path), ["notes.txt", "site/index.html", "x.txt"])
  assert.deepEqual((await readdir(workspaceRoot)).sort(), ["generation-2.tar.gz", "manifest.json"])
  const listed = await first.turn("run in /shared: ls", selected.revision)
  assert.ok(listed.calls[0].output?.includes("x.txt"))
  assert.deepEqual((await readdir(workspaceRoot)).sort(), ["generation-2.tar.gz", "manifest.json"], "A command that changes nothing must not store a new generation")
  await provider.destroy(secondGuest, { timeoutMs: 30_000 })
  assert.deepEqual(requireStatus(await first.file("/shared/x.txt", selected.revision), 200, "open the shell file after another guest replacement"), { path: "/shared/x.txt", content: shellNote })
  t.diagnostic("e) A shell command wrote /shared/x.txt by absolute path; the read tool saw it, and it survived another guest replacement.")

  requireStatus(await first.file("/etc/passwd", selected.revision), 403, "refuse a path outside /shared")
  requireStatus(await den.setFeature(orgId, "cloudChats", false), 200, "turn Cloud chats off")
  const off = await request("GET", `${chats}/computers`)
  assert.ok([403, 404].includes(off.status), "With Cloud chats off the Computer list must not be reachable")
  assert.ok([403, 404].includes((await first.file(notePath, selected.revision)).status), "With Cloud chats off the Cloud sandbox must not be reachable")
})
