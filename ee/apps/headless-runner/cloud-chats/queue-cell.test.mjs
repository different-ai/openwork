import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startChatHost } from "./host.mjs"
import { startTestModel } from "./test-model.mjs"

test("the real cell steers in place and drains its queue after restart, Stop and failure", {
  timeout: 120_000, skip: !process.env.WORKERD_BIN || !process.env.NODE_PATH,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-queue-cell-"))
  const model = await startTestModel()
  let host
  t.after(async () => {
    await host?.close()
    await model.close()
    await rm(root, { recursive: true, force: true })
  })
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_CELL_TOKEN: "fixture-queue-token", OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_URL: model.url,
    OPENWORK_CHAT_MODEL_KEY: "fixture-model-token",
  } })
  const sessionId = "ses_queueFixture"
  const session = `/api/session/${sessionId}`
  const sendPath = `${session}/prompt`
  async function request(path, status, body, method = body ? "POST" : "GET", member = false) {
    const response = await fetch(host.url + path, { method, signal: AbortSignal.timeout(15_000), headers: {
      authorization: "Bearer fixture-queue-token", "x-openwork-chat-owner": "org_fixture:usr_fixture", "content-type": "application/json",
      ...(member ? { "x-openwork-chat-surface": "member" } : {}),
    }, body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined }).catch(cause => { throw new Error(`${method} ${path} did not respond`, { cause }) })
    const text = await response.text()
    assert.equal(response.status, status, `${method} ${path}: ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  async function until(check) {
    const deadline = Date.now() + 15_000
    do {
      if (await check()) return
      await delay(75, undefined, { signal: t.signal })
    } while (Date.now() < deadline)
    assert.fail("The queued turn did not settle")
  }
  await request("/api/session", 200, { id: sessionId, title: "Queue test" })
  await request(sendPath, 200, { id: "msg_first", text: "slow 20: Interrupted turn" })
  await until(async () => (await request("/api/session/active", 200)).data[sessionId]?.type === "running")
  const second = { id: "msg_second", text: "Second turn", delivery: "queue" }
  const third = { id: "msg_third", text: "Third turn", delivery: "queue" }
  const dropped = { id: "msg_dropped", text: "Do not run", delivery: "queue" }
  assert.deepEqual(await request(sendPath, 202, second), { queued: true, messageId: second.id, position: 1 })
  assert.deepEqual(await request(sendPath, 202, third), { queued: true, messageId: third.id, position: 2 })
  await request(sendPath, 202, dropped)
  await request(session, 409, undefined, "DELETE", true)
  assert.deepEqual((await request(`${session}/inbox`, 200)).data.map(item => item.id), [second.id, third.id, dropped.id])
  assert.equal((await request(sendPath, 409, { id: "msg_legacy", text: "Legacy caller" })).error, "cloud_run_busy")
  await request(`${session}/inbox/${dropped.id}`, 204, undefined, "DELETE", true)
  await host.restart()
  await until(async () => (await request(`/runs/${sessionId}`, 200)).runs.some(run => run.messageId === third.id && run.status === "completed"))
  const transcript = (await request(`${session}/message?limit=100&order=asc`, 200)).data
  assert.deepEqual(transcript.filter(item => item.type === "user").map(item => item.id), ["msg_first", second.id, third.id])
  assert.deepEqual(await request(sendPath, 202, second), { queued: true, messageId: second.id, position: 1 })
  const { runs } = await request(`/runs/${sessionId}`, 200)
  assert.deepEqual(runs.map(run => [run.messageId, run.status]), [
    [dropped.id, "cancelled"], [third.id, "completed"], [second.id, "completed"], ["msg_first", "cancelled"],
  ])
  await request(sendPath, 200, { id: "msg_tool", text: "Queue proof tool boundary" })
  await until(async () => (await request("/api/session/active", 200)).data[sessionId]?.type === "running")
  assert.deepEqual(await request(sendPath, 202, { id: "msg_steer", text: "steer marker: Cell correction", delivery: "steer" }), {
    steered: true, messageId: "msg_steer",
  })
  await until(async () => (await request(`/runs/${sessionId}`, 200)).runs.some(run => run.messageId === "msg_steer" && run.status === "completed"))
  const final = (await request(`${session}/message?limit=100&order=asc`, 200)).data
  assert.ok(final.some(item => item.content?.some(part => part.type === "text" && part.text?.includes("Saw steer: Cell correction"))))
  const fromTool = final.slice(final.findIndex(item => item.id === "msg_tool"))
  assert.equal(fromTool.filter(item => item.type === "idle").length, 1)


  const finish = async (messageId, status) => until(async () =>
    (await request(`/runs/${sessionId}`, 200)).runs.some(run => run.messageId === messageId && run.status === status))
  await request(sendPath, 200, { id: "msg_stop", text: "slow 20: Stop this turn" })
  await until(async () => (await request("/api/session/active", 200)).data[sessionId]?.type === "running")
  await request(sendPath, 202, { id: "msg_after_stop", text: "After Stop", delivery: "queue" })
  await request(`${session}/interrupt`, 200, "", "POST", true)
  await finish("msg_stop", "cancelled")
  await finish("msg_after_stop", "completed")

  await request(sendPath, 200, { id: "msg_failure", text: "Queue proof failure" })
  await request(sendPath, 202, { id: "msg_after_failure", text: "After failure", delivery: "queue" })
  await finish("msg_failure", "failed")
  await finish("msg_after_failure", "completed")

  await request(sendPath, 200, { id: "msg_atomic_stop", text: "slow 20: Stop and withdraw" })
  await until(async () => (await request("/api/session/active", 200)).data[sessionId]?.type === "running")
  await request(sendPath, 202, { id: "msg_withdraw", text: "Remove this draft", delivery: "queue" })
  await request(sendPath, 202, { id: "msg_keep", text: "Keep this draft", delivery: "queue" })
  const interrupted = await request(`${session}/interrupt`, 200, { withdrawInboxIds: ["msg_withdraw", "msg_absent"] }, "POST", true)
  assert.deepEqual(interrupted, { interrupted: true, withdrawnInboxIds: ["msg_withdraw"] })
  await finish("msg_atomic_stop", "cancelled")
  await finish("msg_withdraw", "cancelled")
  await finish("msg_keep", "completed")
  const afterStop = (await request(`${session}/message?limit=100&order=asc`, 200)).data
  assert.ok(!afterStop.some(item => item.id === "msg_withdraw"))
  await request(session, 404, undefined, "DELETE")
  await request(session, 204, undefined, "DELETE", true)
  await host.restart()
  await request(session, 404, undefined, "GET", true)
  await request(`/runs/${sessionId}`, 404)
  await request("/api/session", 409, { id: sessionId, title: "Delayed create retry" })
  await request(sendPath, 404, second)
})
