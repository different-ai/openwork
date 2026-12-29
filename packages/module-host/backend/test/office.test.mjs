import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { mcp } from "../examples/check.mjs"
import { openOffice } from "../examples/office.mjs"
import { remoteBackend, workerdBackend } from "../transports.mjs"
import { reviewInstallation } from "../install.mjs"
import meetings from "../examples/meetings.json" with { type: "json" }
import policy from "../examples/office.json" with { type: "json" }

const cwd = new URL("../", import.meta.url)
const cli = (...args) => execFileSync(process.execPath, ["cli.mjs", ...args], { cwd, encoding: "utf8" })
const approved = "b946531f2e86ccf4cb5b30d06372368b8f80e16e5277dca55b594103f5a24693"
const record = { id: "m1", title: "Planning", notes: "Review the launch checklist." }

test("offline plan and live Python service work with a generated client and OpenWork's chat bridge", { timeout: 30_000 }, async t => {
  const plan = JSON.parse(cli("plan", "examples/meetings.json", "examples/office.json"))
  assert.deepEqual(plan, reviewInstallation(meetings, policy))
  assert.equal(plan.digest, approved)
  const directory = await mkdtemp(join(tmpdir(), "openwork-backend-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, "meetings.mts")
  const source = cli("client", "examples/meetings.json", plan.descriptorDigest)
  await writeFile(file, source)
  const { createClient } = await import(pathToFileURL(file).href)
  const token = randomBytes(32).toString("base64url")
  const child = spawn("python3", ["examples/meetings.py"], {
    cwd, env: { PATH: process.env.PATH, OPENWORK_BACKEND_TOKEN: token },
  })
  const closed = once(child, "close")
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGTERM")
    await closed
  })
  let log = ""
  child.stderr.setEncoding("utf8").on("data", chunk => { log += chunk })
  const lines = createInterface({ input: child.stdout })
  const [origin] = await Promise.race([once(lines, "line"), closed.then(() => [""])])
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const backend = remoteBackend({ origin, token })
  await assert.rejects(openOffice(backend, plan.descriptorDigest), { code: "review_changed" })
  const office = await openOffice(backend, approved)
  t.after(office.close)
  const client = createClient(office.client)
  const request = mcp(office.tools)
  const summary = { id: "m1", title: "Planning" }
  assert.deepEqual(await client.searchMeetings({ query: "planning" }, { request: "personal-search" }), [summary])
  assert.deepEqual(await client.getMeeting({ id: "m1" }, { request: "personal-read" }), record)
  await assert.rejects(client.getMeeting({ id: "other" }), { code: "access_denied" })
  const catalog = (await request("tools/list")).result.tools
  assert.deepEqual(catalog.map(tool => tool.name), ["meetings_getMeeting"])
  assert.deepEqual(catalog[0].inputSchema, meetings.functions[1].input)
  assert.equal(catalog[0].description, meetings.functions[1].description)
  assert.equal(catalog[0].annotations.readOnlyHint, true)
  const tool = { name: "meetings_getMeeting", arguments: { id: "m1" } }
  const answer = await request("tools/call", tool)
  assert.deepEqual(JSON.parse(answer.result.content[0].text), record)
  for (const invalid of [
    { name: "meetings_searchMeetings", arguments: { query: "planning" } },
    { ...tool, arguments: { id: "other" } }, { ...tool, arguments: { id: "m1", memberId: "alex" } },
  ]) assert.match((await request("tools/call", invalid)).error.message, /unavailable/)
  assert.equal(office.revokeAgent(), true)
  assert.match((await request("tools/list")).error.message, /unavailable/)
  assert.match((await request("tools/call", tool)).error.message, /unavailable/)
  // The person's separate read grant is still available until the feature is withdrawn.
  assert.deepEqual(await client.getMeeting({ id: "m1" }, { request: "personal-read" }), record)
  office.disable()
  assert.deepEqual((await office.client.discover()).operations, [])
  await assert.rejects(client.getMeeting({ id: "m1" }, { request: "personal-read" }), { code: "access_denied" })
  const events = []
  await office.drainAudit(event => { events.push(event); return event.event })
  await office.close()
  const result = execFileSync(process.execPath, ["examples/check.mjs", origin, approved], {
    cwd, encoding: "utf8", timeout: 12_000, env: { PATH: process.env.PATH, OPENWORK_BACKEND_TOKEN: token },
  })
  assert.deepEqual(JSON.parse(result), { functions: ["searchMeetings", "getMeeting"], tools: ["meetings_getMeeting"], revoked: true })
  child.kill("SIGTERM")
  assert.deepEqual(await closed, [0, null])
  const audit = log.trim().split("\n").map(line => JSON.parse(line))
  assert.deepEqual(audit.map(e => [e.actor.actorId, e.name]), [
    ["alex", "searchMeetings"], ["alex", "getMeeting"], ["assistant", "getMeeting"], ["alex", "getMeeting"],
    ["alex", "searchMeetings"], ["alex", "getMeeting"], ["assistant", "getMeeting"],
  ])
  const agent = audit[2]
  assert.ok(events.some(e => e.status === "succeeded" && e.request === agent.requestId &&
    e.actor === "assistant" && e.member === "alex" && e.org === "demo" && e.app === "office"))
  for (const secret of [token, office.tools.token]) {
    assert.ok(!JSON.stringify([source, catalog, answer, audit, events]).includes(secret))
  }
})

test("the same installation and grants work through a Fetcher fixture, with fail-closed tool discovery", async t => {
  const calls = []
  const backend = workerdBackend({
    token: "fixture", service: {
      async fetch(request) {
        assert.equal(request.headers.get("authorization"), "Bearer fixture")
        if (request.method === "GET") return Response.json(meetings)
        const call = await request.json()
        calls.push(call)
        return Response.json({ requestId: call.requestId, result: record })
      },
    },
  })
  const office = await openOffice(backend, approved)
  t.after(office.close)
  const request = mcp(office.tools)
  const tool = { name: "meetings_getMeeting", arguments: { id: "m1" } }
  assert.deepEqual(JSON.parse((await request("tools/call", tool)).result.content[0].text), record)
  assert.equal(calls[0].actor.kind, "agent")
  office.disable()
  assert.deepEqual((await request("tools/list")).result.tools, [])
  assert.match((await request("tools/call", tool)).error.message, /unavailable/)
  assert.equal(calls.length, 1)
})
