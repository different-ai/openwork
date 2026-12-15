import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"

const chats = "/v1/cloud/chats"
const remote = "/v1/remote-sessions"
const notePath = "/shared/notes.txt"
const prompt = `read ${notePath}`

function requireStatus(result, status, operation) {
  assert.equal(result.status, status, `${operation}: ${result.body?.error ?? "unexpected HTTP status"}`)
  return result.body
}

function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`
}

async function writeNote(root, label, marker) {
  const folder = join(root, label, "shared")
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "notes.txt"), `${marker}\n`, { mode: 0o600 })
}

function turnMessages(snapshot, messageId) {
  const start = snapshot.messages.findIndex(message => message.id === messageId && message.role === "user")
  if (start < 0) return []
  const later = snapshot.messages.slice(start + 1)
  const next = later.findIndex(message => message.role === "user")
  return next < 0 ? later : later.slice(0, next)
}

function readParts(messages) {
  return messages.flatMap(message => message.parts ?? []).filter(part => part.type === "tool" && part.name === "read")
}

function assertRead(snapshot, messageId, expected, unexpected) {
  const messages = turnMessages(snapshot, messageId)
  const reads = readParts(messages)
  assert.equal(reads.length, 1, "The turn must execute exactly one read tool")
  assert.ok(reads[0].output?.includes(expected), "The actual sandbox tool output lacked its live file marker")
  assert.ok(messages.some(message => message.role === "assistant" && message.text?.includes(expected)), "The assistant response lacked the sandbox marker")
  assert.ok(!JSON.stringify(messages).includes(unexpected), "The result came from the wrong computer")
}

test("Den Cloud chat preserves private run history and immutable Computer selection across workerd restarts", { timeout: 240_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset the model overrides to use the deterministic local fixture")
  const mysql = new URL(process.env.DEN_API_TEST_MYSQL_URL?.trim() || "mysql://root@127.0.0.1:3306")
  assert.ok(mysql.protocol === "mysql:" && mysql.hostname === "127.0.0.1", "Use a disposable local MySQL server at 127.0.0.1")
  const root = await realpath(await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-integration-")))
  t.diagnostic(`Isolated integration state: ${root}`)
  const laptopMarker = `laptop-note-${randomUUID()}`
  const studioMarker = `studio-note-${randomUUID()}`
  await Promise.all([writeNote(root, "Laptop", laptopMarker), writeNote(root, "Studio", studioMarker)])

  const { den, orgId, owner, bridge, host, close } = await startLocalCloud({ root, web: false })
  t.after(() => close())
  const first = den.as(owner, orgId)
  const second = den.as(owner, orgId)
  const sessionId = newId("ses")
  const chat = { sessionId, title: "Local sandbox integration" }
  const bindingPath = `${chats}/${sessionId}/computer`
  const historyPath = `${chats}/${sessionId}/runs`
  const reference = { cloudChat: true, sessionId }
  const history = async (request = second) => requireStatus(await request("GET", historyPath), 200, "get run history")
  const assertRun = (run, conversation, messageId, selection, status) => {
    assert.ok(run, `Missing run for ${messageId}`)
    assert.match(run.id, /^run_.+/)
    assert.equal(new Date(run.createdAt).toISOString(), run.createdAt)
    assert.deepEqual(run, {
      id: run.id, conversationId: conversation.id, sessionId, messageId, requestedBy: owner.userId,
      computerId: selection.computerId, computerLabel: selection.label, bindingRevision: selection.revision,
      folder: selection.folder, status, createdAt: run.createdAt,
    })
    return run
  }
  const waitForCompletedRun = async messageId => {
    let run
    for (let attempt = 0; attempt < 50; attempt++) {
      t.signal.throwIfAborted()
      run = (await history()).runs.find(candidate => candidate.messageId === messageId)
      if (run?.status === "completed") return run
      await delay(200, undefined, { signal: t.signal })
    }
    assert.equal(run?.status, "completed", `Run ${messageId} did not complete`)
  }
  const load = async (request = second) => {
    const snapshot = requireStatus(await request("POST", `${remote}/read`, { ...reference, limit: 60 }), 200, "read")
    assert.equal(snapshot.target, "cloud")
    assert.equal(snapshot.sessionId, sessionId)
    assert.equal(snapshot.title, chat.title)
    assert.ok(Array.isArray(snapshot.messages))
    return snapshot
  }
  const status = async (request = second) => {
    const result = requireStatus(await request("POST", `${remote}/status`, {
      cloudChat: true, threads: [{ sessionId }], waitMs: 0,
    }), 200, "status")
    assert.equal(result.threads.length, 1)
    const [thread] = result.threads
    assert.equal(thread.ref, sessionId)
    assert.equal(thread.target, "cloud")
    assert.equal(thread.sessionId, sessionId)
    return thread
  }
  const assertListedOnce = async () => {
    const list = requireStatus(await second("GET", chats), 200, "list chats")
    assert.deepEqual(list.chats, [chat])
  }
  const binding = async () => requireStatus(await second("GET", bindingPath), 200, "get binding")
  const select = async (computerId, revision) => {
    const selected = requireStatus(await first("PUT", bindingPath, { computerId, revision, approval: "ask" }), 200, `select ${computerId}`)
    assert.equal(selected.computerId, computerId)
    assert.ok(typeof selected.revision === "string" && selected.revision !== revision, "Selection must mint a new revision")
    return selected
  }
  const postPrompt = (request, messageId, expectedBindingRevision, text = prompt) =>
    request("POST", `${remote}/send`, { ...reference, messageId, prompt: text, expectedBindingRevision })
  const send = async (request, messageId, alreadyPresent, expectedBindingRevision, text) => {
    const accepted = requireStatus(await postPrompt(request, messageId, expectedBindingRevision, text), 200, "send")
    assert.equal(accepted.target, "cloud")
    assert.equal(accepted.sessionId, sessionId)
    assert.equal(accepted.messageId, messageId)
    assert.equal(accepted.alreadyPresent, alreadyPresent)
  }
  const completeRead = async (messageId, selection, decision, beforeAnswer) => {
    await send(first, messageId, false, selection.revision)
    let answeredRequestId = null
    for (let attempt = 0; attempt < 320; attempt++) {
      t.signal.throwIfAborted()
      const snapshot = await load()
      const currentUser = snapshot.messages.filter(message => message.role === "user").at(-1)
      if (currentUser?.id !== messageId) {
        await delay(200, undefined, { signal: t.signal })
        continue
      }
      const pending = snapshot.pendingItems ?? (snapshot.pending ? [snapshot.pending] : [])
      if (pending.length) {
        assert.equal(pending.length, 1, "Only one explicit file read may be approved")
        const [item] = pending
        assert.equal(item.kind, "permission")
        assert.equal(item.title, "Read files")
        assert.deepEqual(await binding(), selection)
        assert.match(item.detail, /^Computer action: /)
        assert.deepEqual(JSON.parse(item.detail.slice('Computer action: '.length)), {
          computer: selection.label, call: { tool: 'read', input: { path: notePath } },
        })
        assert.equal(item.command, undefined)
        if (item.requestId !== answeredRequestId) {
          assert.equal(answeredRequestId, null, "The turn requested an additional permission")
          assert.ok(item.requestId)
          await beforeAnswer?.(item)
          const result = requireStatus(await second("POST", `${remote}/answer`, {
            ...reference, requestId: item.requestId, kind: "permission", decision,
          }), 200, `answer with ${decision}`)
          assert.equal(result.answeredRequestId, item.requestId)
          answeredRequestId = item.requestId
        }
      } else if (snapshot.status === "idle" && (snapshot.terminalError || turnMessages(snapshot, messageId).length)) {
        assert.ok(answeredRequestId, "The sandbox read must request explicit permission")
        const run = (await history()).runs.find(candidate => candidate.messageId === messageId)
        if (run && ["completed", "failed", "cancelled"].includes(run.status)) return snapshot
        if (attempt === 319) assert.fail(`Run did not settle: ${run?.status}`)
      }
      await delay(200, undefined, { signal: t.signal })
    }
    assert.fail("The Cloud turn did not settle after sending the sandbox read")
  }

  requireStatus(await first("GET", historyPath), 404, "a run history lookup cannot create a chat")
  assert.deepEqual(requireStatus(await first("POST", chats, chat), 200, "create chat"), chat)
  const { conversation, runs } = await history(first)
  assert.match(conversation.id, /^conv_.+/)
  assert.notEqual(conversation.id, sessionId)
  assert.deepEqual(conversation, {
    id: conversation.id, organizationId: orgId, createdBy: owner.userId, projectId: null,
    runtimeHome: "workerd", nativeSessionId: sessionId, visibility: "private",
  })
  assert.deepEqual(runs, [])
  assert.deepEqual(requireStatus(await second("POST", chats, chat), 200, "retry create with same session ID"), chat)
  assert.deepEqual(await history(), { conversation, runs: [] })
  await assertListedOnce()
  assert.deepEqual((await load()).messages, [])
  const empty = await status()
  assert.equal(empty.title, chat.title)
  assert.equal(empty.state, "idle", "A new empty Cloud chat must allow sending the first prompt")
  assert.deepEqual(await binding(), { computerId: null, revision: null, label: null, folder: null, approval: "auto" })
  const { computers } = requireStatus(await second("GET", `${chats}/computers`), 200, "list computers")
  assert.deepEqual(computers.map(({ id, label, online }) => ({ id, label, online })).sort((a, b) => a.id.localeCompare(b.id)), [
    { id: "laptop", label: "Laptop", online: true }, { id: "studio", label: "Studio", online: true },
  ])

  const laptop = await select("laptop", null)
  await host.restart()
  await assertListedOnce()
  assert.deepEqual(await binding(), laptop)
  const laptopTurn = newId("msg")
  let waitingLaptopRun
  const firstRead = await completeRead(laptopTurn, laptop, "once", async item => {
    const waiting = await history()
    assert.deepEqual(waiting.conversation, conversation)
    assert.deepEqual(waiting.runs.map(run => run.messageId), [laptopTurn])
    waitingLaptopRun = assertRun(waiting.runs[0], conversation, laptopTurn, laptop, "waiting")
    requireStatus(await second("PUT", bindingPath, { computerId: "studio", revision: laptop.revision }), 409,
      "refuse to switch computers while Laptop awaits approval")
    requireStatus(await postPrompt(second, newId("msg"), laptop.revision), 409, "refuse another turn during approval")
    await send(second, laptopTurn, true, laptop.revision)
    assert.deepEqual(await history(), waiting)
    assert.deepEqual(await binding(), laptop)
    const snapshot = await load(second)
    assert.equal((snapshot.pendingItems ?? [snapshot.pending])[0]?.requestId, item.requestId)
    assert.deepEqual(snapshot.messages.filter(message => message.role === "user").map(message => message.id), [laptopTurn])
  })
  assertRead(firstRead, laptopTurn, laptopMarker, studioMarker)
  assert.equal((await status()).state, "idle")
  const laptopRun = await waitForCompletedRun(laptopTurn)
  assert.deepEqual(laptopRun, { ...waitingLaptopRun, status: "completed" })
  t.diagnostic("The Laptop run waited for explicit approval, refused retargeting, and completed with its original sandbox note and run identity.")

  const studio = await select("studio", laptop.revision)
  requireStatus(await first("PUT", bindingPath, { computerId: "laptop", revision: laptop.revision }), 409, "refuse a stale binding revision")
  assert.deepEqual(await binding(), studio)
  const studioTurn = newId("msg")
  requireStatus(await postPrompt(first, studioTurn, laptop.revision), 409, "refuse a send with a stale binding revision")
  await send(second, laptopTurn, true, laptop.revision)
  requireStatus(await postPrompt(second, laptopTurn, studio.revision, `${prompt} again`), 409, "refuse different text for the same message ID")
  assert.deepEqual(await history(), { conversation, runs: [laptopRun] })
  assert.deepEqual((await load()).messages, firstRead.messages)

  const secondRead = await completeRead(studioTurn, studio, "once")
  assertRead(secondRead, studioTurn, studioMarker, laptopMarker)
  assert.equal((await status()).state, "idle")
  const studioRun = assertRun(await waitForCompletedRun(studioTurn), conversation, studioTurn, studio, "completed")
  assert.notEqual(studioRun.id, laptopRun.id)
  const finished = { conversation, runs: [studioRun, laptopRun] }
  assert.deepEqual(await history(), finished)
  await host.restart()
  await send(second, studioTurn, true, studio.revision)
  await send(second, laptopTurn, true, laptop.revision)
  assert.deepEqual(await history(first), finished)
  await assertListedOnce()
  assert.deepEqual(await binding(), studio)
  const persisted = await load(first)
  assert.deepEqual(persisted.messages.filter(message => message.role === "user").map(message => message.id), [laptopTurn, studioTurn])
  assertRead(persisted, laptopTurn, laptopMarker, studioMarker)
  assertRead(persisted, studioTurn, studioMarker, laptopMarker)
  t.diagnostic("Studio returned a different note at the same path; both reads survived restart and the same-ID send was not replayed.")

  const deniedMarker = `denied-note-${randomUUID()}`
  await writeNote(root, "Studio", deniedMarker)
  const deniedTurn = newId("msg")
  const denied = await completeRead(deniedTurn, studio, "reject")
  const deniedMessages = turnMessages(denied, deniedTurn)
  const deniedParts = readParts(deniedMessages)
  assert.ok(!deniedParts.some(part => part.output), "A rejected read must not return file output")
  assert.ok(denied.terminalError || deniedParts.some(part => part.error) || /denied|reject/i.test(JSON.stringify(deniedMessages)), "The rejection must surface in the turn")
  for (const marker of [deniedMarker, studioMarker, laptopMarker]) {
    assert.ok(!JSON.stringify(deniedMessages).includes(marker), "Denied read disclosed a note or fell back to another computer")
  }
  assert.deepEqual(await binding(), studio)
  t.diagnostic("Rejecting the one-time sandbox read disclosed neither note and left Studio selected.")

  const auto = requireStatus(await first("PUT", bindingPath, { computerId: "studio", revision: studio.revision, approval: "auto" }), 200, "switch to Auto")
  assert.deepEqual(auto, { ...studio, approval: "auto" }, "Changing the approval mode must keep the Computer selection and its revision")
  const autoTurn = newId("msg")
  await send(first, autoTurn, false, studio.revision)
  assertRun(await waitForCompletedRun(autoTurn), conversation, autoTurn, studio, "completed")
  const autoRead = await load()
  assert.ok(!(autoRead.pendingItems ?? []).length && !autoRead.pending, "Auto must not leave an approval pending for a read in the shared folder")
  assertRead(autoRead, autoTurn, deniedMarker, laptopMarker)
  requireStatus(await first("PUT", bindingPath, { computerId: "studio", revision: studio.revision, approval: "wide-open" }), 400, "refuse an unknown approval mode")
  assert.deepEqual(requireStatus(await first("PUT", bindingPath, { computerId: "studio", revision: studio.revision, approval: "ask" }), 200, "switch back to Ask"), studio)
  t.diagnostic("In Auto, Studio read the shared note with no approval and the same selection revision; Ask before actions restored per-call approval.")

  const filePath = `${bindingPath}/file`
  assert.deepEqual(requireStatus(await first("POST", filePath, { path: "notes.txt", revision: studio.revision }), 200, "open a shared file by name"),
    { path: notePath, content: (await second("POST", filePath, { path: notePath, revision: studio.revision })).body.content })
  assert.ok(requireStatus(await first("POST", filePath, { path: notePath, revision: studio.revision }), 200, "open a shared file").content.includes(deniedMarker),
    "The member must see the selected Computer's current file")
  requireStatus(await first("POST", filePath, { path: "/etc/passwd", revision: studio.revision }), 403, "refuse a file outside the shared folder")
  requireStatus(await first("POST", filePath, { path: "../notes.txt", revision: studio.revision }), 403, "refuse a path that leaves the shared folder")
  requireStatus(await first("POST", filePath, { path: notePath, revision: laptop.revision }), 409, "refuse a stale selection")
  requireStatus(await first("POST", filePath, { path: "missing.txt", revision: studio.revision }), 409, "report a missing file")
  assert.deepEqual(await binding(), studio, "Opening files must not change the selection")
  assert.ok(!((await load()).pendingItems ?? []).length, "Opening a file as the member must not create an approval")
  t.diagnostic("The member opened the shared note from Studio; outside paths, a stale selection and a missing file were refused.")

  const revokedTurn = newId("msg")
  const revoked = await completeRead(revokedTurn, studio, "once", () => {
    assert.equal(bridge.setAllowed("studio", false), true)
  })
  const revokedMessages = turnMessages(revoked, revokedTurn)
  const revokedReads = readParts(revokedMessages)
  assert.ok(!revokedReads.some(part => part.output), "Approval must not bypass the revoked Computer grant")
  assert.match(JSON.stringify([revoked.terminalError, revokedReads]), /not authorized|not allowed|revoked/i)
  for (const marker of [deniedMarker, studioMarker, laptopMarker]) {
    assert.ok(!JSON.stringify(revokedMessages).includes(marker), "A revoked grant disclosed a note or fell back to another computer")
  }
  assert.deepEqual(await binding(), studio)
  t.diagnostic("Revoking the Studio grant while the read was pending overrode approval without falling back to Laptop.")

  const unbound = await select(null, studio.revision)
  assert.deepEqual(unbound, { computerId: null, revision: unbound.revision, label: null, folder: null, approval: "ask" })
  const unboundTurn = newId("msg")
  const echoMarker = `unbound-${randomUUID()}`
  await send(first, unboundTurn, false, unbound.revision, `Echo exactly this marker: ${echoMarker}`)
  const unboundRun = assertRun(await waitForCompletedRun(unboundTurn), conversation, unboundTurn, unbound, "completed")
  const unboundMessages = turnMessages(await load(), unboundTurn)
  assert.ok(unboundMessages.some(message => message.role === "assistant" && message.text?.includes(echoMarker)))
  assert.deepEqual(readParts(unboundMessages), [])
  const finalHistory = await history()
  assert.deepEqual(finalHistory.conversation, conversation)
  assert.deepEqual(finalHistory.runs.map(run => run.messageId), [unboundTurn, revokedTurn, autoTurn, deniedTurn, studioTurn, laptopTurn])
  assert.deepEqual(finalHistory.runs[0], unboundRun)
  assert.deepEqual(finalHistory.runs.slice(-2), finished.runs)

  const member = await den.newMember(owner, orgId, "Other Local Cloud Member")
  requireStatus(await first("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }), 200, "grant the other member Web access")
  const other = den.as(member, orgId)
  assert.deepEqual(requireStatus(await other("GET", chats), 200, "list chats as another entitled member").chats, [])
  requireStatus(await other("GET", historyPath), 404, "another entitled member cannot see private run history")
  requireStatus(await other("GET", historyPath, undefined, { "x-openwork-chat-owner": `${orgId}:${owner.userId}` }), 404,
    "Den must derive the chat owner from the signed-in member, not the request header")
  assert.deepEqual(await history(), finalHistory)
})
