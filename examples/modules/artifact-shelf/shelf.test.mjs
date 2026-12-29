import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "../../../packages/module-host/client.mjs"
import { browserFor, open, shot } from "../workbench/test/browser.mjs"
import { startShelf, demoAccount } from "./start.mjs"

const refused = code => error => error.code === code
const document = { title: "Field plan", body: "Two windows and an oak table." }
const email = "visitor@example.invalid"

async function demo(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "artifact-shelf-"))
  let app
  async function start() {
    app = await startShelf({ root, ...options })
    return {
      service: app,
      owner: connect(app.origin, app.keys.owner),
      agent: connect(app.origin, app.keys.agent),
      visitor: connect(app.guest, app.keys.visitor),
      other: connect(app.guest, app.keys.other),
      async restart() { await app.close(); return start() },
    }
  }
  t.after(async () => { await app?.close(); rmSync(root, { recursive: true, force: true }) })
  return start()
}

test("an agent creates once, a guest can read only a shared revision, and changing it ends access", async t => {
  const { service, owner, agent, visitor, other, restart } = await demo(t, { seed: false })
  const request = { request: "save" }
  const note = await agent.call("shelf.create@1", document, request)
  const item = { key: note.key }
  assert.deepEqual(await agent.call("shelf.create@1", document, request), note)
  assert.equal((await owner.call("shelf.list@1")).length, 1)
  assert.deepEqual((await visitor.discover()).operations.map(op => op.action), ["reader.open@1"])
  assert.equal((await fetch(service.guest + "/v1/actions")).status, 401)
  await assert.rejects(connect(service.origin, service.keys.visitor).discover(), refused("invalid_credential"))
  await assert.rejects(agent.call("shelf.share@1", { ...note, email }), refused("missing_permission"))
  await assert.rejects(agent.call("shelf.open@1", item), refused("missing_permission"))
  await assert.rejects(visitor.call("reader.open@1", item), refused("not_shared"))
  const shared = await owner.call("shelf.share@1", { ...note, email })
  await assert.rejects(other.call("reader.open@1", { ...item, email }), refused("invalid"))
  await assert.rejects(other.call("reader.open@1", item), refused("not_shared"))
  await assert.rejects(owner.call("shelf.read-shared@1", { ...item, email }), refused("missing_permission"))
  const view = await visitor.call("reader.open@1", item)
  assert.deepEqual(Object.keys(view).sort(), ["body", "revision", "title", "until"])
  assert.equal(view.body, document.body)
  const fresh = await restart()
  assert.equal((await fresh.visitor.call("reader.open@1", item, request)).body, document.body)
  await assert.rejects(fresh.owner.call("shelf.edit@1", { ...note, ...document }), refused("conflict"))
  await fresh.owner.call("shelf.edit@1", { ...shared, ...document, body: "A new private draft" })
  await assert.rejects(fresh.visitor.call("reader.open@1", item, request), refused("not_shared"))
})

test("a repeated read checks the external identity, the current grant, revocation and the exact end time", async t => {
  let verified = true, now = Date.now()
  const { owner, visitor } = await demo(t, {
    clock: () => now,
    identify: actor => ({ ...demoAccount(actor), verified }),
  })
  let [row] = await owner.call("shelf.list@1")
  const item = { key: row.key }
  const read = () => visitor.call("reader.open@1", item, { request: "read" })
  const share = async email => { row = await owner.call("shelf.share@1", { ...item, revision: row.revision, email }) }
  await share(email)
  await read()
  verified = false
  await assert.rejects(read(), refused("unverified"))
  verified = true
  await share(null)
  await assert.rejects(read(), refused("not_shared"))
  await share(email)
  now = (await read()).until
  await assert.rejects(read(), refused("not_shared"))
})

test("losing verified identity during a request withholds the response", async t => {
  let calls = 0
  const { owner, visitor } = await demo(t, {
    identify: actor => ({ ...demoAccount(actor), verified: ++calls === 1 }),
  })
  const [{ key, revision }] = await owner.call("shelf.list@1")
  await owner.call("shelf.share@1", { key, revision, email })
  await assert.rejects(visitor.call("reader.open@1", { key }), refused("unverified"))
  assert.equal(calls, 2)
})

test("the phone loses a revoked note while open and the owner keeps an unsaved edit", async t => {
  const { service } = await demo(t)
  const browser = await browserFor(t)
  const owner = await open(browser, service.origin + "/", service.keys.owner)
  const guest = await open(browser, service.guest + "/", service.keys.visitor, true)
  await owner.getByText("Share for one hour").click()
  await owner.locator("#item:visible").waitFor()
  const key = await owner.locator("#item").inputValue()
  await guest.getByLabel("Item ID").fill(key)
  await guest.getByRole("button", { name: "Open note" }).click()
  await guest.getByText("Site visit notes").waitFor()
  for (const page of [owner, guest]) {
    assert.equal(new URL(page.url()).hash, "")
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  }
  await shot(owner, "shelf-owner")
  await shot(guest, "shelf-guest")
  await owner.getByLabel("Body").fill("A private unsaved change")
  await owner.getByRole("button", { name: "Stop sharing" }).click()
  await owner.getByText("Guest access ended.").waitFor()
  await guest.getByRole("alert").waitFor()
  assert.equal(await guest.locator("article h2").textContent(), "")
  assert.equal(await guest.locator("#text").textContent(), "")
  assert.equal(await owner.getByLabel("Body").inputValue(), "A private unsaved change")
  await owner.getByRole("button", { name: "Save privately" }).click()
  await owner.getByText("Private note saved.").waitFor()
  await owner.getByRole("button", { name: "New note" }).click()
  await owner.getByLabel("Title", { exact: true }).fill("Separate note")
  await owner.getByLabel("Body").fill("<script>never execute</script>")
  await owner.getByRole("button", { name: "Save privately" }).click()
  await owner.getByText("Separate note").waitFor()
  await owner.getByLabel("Search titles").fill("Site")
  assert.equal(await owner.locator("nav button").count(), 1)
  await owner.locator("nav button").click()
  await owner.getByText("Your note · Revision 4").waitFor()
  assert.equal(await owner.getByLabel("Body").inputValue(), "A private unsaved change")
  await owner.getByText("Sign out").click()
  await owner.getByLabel("Owner key").waitFor()
})

test("a denied read can be repeated after a grant and an expiring grant cannot survive identity lookup", async t => {
  let now = Date.now(), cutoff
  let checks = 0
  const { owner, visitor } = await demo(t, {
    clock: () => now,
    identify: actor => {
      if (++checks === 5) now = cutoff
      return demoAccount(actor)
    },
  })
  const [{ key, revision }] = await owner.call("shelf.list@1")
  const read = () => visitor.call("reader.open@1", { key }, { request: "same-read" })
  await assert.rejects(read(), refused("not_shared"))
  await owner.call("shelf.share@1", { key, revision, email })
  cutoff = (await read()).until
  assert.equal(checks, 3)
  now = cutoff - 1
  await assert.rejects(read(), refused("not_shared"))
  assert.equal(now, cutoff)
})
