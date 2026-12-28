import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { browserFor, open, shot } from "./browser.mjs"
import { sessionAssets } from "../session-assets.mjs"
import { fileURLToPath } from "node:url"
import { sessions, decisionInput, noAttachments } from "../sessions.mjs"
import { fixture, rejected } from "./fixture.mjs"

const thread = { key: "alpha", customer: "Store 12", participants: ["editor", "reviewer", "helper"] }
const batch = { destination: "ledger", items: [{ line: "l1", cents: 540 }, { line: "l2", cents: 540 }], lifetime: 10 }
const setup = t => fixture(t, [sessions], {
  config: { rules: { attachments: "deny" } },
  assets: sessionAssets(),
  register: host => host.policy("attachments", noAttachments),
})
async function start(f) {
  const owner = f.client()
  await owner.call("sessions.create@1", thread)
  const request = { key: thread.key, via: "send", text: "Prepare the batch." }
  const run = await owner.call("sessions.submit@1", request, { request: "first" })
  return { owner, request, ...run }
}
async function terminal(f, action, input) {
  const child = spawn(process.execPath, [
    fileURLToPath(new URL("../../../../packages/module-host/cli.mjs", import.meta.url)), "call", action,
  ], { env: { OPENWORK_MODULE_ORIGIN: f.origin, OPENWORK_MODULE_CREDENTIAL: f.issue("owner", "terminal") } })
  let out = "", err = ""
  child.stdout.on("data", chunk => out += chunk)
  child.stderr.on("data", chunk => err += chunk)
  child.stdin.end(JSON.stringify(input))
  const [code] = await once(child, "close")
  return { code, body: JSON.parse(code ? err : out) }
}

test("12 — two views open one authorized run grouped by customer and owner", async t => {
  const f = await setup(t)
  const { owner, request, run } = await start(f)
  const other = f.client("editor", "phone")
  await owner.call("sessions.create@1", { ...thread, key: "beta" })
  await other.call("sessions.create@1", { ...thread, key: "internal", participants: [] })
  assert.deepEqual((await owner.call("sessions.inbox@1")).map(g => [g.owner, g.customer, g.threads.length]), [["owner", "Store 12", 2]])
  assert.equal((await other.call("sessions.inbox@1")).length, 2)
  assert.deepEqual(await f.client("guest").call("sessions.inbox@1"), [])
  await assert.rejects(f.client("guest").call("sessions.observe@1", { key: "alpha" }), rejected("access_denied"))
  const views = await Promise.all([owner, other].map(c => c.call("sessions.observe@1", { key: "alpha" })))
  assert.deepEqual(views.map(view => view.value.run.id), [run, run])
  await assert.rejects(owner.call("sessions.submit@1", request), rejected("running"))
  assert.equal((await owner.call("sessions.submit@1", request, { request: "first" })).run, run)
})

test("14 — a separate terminal process resumes by cursor after the original client closes", async t => {
  const f = await setup(t)
  const { owner, run } = await start(f)
  const state = await owner.call("sessions.observe@1", { key: "alpha" })
  owner.close()
  await f.client("helper").call("sessions.submit@1", { key: "alpha", via: "steer", text: "Keep the receipt." })
  await f.stop()
  await f.start()
  const { code, body } = await terminal(f, "sessions.observe@1", { key: "alpha", cursor: state.cursor })
  assert.equal(code, 0)
  assert.equal(body.value.run.id, run)
  assert.equal(body.value.messages.length, 2)
  assert.deepEqual(body.events.map(e => e.detail.kind), ["steer"])
})

test("13 — two independent reviewers race, exactly one resumes the intended run", async t => {
  const f = await setup(t)
  const { owner, run, revision } = await start(f)
  const review = await owner.call("sessions.propose@1", { key: "alpha", revision, ...batch })
  owner.close()
  const phone = f.client("reviewer", "phone")
  const other = f.client("editor")
  assert.deepEqual(await phone.call("sessions.pending@1"), [review])
  const race = await Promise.allSettled([phone, other].map(c => c.call("sessions.answer@1", { ...decisionInput(review), allow: true })))
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1)
  assert.equal(race.find(r => r.status === "rejected").reason.code, "stale")
  assert.deepEqual(await phone.call("sessions.pending@1"), [])
  assert.deepEqual((await other.call("sessions.observe@1", { key: "alpha" })).value.run, { id: run, status: "working", resumptions: 1 })
})

test("48 — a second person approves exact inputs, expiry survives retries, delivery happens once", async t => {
  const f = await setup(t)
  const { owner, revision } = await start(f)
  const phone = f.client("reviewer", "phone")
  const propose = async (v, changes = {}) => decisionInput(await owner.call("sessions.propose@1", { key: "alpha", revision: v, ...batch, ...changes }))
  const first = await propose(revision)
  const answer = { ...first, allow: true }
  await assert.rejects(owner.call("sessions.answer@1", answer), rejected("independent_review"))
  await assert.rejects(f.client("helper").call("sessions.answer@1", answer), rejected("human_required"))
  await assert.rejects(phone.call("sessions.answer@1", { ...answer, items: answer.items.toReversed() }), rejected("changed"))
  await phone.call("sessions.answer@1", answer)
  await assert.rejects(owner.call("sessions.deliver@1", { ...first, destination: "elsewhere" }), rejected("changed"))
  const second = await propose(revision + 2, { items: [{ line: "l1", cents: 541 }] })
  await assert.rejects(owner.call("sessions.deliver@1", first), rejected("stale"))
  await assert.rejects(owner.call("sessions.deliver@1", second), rejected("stale"))
  await phone.call("sessions.answer@1", { ...second, allow: true })
  f.advance(10_000)
  await assert.rejects(owner.call("sessions.deliver@1", second), rejected("expired"))
  const third = await propose(revision + 4)
  await phone.call("sessions.answer@1", { ...third, allow: true })
  const send = () => owner.call("sessions.deliver@1", third, { request: "send-once" })
  const results = await Promise.all([send(), send()])
  assert.deepEqual(results[0], results[1])
  await assert.rejects(owner.call("sessions.deliver@1", third), rejected("stale"))
  const events = (await owner.call("sessions.observe@1", { key: "alpha" })).events
  assert.equal(events.filter(event => event.detail?.kind === "delivered").length, 1)
})

test("39 — upload, drop, agent, queue, steer and terminal fail at the same mandatory boundary", async t => {
  const f = await setup(t)
  const { owner, request } = await start(f)
  const upload = { key: thread.key, filename: "note.txt", content: "The delivery window is open." }
  const res = await fetch(f.origin + "/v1/call", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + f.issue() },
    body: JSON.stringify({ action: "sessions.upload@1", input: upload, request: "direct" }),
  })
  assert.equal(res.status, 403)
  assert.equal((await terminal(f, "sessions.upload@1", upload)).body.code, "policy_denied")
  for (const via of ["drop", "send", "queue", "steer", "agent"]) {
    const client = via === "agent" ? f.client("helper") : owner
    await assert.rejects(client.call("sessions.submit@1", { ...request, via, files: ["any-file"] }), rejected("policy_denied"))
  }
  f.setup("control", { ...f.settings, rules: { attachments: "allow" } })
  const other = f.client("owner", "desk", f.actions, "control")
  await other.call("sessions.create@1", thread)
  const { file } = await other.call("sessions.upload@1", upload)
  assert.ok((await other.call("sessions.submit@1", { ...request, files: [file] })).run)
  const remove = f.host.policy("attachments", noAttachments)
  remove()
  await assert.rejects(owner.call("sessions.submit@1", { ...request, via: "queue" }), rejected("policy_denied"))
  assert.equal((await owner.call("sessions.observe@1", { key: "alpha" })).value.messages.length, 1)
})

test("12–14, 39, 48 — a live terminal watches the browser, survives a closed view and receives exactly one approval", { timeout: 25_000 }, async t => {
  const f = await setup(t)
  const { owner, run } = await start(f)
  const watch = spawn(process.execPath, [
    fileURLToPath(new URL("../../../../packages/module-host/cli.mjs", import.meta.url)), "watch", "sessions.observe@1",
  ], { env: { OPENWORK_MODULE_ORIGIN: f.origin, OPENWORK_MODULE_CREDENTIAL: f.issue("owner", "terminal") } })
  const rows = createInterface({ input: watch.stdout })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await rows.next()).value)
  t.after(() => { if (watch.exitCode === null) watch.kill() })
  watch.stdin.end(JSON.stringify({ key: thread.key }))
  const head = await read()
  assert.equal(head.value.run.id, run)
  const browser = await browserFor(t)
  const desk = await open(browser, f.origin + "/inbox", f.issue())
  await desk.getByText("Prepare the batch.").waitFor()
  assert.match(await desk.locator("#run").textContent(), new RegExp(run))
  await desk.locator("input[type=file]").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("Door code") })
  await desk.getByRole("alert").getByText(/organization rule/).or(desk.getByText(/organization rule/)).first().waitFor()
  const input = { key: thread.key, filename: "note.txt", content: "Door code" }
  assert.equal((await terminal(f, "sessions.upload@1", input)).body.code, "policy_denied")
  const direct = await fetch(f.origin + "/v1/call", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + f.issue() },
    body: JSON.stringify({ action: "sessions.upload@1", input, request: "direct" }),
  })
  assert.equal(direct.status, 403)
  await shot(desk, "39-inbox")
  await desk.getByLabel("Message", { exact: true }).fill("Check the delivery window first.")
  await desk.getByRole("button", { name: "Steer" }).click()
  const event = await read()
  assert.equal(event.value.run.id, run)
  assert.deepEqual(event.events.map(e => e.detail.kind), ["steer"])
  await desk.getByText("Check the delivery window first.").waitFor()
  await desk.getByRole("button", { name: "Request review" }).click()
  await desk.getByText("Needs review").waitFor()
  const review = (await read()).value.review
  await desk.close()
  const [phone, other] = await Promise.all(["reviewer", "editor"].map(name => open(browser, f.origin + "/decisions", f.issue(name, "phone"), true)))
  const approve = page => page.getByRole("button", { name: "Approve $12.50" })
  await Promise.all([phone, other].map(page => approve(page).waitFor()))
  await shot(phone, "13-decisions")
  const replies = [phone, other].map(page => page.waitForResponse(response =>
    response.url().endsWith("/v1/call") && response.request().postDataJSON().action === "sessions.answer@1"))
  await Promise.all([phone, other].map(page => approve(page).click()))
  assert.deepEqual((await Promise.all(replies)).map(reply => reply.status()).sort(), [200, 409])
  const answered = await read()
  assert.deepEqual(answered.value.run, { id: run, status: "working", resumptions: 1 })
  await assert.rejects(owner.call("sessions.deliver@1", { ...decisionInput(review), destination: "other" }), rejected("changed"))
  const reopened = await open(browser, f.origin + "/inbox", f.issue())
  await reopened.getByRole("button", { name: "Post to local ledger" }).click()
  await reopened.getByText(/Batch delivered/).waitFor()
  const resume = await terminal(f, "sessions.observe@1", { key: thread.key, cursor: event.cursor })
  assert.deepEqual(resume.body.events.map(entry => entry.detail.kind), ["review", "approved", "delivered"])
  assert.equal(resume.body.value.messages.length, 2)
})

test("12 and 13 — group and review an authorized thread beyond the first storage page", async t => {
  const f = await setup(t)
  const actor = f.issue("editor")
  for (let i = 0; i < 200; i++) await f.host.invoke(actor, "sessions.create@1", {
    ...thread, participants: [], key: "a" + i,
  })
  const { owner } = await start(f)
  const groups = await owner.call("sessions.inbox@1")
  assert.deepEqual(groups.map(group => group.threads[0].key), ["alpha"])
  await owner.call("sessions.propose@1", { key: "alpha", revision: 2, ...batch })
  const pending = await f.client("reviewer").call("sessions.pending@1")
  assert.deepEqual(pending.map(review => review.key), ["alpha"])
})
