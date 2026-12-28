import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fixture, rejected } from "./fixture.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { home } from "../home/operations.mjs"
import { homeAssets } from "../home/assets.mjs"
import { deviceBridge, connectDevice } from "../home/bridge.mjs"
import { workspace } from "../workspace.mjs"
import { sessions } from "../sessions.mjs"
import { sessionAssets } from "../session-assets.mjs"
import { launcherAssets } from "../launcher.mjs"

const views = [
  { view: "home", requires: ["home.layout@1", "home.read@1", "home.history@1"] },
  { view: "inbox", requires: ["sessions.inbox@1", "sessions.observe@1"] },
]
async function setup(t) {
  const f = await fixture(t, [home, workspace, sessions], {
    config: { rules: { views, home: { owner: ["living"], editor: ["kitchen"] } } },
    assets: new Map([...launcherAssets(), ...homeAssets(), ...sessionAssets()]),
  })
  const bridge = await deviceBridge(["kitchen", "living"])
  t.after(() => bridge.close())
  f.host.bind("tenant", "home", "device", connectDevice(bridge))
  return f
}

test("22, 60 — a browser exports the layout, an independent account reviews it, startup resolves fresh data", async t => {
  const f = await setup(t)
  const secret = f.issue()
  const owner = f.client()
  await owner.call("sessions.create@1", { key: "private", customer: "Unshared thread", participants: [] })
  await owner.call("workspace.start@1", { view: "home" })
  const browser = await browserFor(t)
  const source = await open(browser, f.origin + "/apps", secret)
  await source.getByText("List view").click()
  await source.getByText("Grid view").waitFor()
  await source.getByText("Customize").click()
  const received = source.waitForEvent("download")
  await source.getByText("Export recipe").click()
  const file = await received
  const path = await file.path()
  const portable = await readFile(path, "utf8")
  assert.deepEqual(JSON.parse(portable), { format: "workspace.recipe@1", start: "home", layout: "rows", tools: views })
  assert.ok(!portable.includes(secret))
  assert.doesNotMatch(portable, /private|owner|Unshared thread|credential/)
  const dest = await open(browser, f.origin + "/apps", f.issue("editor", "phone"), true)
  await dest.getByText("Customize").click()
  await dest.locator("input[type=file]").setInputFiles(path)
  await dest.getByText(/Install the rows layout for editor/).waitFor()
  await shot(dest, "60-recipe")
  await dest.getByText("Install for my account").click()
  await dest.getByText("Grid view").waitFor()
  await dest.goto(f.origin + "/")
  await dest.getByRole("switch", { name: "Kitchen" }).waitFor()
  assert.equal(await dest.getByRole("switch", { name: "Living room" }).count(), 0)
  assert.deepEqual(await f.client("editor", "phone").call("sessions.inbox@1"), [])
  await dest.goto(f.origin + "/apps")
  await dest.getByText("Customize").click()
  await dest.getByText("Restore defaults").click()
  await dest.getByText("List view").waitFor()
  await dest.goto(f.origin + "/")
  await dest.getByRole("heading", { name: "Team apps" }).waitFor()
  const withoutKey = await browser.newPage()
  await withoutKey.goto(f.origin + "/home")
  await withoutKey.getByLabel("Access key").fill(f.issue("editor", "desk"))
  await withoutKey.getByText("Continue").click()
  await withoutKey.getByRole("switch", { name: "Kitchen" }).waitFor({ timeout: 5000 })
})

test("60 — wrong version, hidden state, user data and missing grants are refused before install", async t => {
  const f = await setup(t)
  const owner = f.client()
  const recipe = await owner.call("workspace.export@1")
  for (const input of [{ ...recipe, format: "workspace.recipe@2" }, { ...recipe, grants: ["home.switch@1"] }, { ...recipe, data: "customer" }]) {
    await assert.rejects(owner.call("workspace.install@1", { recipe: input, revision: 0 }), rejected("invalid"))
  }
  const changed = { ...recipe, tools: [{ ...views[0], requires: ["home.layout@2"] }] }
  await assert.rejects(owner.call("workspace.install@1", { recipe: changed, revision: 0 }), rejected("missing_requirement"))
  f.setup("branch")
  const account = f.client("owner", "desk", f.actions.filter(tool => tool !== "home.read@1"), "branch")
  await assert.rejects(account.call("workspace.install@1", { recipe, revision: 0 }), rejected("missing_requirement"))
  assert.equal((await account.call("workspace.open@1")).revision, 0)
  const other = f.client("reviewer", "desk", f.actions, "branch")
  await other.call("workspace.install@1", { recipe, revision: 0 })
  await assert.rejects(other.call("workspace.install@1", { recipe, revision: 0 }), rejected("conflict"))
  assert.deepEqual(await other.call("home.layout@1"), { rooms: [], alarms: [], now: f.now })
  assert.deepEqual(await other.call("sessions.inbox@1"), [])
})

test("11 — losing an assigned view restores the trusted launcher without adding settings authority", async t => {
  const f = await setup(t)
  f.host.configure("tenant", { ...f.settings, rules: { ...f.settings.rules, startup: { phone: "home" } } })
  const phone = f.client("owner", "phone")
  assert.equal((await phone.call("workspace.open@1")).start, "home")
  await assert.rejects(phone.call("workspace.start@1", { view: "inbox" }), rejected("view_forbidden"))
  await assert.rejects(phone.call("workspace.start@1", { view: null }), rejected("managed_device"))
  f.host.configure("tenant", { ...f.settings, rules: { ...f.settings.rules, views: [views[1]], startup: { phone: "home" } } })
  const fresh = await phone.call("workspace.open@1")
  assert.equal(fresh.managed, true)
  assert.equal(fresh.start, null)
  assert.deepEqual(fresh.tools, [])
  const page = await open(await browserFor(t), f.origin + "/", f.issue("owner", "phone"), true)
  await page.getByText(/assigned app is unavailable/).waitFor()
  assert.equal(await page.getByRole("button").count(), 1)
  await page.getByRole("button", { name: "Sign out" }).click()
  await page.getByLabel("Access key").waitFor()
})
