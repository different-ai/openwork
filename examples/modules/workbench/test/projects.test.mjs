import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { fixture, rejected } from "./fixture.mjs"
import { projects } from "../projects.mjs"
import { projectView } from "../project-client.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { projectAssets } from "../project-assets.mjs"

const key = "launch"
const cards = [
  { id: "one", title: "Check delivery times", state: "doing" },
  { id: "two", title: "Confirm the location", state: "done" },
  { id: "three", title: "Share the packing list", state: "todo" },
]
const title = "Field visit"
const members = ["editor", "helper", "timer", "reviewer"]
async function setup(t) {
  const f = await fixture(t, [projects], { assets: projectAssets(), config: {
    rules: { tests: { runners: ["timer"], required: ["unique-card-ids", "has-deliverables"] } },
  } })
  await f.client().call("projects.create@1", { key, title, cards, members })
  return f
}

test("24 — attribute agent and human edits and remove cached content from a live client on revocation", async t => {
  const f = await setup(t)
  const browser = await browserFor(t)
  const reader = await open(browser, f.origin + "/board", f.issue("editor", "phone"))
  await reader.getByText("Revision 1", { exact: true }).waitFor()
  const helper = f.client("helper")
  await helper.call("projects.edit@1", { key, revision: 1, title: "Updated visit", cards })
  await reader.getByText("Updated visit").waitFor()
  const owner = f.client()
  const state = await owner.call("projects.open@1", { key })
  assert.deepEqual(state.events.map(event => event.actor), ["owner", "helper"])
  await owner.call("projects.share@1", { key, revision: state.revision, members: ["reviewer"] })
  await reader.getByRole("alert").waitFor()
  assert.equal(await reader.locator("#project").innerText(), "")
  await assert.rejects(helper.call("projects.open@1", { key, cursor: state.cursor }), rejected("access_denied"))
  await assert.rejects(helper.call("projects.edit@1", { key, revision: 3, title, cards }), rejected("access_denied"))
  await assert.rejects(helper.call("projects.edit@1", { key, revision: 1, title, cards }), rejected("access_denied"))
})

test("25 — a human changes the board and a second phone view follows the same revision", async t => {
  const f = await setup(t)
  const browser = await browserFor(t)
  const board = await open(browser, f.origin + "/board", f.issue())
  const counter = await open(browser, f.origin + "/counter", f.issue("editor", "phone"), true)
  await counter.getByText("1 of 3").waitFor()
  await board.getByLabel("Status of Check delivery times").selectOption("done")
  await Promise.all([board, counter].map(page => page.getByText("Revision 2", { exact: true }).waitFor()))
  await counter.getByText("2 of 3").waitFor()
  await shot(board, "25-board")
  await shot(counter, "25-counter")
  const selections = []
  const fake = { follow(_action, _input, render) { selections.push(render); return () => {} } }
  let cache
  const view = projectView(value => { cache = value }, assert.fail)
  view.select(fake, key)
  selections[0]({ account: "first" })
  view.select(fake, key)
  assert.equal(cache, null)
  selections[1]({ account: "second" })
  selections[0]({ account: "late" })
  assert.equal(cache.account, "second")
})

test("54 — edit, run checks in a separate worker, approve independently and invalidate all evidence on a newer revision", async t => {
  const f = await setup(t)
  const author = f.client()
  const reviewer = f.client("reviewer")
  const runTests = async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../test-runner.mjs", import.meta.url)), key], {
      env: { OPENWORK_MODULE_ORIGIN: f.origin, OPENWORK_MODULE_CREDENTIAL: f.issue("timer", "worker", ["projects.open@1", "projects.tested@1"]) },
    })
    return JSON.parse(stdout)
  }
  const first = await author.call("projects.edit@1", { key, title: "Delivery", revision: 1, cards })
  const version = { key, revision: first.revision, digest: first.value.digest }
  const tests = await runTests()
  assert.equal(tests.digest, version.digest)
  assert.ok(tests.checks.every(check => check.passed))
  await assert.rejects(author.call("projects.approve@1", version), rejected("independent_review"))
  await assert.rejects(author.call("projects.tested@1", { ...version, checks: tests.checks }), rejected("runner_required"))
  assert.equal((await reviewer.call("projects.approve@1", version)).value.approvedBy, "reviewer")
  const next = await author.call("projects.edit@1", { key, title, revision: first.revision, cards: [...cards, cards[0]] })
  assert.equal((await reviewer.call("projects.open@1", { key })).evidence, null)
  await assert.rejects(reviewer.call("projects.approve@1", version), rejected("stale_revision"))
  assert.equal((await runTests()).checks[0].passed, false)
  await assert.rejects(reviewer.call("projects.approve@1", { key, revision: next.revision, digest: next.value.digest }), rejected("untested"))
})
