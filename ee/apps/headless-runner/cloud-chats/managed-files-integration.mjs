import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtemp, readFile, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { startLocalCloud } from "./local.mjs"
import { chats, managedChats, requireStatus } from "./managed-chat.mjs"
import { presentation } from "./office-fixture.mjs"

const pptxType = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64")
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const unbound = { computerId: null, revision: null, label: null, folder: null, approval: "auto" }

test("files made in the managed Cloud sandbox open as bytes, and a chat with no selection uses the sandbox", { timeout: 420_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset the model overrides to use the deterministic local fixture")
  const deck = await presentation("Quarterly review")
  const root = await realpath(await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-files-")))
  const { den, denUrl, orgId, owner, host, managed, close } = await startLocalCloud({ root, web: false, managedSandbox: true })
  t.after(() => close())
  const { provider, created, scope } = managed
  const guests = () => provider.list({ labels: { "openwork.sandbox.scope": scope } })
  const request = den.as(owner, orgId)
  const chat = managedChats(t)
  const bytesAs = member => async (thread, path, revision) => {
    const response = await fetch(`${denUrl}${thread.bindingPath}/file/bytes`, {
      method: "POST",
      headers: { authorization: `Bearer ${member.token}`, "x-openwork-org-id": orgId, origin: "http://localhost:3005", "content-type": "application/json" },
      body: JSON.stringify({ path, revision }),
      signal: t.signal,
    })
    const body = Buffer.from(await response.arrayBuffer())
    const type = response.headers.get("content-type") ?? ""
    return { status: response.status, type, cache: response.headers.get("cache-control"), body, error: response.ok ? null : JSON.parse(body.toString()) }
  }
  const bytes = bytesAs(owner)
  const refused = async (pending, status, code, operation) => {
    const result = await pending
    assert.equal(result.status, status, `${operation}: ${result.error?.error ?? "unexpected HTTP status"}`)
    assert.equal(result.error.error, code, operation)
    assert.equal(result.cache, "no-store")
    return result.error
  }

  const thread = chat(request, "Files proof")
  await thread.create()
  assert.deepEqual(await thread.binding(), unbound)
  const echo = `chat-only-${randomUUID()}`
  const chatOnly = await thread.turn(`Echo exactly this marker: ${echo}`, null)
  assert.ok(chatOnly.reply.some(message => message.text?.includes(echo)))
  assert.deepEqual(chatOnly.calls, [])
  assert.deepEqual(await thread.binding(), unbound, "A chat-only turn must not select anything")
  assert.equal(chatOnly.run.computerId, null)
  assert.equal(created.length, 0, "A chat-only turn must not create a guest")
  assert.deepEqual(await guests(), [])
  t.diagnostic("a) A chat-only turn in a chat with no selection created no guest and no selection.")

  const note = `default-note-${randomUUID()}`
  const written = await thread.turn(`write /shared/notes.txt with ${note}`, null)
  assert.deepEqual(written.calls.map(part => part.name), ["write"])
  assert.equal(created.length, 1, "The first tool call must create the guest")
  const selected = await thread.binding()
  assert.deepEqual(selected, { computerId: "managed", revision: selected.revision, label: "Cloud sandbox", folder: "/shared", approval: "auto" })
  assert.ok(selected.revision)
  assert.deepEqual([written.run.computerId, written.run.computerLabel, written.run.bindingRevision], ["managed", "Cloud sandbox", selected.revision])
  const stale = await thread.turn("read /shared/notes.txt", null)
  assert.ok(stale.calls[0].output?.includes(`1: ${note}`), "A window that has not refreshed yet still sends to the default it shows")
  const current = await thread.turn("read /shared/notes.txt", selected.revision)
  assert.ok(current.calls[0].output?.includes(`1: ${note}`))
  assert.deepEqual(await thread.binding(), selected, "The default is selected once and keeps its revision")
  t.diagnostic("b) With no selection, the first tool call used the Cloud sandbox, stored the selection with a fresh revision and recorded it on the run.")

  const none = chat(request, "No computer on purpose")
  await none.create()
  const cleared = requireStatus(await request("PUT", none.bindingPath, { computerId: null, revision: null }), 200, "choose No computer")
  assert.ok(cleared.revision)
  const blocked = await none.turn("write /shared/blocked.txt with never", cleared.revision)
  assert.match(JSON.stringify(blocked.calls), /No computer selected for this chat/)
  assert.deepEqual(await none.binding(), cleared)
  requireStatus(await thread.file("blocked.txt", selected.revision), 409, "the refused write left no file")
  await refused(bytes(none, "notes.txt", cleared.revision), 409, "computer_not_selected", "No computer has no files")
  t.diagnostic("c) No computer chosen on purpose keeps tools off and is never replaced by the default.")

  const run = async command => {
    const turn = await thread.turn(`run in /shared: ${command}`, selected.revision)
    assert.deepEqual(turn.calls.map(part => part.name), ["shell"], `No command ran: ${JSON.stringify(turn.reply).slice(0, 600)}`)
    assert.ok(!/Exited with code|No computer/.test(JSON.stringify(turn.calls)), `The command failed: ${JSON.stringify(turn.calls).slice(0, 400)}`)
  }
  await run(`mkdir -p deck && printf %s ${deck.toString("base64")} | base64 -d > deck/q3.pptx`)
  await run(`printf %s ${png.toString("base64")} | base64 -d > chart.png`)
  await run(`head -c ${12 * 1024 * 1024} /dev/zero > edge.bin && cp edge.bin big.bin && printf x >> big.bin`)
  const manifest = JSON.parse(await readFile(join(managed.workspaces, orgId, owner.memberId, "manifest.json"), "utf8"))
  assert.deepEqual(manifest.files.map(({ path, size }) => [path, size]), [
    ["big.bin", 12 * 1024 * 1024 + 1], ["chart.png", png.length], ["deck/q3.pptx", deck.length], ["edge.bin", 12 * 1024 * 1024], ["notes.txt", Buffer.byteLength(note)],
  ])

  const [firstGuest] = await guests()
  await provider.destroy(firstGuest, { timeoutMs: 30_000 })
  assert.deepEqual(await guests(), [])
  const opened = await bytes(thread, "deck/q3.pptx", selected.revision)
  assert.deepEqual([opened.status, opened.type, opened.cache], [200, pptxType, "no-store"])
  assert.equal(sha256(opened.body), sha256(deck), "The PowerPoint file must come back byte for byte")
  const image = await bytes(thread, "/shared/chart.png", selected.revision)
  assert.deepEqual([image.status, image.type, sha256(image.body)], [200, "image/png", sha256(png)])
  const text = await bytes(thread, "./notes.txt", selected.revision)
  assert.deepEqual([text.status, text.type, text.body.toString()], [200, "text/plain", note])
  const edge = await bytes(thread, "edge.bin", selected.revision)
  assert.deepEqual([edge.status, edge.type, edge.body.length, sha256(edge.body)], [200, "application/octet-stream", 12 * 1024 * 1024, sha256(Buffer.alloc(12 * 1024 * 1024))])
  assert.equal(created.length, 1, "Opening files must not create a guest")
  assert.deepEqual(await guests(), [], "Opening files must not start a guest")
  t.diagnostic(`d) A ${deck.length}-byte .pptx, a .png, a text file and a file of exactly 12 MiB, all made by tool calls, came back byte for byte from storage with no guest running.`)

  const large = await refused(bytes(thread, "big.bin", selected.revision), 409, "file_too_large", "refuse a file over 12 MiB")
  assert.equal(large.message, "This file is too large to open here. Files up to 12 MB can be opened.")
  for (const path of ["/etc/passwd", "../../etc/passwd", "/shared/../etc/passwd", "/sharedother/notes.txt"]) {
    await refused(bytes(thread, path, selected.revision), 403, "file_not_shared", `refuse ${path}`)
  }
  await refused(bytes(thread, "missing.pptx", selected.revision), 409, "file_not_found", "refuse a missing file")
  await refused(bytes(thread, "deck", selected.revision), 409, "file_not_found", "refuse a folder")
  await refused(bytes(thread, "deck/q3.pptx", "stale-revision"), 409, "binding_changed", "refuse a stale selection")
  const invalid = await bytes(thread, "deck/q3.pptx", null)
  assert.equal(invalid.status, 400, "A revision is required")
  assert.equal(created.length, 1)

  const member = await den.newMember(owner, orgId, "Other Local Cloud Member")
  requireStatus(await request("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }), 200, "grant the other member Web access")
  const other = den.as(member, orgId)
  const outsider = await bytesAs(member)(thread, "deck/q3.pptx", selected.revision)
  assert.equal(outsider.status, 404, "Another member cannot reach the first member's chat")
  assert.ok(!outsider.body.includes(deck.subarray(0, 64)))
  const theirs = chat(other, "Another member's chat")
  await theirs.create()
  const theirSelection = await theirs.select(null)
  const missing = await refused(bytesAs(member)(theirs, "deck/q3.pptx", theirSelection.revision), 409, "file_not_found", "another member's sandbox does not hold the file")
  assert.equal(missing.message, "That file is not in the Cloud sandbox.")
  assert.equal(created.length, 1, "Looking for a file in an empty Cloud sandbox must not create a guest")
  t.diagnostic("e) A file over 12 MiB, paths outside /shared, a stale selection and another member were refused.")

  const laptop = chat(request, "A local test computer")
  await laptop.create()
  const local = requireStatus(await request("GET", `${chats}/computers`), 200, "list computers").computers.find(({ id, online }) => id !== "managed" && online)
  assert.ok(local, "The local launcher offers a test computer")
  const bound = requireStatus(await request("PUT", laptop.bindingPath, { computerId: local.id, revision: null }), 200, "select the local test computer")
  const unsupported = await refused(bytes(laptop, "deck/q3.pptx", bound.revision), 409, "file_bytes_unsupported", "other computers do not serve bytes")
  assert.equal(unsupported.message, "This file type can’t be opened from this computer yet.")

  await host.restart()
  assert.deepEqual(await thread.binding(), selected, "The default selection survives a restart")
  const reopened = await bytes(thread, "deck/q3.pptx", selected.revision)
  assert.deepEqual([reopened.status, reopened.type, sha256(reopened.body)], [200, pptxType, sha256(deck)])
  assert.equal(sha256((await bytes(thread, "chart.png", selected.revision)).body), sha256(png))
  assert.equal(created.length, 1, "Reading after the guest was destroyed and workerd restarted must not create a guest")
  const restored = await thread.turn("run in /shared: sha256sum deck/q3.pptx chart.png", selected.revision)
  assert.ok(restored.calls[0].output?.includes(sha256(deck)) && restored.calls[0].output.includes(sha256(png)), "A new guest must hold the same bytes")
  assert.equal(created.length, 2)
  t.diagnostic("f) After the guest was destroyed and workerd restarted, the same bytes came back from storage, and a new guest restored them.")

  requireStatus(await den.setFeature(orgId, "cloudChats", false), 200, "turn Cloud chats off")
  assert.ok([403, 404].includes((await bytes(thread, "deck/q3.pptx", selected.revision)).status), "With Cloud chats off no file can be read")
})
