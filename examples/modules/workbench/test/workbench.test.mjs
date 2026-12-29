import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { startWorkbench } from "../start.mjs"
import { connect } from "../../../../packages/module-host/client.mjs"
import { browserFor, open, shot } from "./browser.mjs"

async function demo(t, rendering) {
  const root = mkdtempSync(join(tmpdir(), "workbench-test-"))
  const failures = []
  let server
  const start = async () => { server = await startWorkbench({ root, rendering, onError: error => failures.push(error.message) }) }
  t.after(async () => { await server?.close(); rmSync(root, { recursive: true, force: true }) })
  await start()
  return { get server() { return server }, failures, async restart() { await server.close(); await start() } }
}

const ready = {
  arrivals: "#queue p", inbox: "#messages article", decisions: "#workspace p", board: "#project h1", counter: "progress",
  territory: "#choices input", invoice: "#lines .item", memory: "#health", home: "#rooms button",
  fleet: "form button:enabled", transcript: "#segments button", slides: "#pair:enabled", review: ".review-list article",
  daybook: "#record", mixer: "#tracks .track", lighting: "#produce:enabled", studio: "#produce:enabled",
}

test("the combined launcher opens every advertised view, with no credentials in URLs or horizontal overflow", { timeout: 90_000 }, async t => {
  const { server, failures } = await demo(t, true)
  const page = await open(await browserFor(t), server.origin + "/", server.links.owner)
  page.on("pageerror", error => failures.push(error.message))
  page.on("request", req => {
    const url = new URL(req.url())
    if (!["blob:", "data:"].includes(url.protocol) && (url.origin !== server.origin || req.url().includes(server.links.owner))) failures.push(url.pathname)
  })
  const apps = page.locator("#apps a")
  await apps.first().waitFor()
  const routes = await apps.evaluateAll(items => items.map(link => link.pathname.slice(1)))
  assert.deepEqual(routes.sort(), Object.keys(ready).sort())
  assert.equal(page.url(), server.origin + "/")
  await shot(page, "00-workbench")
  for (const route of routes) {
    await page.locator('#apps [href="/' + route + '"]').click()
    await page.locator(ready[route]).first().waitFor()
    assert.equal(await page.getByRole("alert").count(), 0, route)
    for (const width of [1160, 390]) {
      await page.setViewportSize({ width, height: 860 })
      const over = await page.locator("body").evaluate(node => node.scrollWidth - node.clientWidth)
      assert.ok(over <= 1, route + " overflows by " + over + " pixels at " + width)
    }
    await page.goto(server.origin + "/apps")
  }
  assert.deepEqual(failures, [])
  await page.getByRole("button", { name: "Sign out" }).click()
  await page.getByLabel("Access key").waitFor()
  await page.goto(server.origin + "/board")
  await page.getByLabel("Access key").waitFor()
  assert.deepEqual(failures, [])
})

test("seeding is repeatable and fresh sessions see new durable edits after the complete host restarts", async t => {
  const demoState = await demo(t, false)
  let { server } = demoState
  const client = connect(server.origin, server.links.owner)
  const original = await client.call("projects.open@1", { key: "launch" })
  await client.call("projects.edit@1", {
    key: original.key, revision: original.revision, title: "Updated title", cards: original.value.cards,
  })
  await demoState.restart()
  server = demoState.server
  const other = connect(server.origin, server.links.editor)
  assert.equal((await other.call("projects.open@1", { key: "launch" })).value.title, "Updated title")
  assert.equal((await other.call("intake.queue@1")).length, 1)
  assert.equal((await other.call("sessions.observe@1", { key: "delivery" })).value.messages.length, 1)
  assert.deepEqual(demoState.failures, [])
})

test("a reviewer sees only permitted actions and a presenter can pair a restricted screen from the launcher", async t => {
  const { server, failures } = await demo(t, true)
  const page = await open(await browserFor(t), server.origin + "/", server.links.reviewer)
  page.on("pageerror", error => failures.push(error.message))
  const visit = async (name, state) => {
    await page.locator('#apps [href="/' + name + '"]').click()
    await page.locator(state).first().waitFor()
    assert.equal(await page.getByRole("alert").count(), 0)
  }
  const back = () => page.locator(".brand").click()
  await visit("decisions", "#workspace p")
  assert.equal(await page.getByText("Open inbox").isVisible(), false)
  await back()
  await visit("counter", "progress")
  assert.equal(await page.getByText("Open board").isVisible(), false)
  await back()
  await visit("studio", "#views p")
  assert.equal(await page.locator("#produce").isVisible(), false)
  await back()
  await visit("slides", "#pair:enabled")
  const pending = page.context().waitForEvent("page", { timeout: 7000 })
  await page.locator("#pair").click()
  const screen = await pending
  await screen.locator("video[data-instance]").waitFor({ timeout: 7000 })
  assert.equal(screen.url(), server.origin + "/screen")
  assert.equal(await screen.locator("button,input,video[controls]").count(), 0)
  await page.getByText("Palette and transition").click()
  await screen.waitForFunction(() => !document.querySelector("video").paused)
  assert.deepEqual(failures, [])
})

test("11 — the tablet starts in a restricted lobby, staff can open the exact receipt and sign-in remains recoverable", async t => {
  const { server, failures } = await demo(t, false)
  const browser = await browserFor(t)
  const lobby = await open(browser, server.origin + "/", server.links.lobby)
  await lobby.setViewportSize({ width: 840, height: 1024 })
  await lobby.getByText("North Studio").waitFor()
  const ask = lobby.getByRole("button", { name: "Ask", exact: true })
  await ask.waitFor()
  assert.equal(await lobby.getByRole("button").count(), 1)
  assert.equal(await lobby.locator("aside,nav").count(), 0)
  assert.equal(lobby.url(), server.origin + "/frontdesk")
  await shot(lobby, "11-frontdesk")
  const device = connect(server.origin, server.links.lobby)
  for (const operation of ["workspace.start@1", "workspace.restore@1", "workspace.install@1", "visits.queue@1", "projects.open@1"]) {
    await assert.rejects(device.call(operation, {}), { code: "missing_permission" })
  }
  const staff = await open(browser, server.origin + "/arrivals", server.links.editor)
  await staff.getByText("No visitors yet.").waitFor()
  await ask.click()
  await lobby.getByText("Your visit is in the queue.").waitFor()
  const agent = connect(server.origin, server.links.editor)
  const [old] = await agent.call("visits.queue@1")
  const canvas = lobby.locator("canvas")
  const rect = await canvas.boundingBox()
  await lobby.mouse.move(rect.x + 40, rect.y + 44)
  await lobby.mouse.down()
  await lobby.mouse.move(rect.x + 100, rect.y + 92, { steps: 12 })
  await lobby.mouse.move(rect.x + 190, rect.y + 18, { steps: 18 })
  await lobby.mouse.up()
  await lobby.getByRole("button", { name: "Save mark" }).click()
  await ask.waitFor()
  await staff.getByText(/Mark saved/).click()
  await staff.getByText(/Revision 2/).waitFor()
  await shot(staff, "11-receipt")
  const [item] = await agent.call("visits.queue@1")
  assert.equal(item.signed, true)
  assert.equal(item.drawing, undefined)
  const pointer = { key: old.key, revision: old.revision }
  await assert.rejects(agent.call("visits.open@1", pointer), { code: "changed" })
  await assert.rejects(agent.call("visits.receive@1", pointer), { code: "changed" })
  await assert.rejects(device.call("visits.open@1", { key: item.key, revision: 2 }), { code: "missing_permission" })
  await staff.getByRole("button", { name: "Meet visitor" }).click()
  await staff.getByText("Met by editor").waitFor()
  await lobby.goto(server.origin + "/apps")
  await lobby.getByRole("button", { name: "Sign out" }).waitFor()
  assert.equal(await lobby.getByText("Customize").isVisible(), false)
  await lobby.getByRole("button", { name: "Sign out" }).click()
  await lobby.getByLabel("Access key").waitFor()
  assert.deepEqual(failures, [])
})
