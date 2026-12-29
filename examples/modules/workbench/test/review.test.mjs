import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { fingerprint, connect } from "../../../../packages/module-host/index.mjs"
import { browserFor, open, shot } from "./browser.mjs"
import { fixture, rejected } from "./fixture.mjs"
import { publicNames } from "../contracts.mjs"
import { player } from "../player/operations.mjs"
import { screenActions } from "../slides/pair.mjs"
import { inbox, registry, recordingAPI } from "../review/inbox.mjs"
import { screeningAssets } from "../screening.mjs"

const packages = [inbox, player]
const allowed = [...publicNames(packages), recordingAPI.action]
const event = { event: "event01", data: { asset: "demo-v1", title: "Project handoff", start: 2, end: 5 } }

async function setup(t, browser = false) {
  const f = await fixture(t, packages, {
    config: { permitted: allowed, rules: { api: { approved: [fingerprint(recordingAPI)] } } },
    assets: browser ? screeningAssets() : undefined,
  })
  const refresh = () => registry(f.host, f.issue("timer", "worker", ["intake.catalog@1"]))()
  const recording = () => f.client("helper", "worker", [recordingAPI.action])
  const publish = async () => {
    const agent = f.client("helper", "worker", ["intake.publish@1"])
    await agent.call("intake.publish@1", recordingAPI)
    agent.close()
    await refresh()
  }
  const worker = async () => {
    const result = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../review/worker.mjs", import.meta.url))], {
      env: { OPENWORK_MODULE_ORIGIN: f.origin, OPENWORK_MODULE_CREDENTIAL: f.issue("timer", "worker", ["intake.pending@1", "intake.index@1"]) },
    })
    return JSON.parse(result.stdout)
  }
  return { f, publish, refresh, worker, recording }
}

test("51 — an agent publishes a reviewed request, a new client discovers its version and schema without the original chat", async t => {
  const { f, publish, refresh, recording } = await setup(t)
  assert.deepEqual((await recording().discover()).operations, [])
  await assert.rejects(f.client("helper").call("intake.publish@1", { ...recordingAPI, fields: { file: "id" } }), rejected("unreviewed"))
  await assert.rejects(f.client("helper").call("intake.publish@1", { ...recordingAPI, endpoint: "https://example.invalid" }), rejected("invalid"))
  await publish()
  await f.stop()
  await f.start()
  assert.equal(await refresh(), 1)
  const credential = f.issue("helper", "worker", [recordingAPI.action])
  const client = connect(f.origin, credential)
  const { operations } = await client.discover()
  assert.equal(operations.length, 1)
  assert.equal(operations[0].permission, "intake.recording@1")
  assert.deepEqual(Object.keys(operations[0].schema.properties.data.properties).sort(), ["asset", "end", "start", "title"])
  await assert.rejects(client.call(recordingAPI.action, { ...event, approve: true }), rejected("invalid"))
  assert.equal((await client.call(recordingAPI.action, event)).status, "received")
  await assert.rejects(client.call("intake.accept@1", { key: event.event }), rejected("missing_permission"))
  f.host.revoke(credential)
  await assert.rejects(client.discover(), rejected("invalid_credential"))
})

test("36 — a recording is delivered twice without UI, a restarted worker and a fresh phone recover one clip", async t => {
  const { f, publish, refresh, worker, recording } = await setup(t, true)
  await publish()
  await assert.rejects(recording().call(recordingAPI.action, { ...event, data: { ...event.data, start: 9 } }), rejected("invalid_range"))
  for (let i = 0; i < 2; i++) {
    const sender = recording()
    await sender.call(recordingAPI.action, event)
    sender.close()
  }
  await assert.rejects(recording().call(recordingAPI.action, { ...event, data: { ...event.data, title: "Different" } }), rejected("event_conflict"))
  await f.stop()
  await f.start()
  await refresh()
  assert.deepEqual(await worker(), [{ key: event.event }])
  await f.stop()
  await f.start()
  await refresh()
  assert.deepEqual(await worker(), [])
  const browser = await browserFor(t)
  const phone = await open(browser, f.origin + "/review", f.issue("reviewer", "phone", ["intake.queue@1", "intake.accept@1", "player.control@1"]), true)
  await phone.getByText("Needs review").waitFor()
  assert.equal(await phone.locator("article").count(), 1)
  await phone.waitForFunction(() => { const media = document.querySelector("video"); return !media.seeking && media.readyState >= 3 })
  await shot(phone, "36-review-phone")
  await phone.getByText("Use in presentation").click()
  await phone.getByText("Ready", { exact: true }).waitFor()
  const screen = await open(browser, f.origin + "/screen#player=stage&controller=reviewer", f.issue("guest", "desk", screenActions))
  await screen.locator("video[data-instance]").waitFor()
  await phone.getByLabel("Player ID").fill("stage")
  await phone.getByText("Play on screen").click()
  await phone.getByText("Cue sent").waitFor()
  await screen.waitForFunction(() => { const video = document.querySelector("video"); return video.currentTime >= 2 && !video.paused })
})
