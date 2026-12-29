import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { harness, BETA } from "./harness.ts"
import { requestCliSession, serveCliSession } from "../../../apps/desktop/electron/cli-session.mjs"

async function setup(t) {
  const cli = harness()
  const home = mkdtempSync(join(tmpdir(), "ow-"))
  cli.io.env = {}
  cli.io.homeDir = home
  cli.io.interactive = true
  let session = { baseUrl: "https://api.app.openworklabs.com", token: "example-desktop", orgId: BETA.id }
  const stop = await serveCliSession(home, async () => session)
  t.after(() => { stop(); rmSync(home, { recursive: true, force: true }) })
  return { ...cli, change: next => { session = next }, home }
}

test("borrow the current Desktop session for login, identity and commands without saving a token", async t => {
  const cli = await setup(t)
  assert.equal(await cli.run("auth", "login", "--json"), 0)
  assert.equal(JSON.parse(cli.out.at(-1)).alreadySignedIn, true)
  assert.equal(await cli.run("auth", "whoami", "--json"), 0)
  const result = JSON.parse(cli.out.at(-1))
  assert.equal(result.credential, "desktop")
  assert.equal(result.organization.id, BETA.id)
  assert.equal(await cli.run("org", "get"), 0)
  const request = cli.sent("GET", "/v1/org").at(-1)
  assert.equal(request.headers.get("authorization"), "Bearer example-desktop")
  assert.equal(request.headers.get("x-openwork-org-id"), BETA.id)
  assert.equal(cli.sent("POST", "/api/auth/device/code").length, 0)
  assert.equal(existsSync(join(cli.home, ".openwork", "profiles.json")), false)
  assert.doesNotMatch([...cli.out, ...cli.err].join(" "), /example-desktop/)
  cli.change(null)
  assert.equal(await cli.run("auth", "whoami"), 1)
})

test("explicit credentials, profiles, custom servers and device flows stay independent", async t => {
  const cli = await setup(t)
  cli.io.env.OPENWORK_API_TOKEN = "explicit"
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.equal(cli.calls[0].headers.get("authorization"), "Bearer explicit")
  delete cli.io.env.OPENWORK_API_TOKEN
  assert.equal(await cli.run("auth", "whoami", "--profile", "missing"), 1)
  cli.io.env.OPENWORK_API_URL = "https://den.test"
  assert.equal(await cli.run("auth", "whoami"), 1)
  delete cli.io.env.OPENWORK_API_URL
  assert.equal(await cli.run("auth", "login", "--start"), 0)
  assert.equal(await cli.run("auth", "login", "--force"), 0)
  assert.equal(await cli.run("auth", "whoami", "--json"), 0)
  assert.equal(JSON.parse(cli.out.at(-1)).credential, "profile")
  assert.equal(cli.sent("POST", "/api/auth/device/code").length, 2)
})

test("CLI logout detaches Desktop without ending its session, and login reconnects", async t => {
  const cli = await setup(t)
  assert.equal(await cli.run("auth", "logout"), 0)
  assert.equal(await cli.run("auth", "whoami"), 1)
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.equal(cli.calls.some(c => c.method === "POST"), false)
})

test("reject stale discovery, insecure API targets and isolated environments", async t => {
  const cli = await setup(t)
  cli.io.env.CI = "true"
  assert.equal(await cli.run("auth", "whoami"), 1)
  delete cli.io.env.CI
  cli.io.env.OPENWORK_CONFIG_DIR = cli.configDir
  assert.equal(await cli.run("auth", "whoami"), 1)
  delete cli.io.env.OPENWORK_CONFIG_DIR
  cli.change({ baseUrl: "http://den.test", token: "private", orgId: BETA.id })
  assert.equal(await cli.run("auth", "whoami"), 1)
  const path = join(cli.home, ".openwork", "cli", "desktop.json")
  const record = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(record.token, undefined)
  cli.change({ baseUrl: "https://den.test", token: "private", orgId: BETA.id })
  writeFileSync(path, JSON.stringify({ ...record, key: randomUUID() }))
  assert.equal(await cli.run("auth", "whoami"), 1)
  assert.equal(cli.calls.length, 0)
})

test("only the requested main frame can answer, with no listeners left behind", async () => {
  const ipc = new EventEmitter()
  const mainFrame = {}
  const contents = {
    mainFrame, isDestroyed: () => false,
    send(channel, id) {
      const reply = channel + ":" + id
      ipc.emit(reply, { sender: {}, senderFrame: mainFrame }, "wrong sender")
      ipc.emit(reply, { sender: contents, senderFrame: {} }, "wrong frame")
      ipc.emit(reply, { sender: contents, senderFrame: mainFrame }, "current")
    },
  }
  assert.equal(await requestCliSession(ipc, contents), "current")
  assert.equal(ipc.eventNames().length, 0)
  assert.equal(await requestCliSession(ipc, null), null)
})
