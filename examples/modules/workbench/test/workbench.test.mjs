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
  inbox: "#messages article", decisions: "#workspace p", board: "#project h1", counter: "progress",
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
