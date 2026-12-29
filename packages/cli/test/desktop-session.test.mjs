import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdtempSync, statSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { harness, BETA } from "./harness.ts"
import { syncCliSession } from "../../../apps/desktop/electron/cli-session.mjs"

async function setup(t) {
  const cli = harness()
  const home = mkdtempSync(join(tmpdir(), "ow-"))
  cli.io.env = {}
  cli.io.homeDir = home
  cli.io.interactive = true
  const path = join(home, ".openwork", "cli", "credentials.json")
  const session = { baseUrl: "https://api.app.openworklabs.com", token: "example-desktop", orgId: BETA.id }
  const change = (next, verified = true) => syncCliSession(home, next, verified)
  change(session)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { ...cli, change, home, path, session }
}

test("use Desktop for login, identity and commands without creating a profile", async t => {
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

test("reject malformed credentials, insecure API targets and isolated environments", async t => {
  const cli = await setup(t)
  cli.io.env.CI = "true"
  assert.equal(await cli.run("auth", "whoami"), 1)
  delete cli.io.env.CI
  cli.io.env.OPENWORK_CONFIG_DIR = cli.configDir
  assert.equal(await cli.run("auth", "whoami"), 1)
  delete cli.io.env.OPENWORK_CONFIG_DIR
  cli.change({ baseUrl: "http://den.test", token: "private", orgId: BETA.id })
  assert.equal(await cli.run("auth", "whoami"), 1)
  assert.equal(existsSync(cli.path), false)
  writeFileSync(cli.path, "{", { mode: 0o600 })
  assert.equal(await cli.run("auth", "whoami"), 1)
  assert.equal(cli.calls.length, 0)
})

test("first CLI command after Desktop exits uses the verified session", async t => {
  const cli = await setup(t)
  cli.change(null)
  const module = new URL("../../../apps/desktop/electron/cli-session.mjs", import.meta.url)
  execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { syncCliSession } from "${module.href}"; syncCliSession(process.argv[1], JSON.parse(process.argv[2]), true)`,
    cli.home, JSON.stringify(cli.session)])
  assert.equal(await cli.run("auth", "whoami", "--json"), 0)
  assert.equal(JSON.parse(cli.out.at(-1)).credential, "desktop")
  assert.equal(cli.calls.some(c => c.method === "POST"), false)
  cli.change(null)
  assert.equal(existsSync(cli.path), false)
  assert.equal(await cli.run("auth", "whoami"), 1)
})

test("keep the same session during revalidation and clear a changed account before verification", async t => {
  const cli = await setup(t)
  cli.change(cli.session, false)
  assert.equal(await cli.run("auth", "whoami"), 0)
  const next = { ...cli.session, token: "changed", orgId: "organization_1" }
  cli.change(next, false)
  assert.equal(await cli.run("auth", "whoami"), 1)
  cli.change(next)
  assert.equal(await cli.run("auth", "whoami"), 0)
  const request = cli.sent("GET", "/v1/me").at(-1)
  assert.equal(request.headers.get("authorization"), "Bearer changed")
  assert.equal(request.headers.get("x-openwork-org-id"), next.orgId)
})

test("Desktop credentials are private and the CLI rejects shared files", { skip: !process.getuid }, async t => {
  const cli = await setup(t)
  assert.equal(statSync(cli.path).mode & 0o777, 0o600)
  assert.equal(statSync(join(cli.home, ".openwork", "cli")).mode & 0o777, 0o700)
  chmodSync(cli.path, 0o644)
  assert.equal(await cli.run("auth", "whoami"), 1)
  cli.change(null)
  assert.equal(existsSync(cli.path), false)
})
