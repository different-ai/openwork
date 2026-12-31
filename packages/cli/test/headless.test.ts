import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { test } from "node:test"
import { bootService, clearState, readState, saveState, stateDir } from "../src/terminal/host-service.ts"
import { harness } from "./harness.ts"

const refresh = "/v1/computer-terminals/refresh"
const source = "rdv_00000000000000000000000001"
const target = "rdv_00000000000000000000000002"

test("an SSH host shows only the public challenge, never a sign-in or its enrollment credential", async () => {
  const cli = harness({
    interactive: true, env: { OPENWORK_API_KEY: "unrelated" },
    routes: call => call.path === refresh ? { body: {
      pending: true, owner: "owner@example.test", label: "Build Mac", platform: process.platform,
      sandbox: false, temporary: true, sources: [source], names: ["Laptop"],
    } } : undefined,
  })
  assert.equal(await cli.run("computers", "enroll", "--name", "Build Mac", "--temporary", "--allow", "Laptop", "--allow", "Workstation"), 1)
  assert.equal(cli.calls.length, 1)
  const call = cli.calls[0]
  assert.ok(call)
  assert.equal(call.headers.has("x-api-key"), false)
  assert.equal(call.headers.has("x-openwork-activate"), false)
  const proof = call.headers.get("authorization")?.match(/^Enrollment ([0-9a-f]{64})$/)?.[1]
  assert.ok(proof)
  const output = cli.out.join("\n")
  assert.ok(!output.includes(proof) && !output.includes("unrelated"))
  const link = new URL(output.match(/https:\/\/[^\s]+/)?.[0] ?? "")
  assert.deepEqual(link.searchParams.getAll("allow"), ["Laptop", "Workstation"])
  assert.equal(link.searchParams.get("enroll"), createHash("sha256").update(proof).digest("hex"))
  assert.match(output, /owner@example.test/)
  assert.match(output, /native commands/)
})

test("ambiguous and conflicting access requests stop before activation", async () => {
  const cli = harness({ interactive: true })
  for (const extra of [["--allow", "all", "--allow", "Laptop"], ["--name", "A", "--name", "B"], ["--pairing-code", "--sandbox"]]) {
    assert.equal(await cli.run("computers", "enroll", ...extra), 1)
  }
  assert.equal(cli.calls.length, 0)
})

test("a signed-in owner can allow and revoke just one source and then unenroll remotely", async () => {
  const cli = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "session" }, routes: call => {
    if (call.path.endsWith("/registrations")) return { body: { devices: [{ id: source, label: "Laptop" }], computers: [{ id: target, label: "Studio" }] } }
    if (call.path.endsWith("/manage")) return { body: { ok: true } }
  } })
  for (const action of ["allow", "revoke"]) assert.equal(await cli.run("computers", action, "studio", "--from", "Laptop"), 0)
  assert.equal(await cli.run("computers", "unenroll", target), 0)
  assert.deepEqual(cli.sent("POST", "/v1/computer-terminals/manage").map(call => call.body), [
    { deviceId: target, action: "allow", source }, { deviceId: target, action: "revoke", source }, { deviceId: target, action: "unenroll" },
  ])
})

test("boot services run without a graphical session and never run commands as root", () => {
  const user = { uid: 501, username: "tester", homedir: "/Users/tester" }
  const command = ["/App & Tools/node", "/home/100%/$build/worker.ts"]
  const mac = bootService("darwin", user, command)
  assert.match(mac.file, /^\/Library\/LaunchDaemons\//)
  assert.match(mac.content, /<key>UserName<\/key><string>tester<\/string>/)
  assert.match(mac.content, /App &amp; Tools/)
  const linux = bootService("linux", user, command)
  assert.match(linux.content, /User=501\n/)
  assert.match(linux.content, /WantedBy=multi-user.target/)
  assert.ok(linux.content.includes("100%%/$$build"))
  assert.throws(() => bootService("linux", { ...user, uid: 0 }, command))
  assert.throws(() => bootService("linux", user, ["x\nUser=0"]))
})

test("a restarted worker reads the same private registration and a competing enrollment cannot replace it", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "enrolled-host-"))
  const proof = randomBytes(32).toString("hex")
  const baseUrl = "https://example.test"
  try {
    saveState(home, baseUrl, target, proof)
    assert.throws(() => saveState(home, baseUrl, source, "other"))
    assert.deepEqual(readState(home), { id: target, baseUrl, proof })
    chmodSync(join(stateDir(home), "host.json"), 0o644)
    assert.throws(() => readState(home))
    clearState(home)
    assert.throws(() => readState(home))
  } finally { rmSync(home, { force: true, recursive: true }) }
})
