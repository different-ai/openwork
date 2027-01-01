import assert from "node:assert/strict"
import { mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"
import { chats, managedChats, newId, requireStatus } from "./managed-chat.mjs"

const engine = `${chats}/engine/opencode2/api`
const session = id => `${engine}/session/${id}`

async function until(t, label, read) {
  const deadline = Date.now() + 25_000
  do {
    const value = await read()
    if (value) return value
    await delay(100, undefined, { signal: t.signal })
  } while (Date.now() < deadline)
  assert.fail(`Timed out: ${label}`)
}

test("native Cloud delegation shares the parent sandbox and keeps child access private", { timeout: 600_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim())
  const root = await realpath(await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-delegation-")))
  const { den, orgId, owner, host, close, denUrl } = await startLocalCloud({ root, web: false, managedSandbox: true })
  const stream = new AbortController()
  t.after(async () => { stream.abort(); await close() })
  const request = den.as(owner, orgId)
  const chat = managedChats(t)(request, "Delegation proof")
  await chat.create()
  const id = chat.sessionId
  assert.equal((await chat.binding()).computerId, null)
  let binding = await chat.select(null)
  const selectedRevision = binding.revision
  const get = async path => requireStatus(await request("GET", path), 200, path).data
  const children = parent => get(`${engine}/session?parentID=${parent}&limit=100`)
  const history = sessionID => get(`${session(sessionID)}/message?limit=100`)
  const active = () => get(`${engine}/session/active`)
  const permissions = (rootID = id) => get(`${session(rootID)}/permission`)
  let lastTurn
  const send = async (prompt, agent = "build") => {
    const messageId = newId("msg")
    requireStatus(await request("POST", "/v1/remote-sessions/send", {
      cloudChat: true, sessionId: id, messageId, prompt, expectedBindingRevision: binding.revision, agent,
    }), 200, "send delegation turn")
    lastTurn = messageId
  }
  await send("delegate: write /shared/left.txt with left | write /shared/right.txt with right")
  const both = await until(t, "both child sessions", async () => {
    const list = await children(id)
    return list.length === 2 && list
  })
  for (const child of both) assert.equal((await get(session(child.id))).parentID, id)
  const finished = await until(t, "both children report to the parent", async () => {
    const messages = await history(id)
    const notices = messages.filter(message => message.type === "synthetic" && message.metadata?.source === "subagent")
    return notices.length === 2 && notices
  })
  assert.ok(finished.every(message => message.metadata.state === "completed"))
  binding = await chat.binding()
  assert.equal(binding.computerId, "managed")
  assert.ok(binding.revision)
  assert.equal(binding.revision, selectedRevision)
  for (const marker of ["left", "right"]) {
    assert.deepEqual(requireStatus(await chat.file(`${marker}.txt`, binding.revision), 200, "read delegated file"), {
      path: `/shared/${marker}.txt`, content: marker,
    })
  }
  const child = both[0].id
  for (const [method, path, body] of [
    ["PATCH", "", { title: "No" }], ["DELETE", ""], ["POST", "/prompt", { text: "No" }], ["POST", "/fork", {}],
    ["POST", "/model", {}], ["POST", "/revert/stage", { messageID: newId("msg") }], ["GET", "/inbox"],
  ]) requireStatus(await request(method, `${session(child)}${path}`, body), 404, "refuse child mutation or private route")
  const peer = await den.newMember(owner, orgId, "Other Local Cloud Member")
  requireStatus(await request("POST", `/v1/members/${peer.memberId}/openwork-web`, { enabled: true }), 200, "grant Web access")
  const other = den.as(peer, orgId)
  for (const path of [`${engine}/session?parentID=${id}`, session(child), `${session(child)}/message`]) {
    requireStatus(await other("GET", path), 404, "refuse other member")
  }
  assert.deepEqual(await permissions(), [])
  assert.ok(!(await active())[child])
  assert.ok((await history(child)).length > 0)
  const snapshot = async (count, label) => until(t, label, async () => {
    const current = await permissions()
    return current.length === count && current
  })
  const idle = async (label, expected) => until(t, label, async () => {
    const [states, list, { runs }] = await Promise.all([active(), children(id), request("GET", `${chats}/${id}/runs`).then(result =>
      requireStatus(result, 200, "read root run status"))])
    const ids = [id, ...list.map(item => item.id)]
    const run = runs.find(run => run.messageId === lastTurn)
    if (!ids.every(sessionID => !states[sessionID]) || !["completed", "failed", "cancelled"].includes(run?.status)) return false
    if (expected) assert.equal(run.status, expected)
    return true
  })
  const approvalMode = async approval => requireStatus(await request("PUT", chat.bindingPath, {
    computerId: "managed", revision: binding.revision, approval,
  }), 200, "set action approval mode")
  const queue = async prompt => {
    const messageId = newId("msg")
    const receipt = requireStatus(await request("POST", "/v1/remote-sessions/send", {
      cloudChat: true, sessionId: id, messageId, prompt, expectedBindingRevision: binding.revision, delivery: "queue",
    }), 202, "queue behind delegated work")
    assert.deepEqual(receipt, { queued: true, messageId, position: 1 })
    return messageId
  }
  const queuedCompleted = async (messageId, childIDs) => {
    await until(t, "queued turn finished", async () => {
      const { runs } = requireStatus(await request("GET", `${chats}/${id}/runs`), 200, "read queued turn status")
      return runs.some(run => run.messageId === messageId && run.status === "completed")
    })
    const messages = await get(`${session(id)}/message?limit=100&order=asc`)
    assert.equal(messages.filter(message => message.id === messageId).length, 1)
    const index = messages.findIndex(message => message.id === messageId)
    for (const childID of childIDs) assert.ok(messages.slice(0, index).some(message => message.metadata?.childID === childID))
  }
  const reply = (permission, scope = id) => request("POST", `${session(scope)}/permission/${permission.id}/reply`, { decision: "once" })
  const approveDelegation = async count => {
    const requests = await snapshot(count, "the parent must approve starting each delegated task")
    for (const request of requests) {
      assert.equal(request.sessionID, id)
      assert.equal(request.action, "subagent")
      assert.deepEqual(request.resources, ["general"])
      requireStatus(await reply(request), 204, "allow one delegated task")
    }
  }
  const interrupt = childID => request("POST", `${session(childID)}/interrupt`, {})

  await idle("parallel turn settled", "completed")
  await send("delegate: write /shared/plan.txt with must-not-write", "plan")
  await until(t, "Plan child was blocked", async () => {
    const list = await children(id)
    if (list.length !== 3) return false
    const planChild = list.find(item => !both.some(previous => previous.id === item.id))
    return JSON.stringify(await history(planChild.id)).includes("read-only")
  })
  assert.equal((await chat.file("plan.txt", binding.revision)).status, 409)
  await idle("Plan turn settled")

  await approvalMode("ask")
  const events = []
  const response = await fetch(`${denUrl}${engine}/event`, { headers: {
    authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId, accept: "text/event-stream",
  }, signal: stream.signal })
  assert.equal(response.status, 200)
  const reading = (async () => {
    let pending = ""
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk
      const frames = pending.split("\n\n")
      pending = frames.pop()
      for (const frame of frames) {
        const data = frame.split("\n").find(line => line.startsWith("data: "))
        if (data) events.push(JSON.parse(data.slice(6)))
      }
    }
  })().catch(error => { if (!stream.signal.aborted) throw error })
  t.after(async () => { stream.abort(); await reading })
  await send("delegate: write /shared/approved.txt with approved | write /shared/stopped.txt with stopped")
  await approveDelegation(2)
  const pending = await snapshot(2, "two children waiting for approval on the root")
  assert.ok(pending.every(item => item.sessionID === id && item.metadata.openworkChildSessionID && item.metadata.description.includes("Computer action:")))
  const yes = pending.find(item => item.metadata.path === "/shared/approved.txt")
  const no = pending.find(item => item !== yes)
  const yesChild = yes.metadata.openworkChildSessionID
  const noChild = no.metadata.openworkChildSessionID
  const afterChildren = await queue("Echo exactly this marker: queued after both children")
  await until(t, "child steps and a root-scoped approval on the event stream", () =>
    events.some(event => event.type === "permission.asked" && event.data?.sessionID === id && event.data?.id === yes.id) &&
    events.some(event => event.type === "session.execution.started" && event.data?.sessionID === yesChild))
  assert.ok((await active())[yesChild] && (await active())[noChild])
  const jobs = await get(`${engine}/experimental/job?sessionID=${id}&status=running`)
  assert.deepEqual(jobs.filter(job => job.kind === "subagent").map(job => job.childSessionID).sort(), [yesChild, noChild].sort())
  assert.deepEqual(requireStatus(await other("GET", `${engine}/permission`), 200, "other member can only see their own approvals").data, [])
  requireStatus(await other("POST", `${session(id)}/permission/${yes.id}/reply`, { decision: "once" }), 404, "other member cannot answer child approval")
  requireStatus(await reply(yes, yesChild), 404, "the child permission route is not a member command")
  requireStatus(await interrupt(noChild), 200, "interrupt one child")
  await until(t, "cancelled child reaches parent", async () => (await history(id)).some(message =>
    message.type === "synthetic" && message.metadata?.childID === noChild && message.metadata?.state === "cancelled"))
  assert.ok((await active())[yesChild])
  assert.deepEqual((await permissions()).map(permission => permission.id), [yes.id])
  assert.deepEqual((await get(`${session(id)}/inbox`)).filter(item => item.type === "user").map(item => item.id), [afterChildren])
  assert.ok(!(await history(id)).some(message => message.id === afterChildren))
  requireStatus(await reply(yes), 204, "approve the other child on the root")
  await until(t, "approved child completed", async () => (await history(id)).some(message =>
    message.type === "synthetic" && message.metadata?.childID === yesChild && message.metadata?.state === "completed"))
  assert.equal(requireStatus(await chat.file("approved.txt", binding.revision), 200, "read approved child file").content, "approved")
  assert.equal((await chat.file("stopped.txt", binding.revision)).status, 409)
  await queuedCompleted(afterChildren, [noChild, yesChild])
  await idle("approved and interrupted children settled", "completed")
  stream.abort()
  await reading

  await send("delegate: delegate: read /shared/left.txt")
  await approveDelegation(1)
  await until(t, "depth refusal reaches the parent", async () => JSON.stringify(await history(id)).includes("cannot delegate any further"))
  await idle("depth test settled")

  await send(`delegate: ${Array.from({ length: 5 }, (_, index) => `write /shared/bounded-${index}.txt with blocked`).join(" | ")}`)
  await approveDelegation(4)
  const limited = await snapshot(4, "no more than four concurrent child approvals")
  await until(t, "concurrency refusal reaches the parent", async () => JSON.stringify(await history(id)).includes("can run 4 delegated tasks at once"))
  const afterStop = await queue("Echo exactly this marker: queued after root stop")
  requireStatus(await interrupt(id), 200, "interrupt the root and all four children")
  await snapshot(0, "root stop clears child approvals")
  await queuedCompleted(afterStop, limited.map(permission => permission.metadata.openworkChildSessionID))
  await idle("root and children stopped", "cancelled")
  for (const permission of limited) {
    const childID = permission.metadata.openworkChildSessionID
    assert.ok((await history(childID)).some(message => message.type === "idle" && message.outcome === "interrupted"))
    assert.equal((await chat.file(permission.metadata.path, binding.revision)).status, 409)
  }

  await send("delegate: write /shared/restart.txt with must-not-replay")
  await approveDelegation(1)
  const [restart] = await snapshot(1, "child paused before a write")
  const restartChild = restart.metadata.openworkChildSessionID
  const afterRestart = await queue("Echo exactly this marker: queued after child restart")
  await host.restart()
  await snapshot(0, "restart expires prior child approval")
  await queuedCompleted(afterRestart, [restartChild])
  await idle("restart settles the orphaned child")
  const recovered = await history(restartChild)
  assert.ok(recovered.some(message => message.type === "idle" && ["interrupted", "failed"].includes(message.outcome)))
  assert.equal((await chat.file("restart.txt", binding.revision)).status, 409)
  requireStatus(await reply(restart), 404, "a stale approval cannot restart a write")

  requireStatus(await den.setFeature(orgId, "cloudChats", false), 200, "turn Cloud chat feature off")
  assert.ok([403, 404].includes((await request("GET", session(child))).status))
})
