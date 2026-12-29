import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "../src/commands/join.ts"
import { enroll } from "../src/commands/enroll.ts"
import { readdirSync } from "node:fs"
import type { Context } from "../src/context.ts"
import { CliError } from "../src/io.ts"
import { field } from "../src/json.ts"
import { runTerminalHost } from "../src/terminal/host.mjs"
import { registerTerminalHost } from "../src/terminal/register.ts"
import { BETA, harness } from "./harness.ts"

test("computers help lists the share and connect commands", async () => {
  const cli = harness()
  assert.equal(await cli.run("help", "computers"), 0)
  assert.match(cli.out[0] ?? "", /openwork computers join --name <label> \[--from <computer-name-or-id>\]/)
  assert.match(cli.out[0] ?? "", /openwork computers terminal <id>/)
})

test("join requires a terminal even with --force", async () => {
  for (const cli of [harness(), harness({ interactive: true })]) {
    cli.io.confirm = async () => assert.fail("must not prompt")
    const flags = cli.io.interactive ? ["--json"] : []
    assert.equal(await cli.run("computers", "join", "--name", "Workshop", "--from", "Laptop", "--force", ...flags), 1)
    assert.equal(JSON.parse(cli.err[0] ?? "{}").error, "interactive_required")
    assert.deepEqual(cli.out, [])
    assert.deepEqual(cli.calls, [])
  }
})

test("join rejects a missing label and never starts sharing on --dry-run", async () => {
  const cli = harness({ interactive: true })
  cli.io.confirm = async () => assert.fail("must not prompt")
  assert.equal(await cli.run("computers", "join"), 1)
  assert.match(cli.err.at(-1) ?? "", /--name <label>/)
  assert.equal(await cli.run("computers", "join", "--name", "Workshop", "--dry-run"), 1)
  assert.match(cli.err.at(-1) ?? "", /Leave out --dry-run/)
  assert.deepEqual(cli.calls, [])
})

test("join refuses malformed and repeated options before sign-in or consent", async () => {
  const cli = harness({ interactive: true, env: { OPENWORK_API_TOKEN: "test-session" } })
  cli.io.confirm = async () => assert.fail("must not prompt")
  for (const args of [
    ["--from"],
    ["--from", "--org", "beta"],
    ["--from="],
    ["--from", "   "],
    ["--from", "Laptop\n"],
    ["--from", "x".repeat(81)],
    ["--from=Laptop", "--from", "Other Laptop"],
    ["--name=Second"],
    ["--from=Laptop", "--org="],
    ["--from=Laptop", "--profile="],
    ["--", "--from", "Laptop"],
    ["--write"],
  ]) {
    assert.equal(await cli.run("computers", "join", "--name", "Workshop", ...args), 1)
    assert.match(cli.err.at(-1) ?? "", /openwork --help/)
  }
  assert.deepEqual(cli.calls, [])
  assert.deepEqual(cli.out, [])
})

test("join cannot bypass the local user's confirmation with --force", async () => {
  const cli = harness({ interactive: true })
  assert.equal(await cli.run("auth", "login"), 0)
  cli.io.confirm = async (question) => {
    assert.match(question, /Share this computer's terminal/)
    assert.match(cli.out.at(-1) ?? "", /outside the sandbox.*local account's permissions/)
    return false
  }
  cli.calls.length = 0
  cli.out.length = 0

  assert.equal(await cli.run("computers", "join", "--name", "Workshop", "--force"), 1)
  assert.match(cli.err.at(-1) ?? "", /Terminal sharing was not started/)
  assert.deepEqual(cli.calls, [])
  assert.doesNotMatch(cli.out.join("\n"), /Access code:/)
})

test("join does not send credentials for an API key or a plaintext remote API address", async () => {
  const withKey = harness({ interactive: true, env: { OPENWORK_API_KEY: "test-key" } })
  assert.equal(await withKey.run("computers", "join", "--name", "Workshop", "--from", "Laptop", "--org", "beta"), 1)
  assert.match(withKey.err.at(-1) ?? "", /Unset OPENWORK_API_KEY/)
  assert.deepEqual(withKey.calls, [])

  const insecure = harness({ interactive: true, env: { OPENWORK_API_TOKEN: "test-session", OPENWORK_API_URL: "http://den.test" } })
  assert.equal(await insecure.run("computers", "join", "--name", "Workshop", "--org", "beta"), 1)
  assert.match(insecure.err.at(-1) ?? "", /Use an HTTPS API address/)
  assert.deepEqual(insecure.calls, [])
})

test("join does not follow a redirect while resolving --org", async () => {
  const cli = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "test-session" } })
  const requested: string[] = []
  cli.io.fetch = async (input, options) => {
    requested.push(String(input))
    if (options?.redirect === "error") throw new TypeError("Unexpected redirect")
    return new Response(null, { status: 307, headers: { location: "https://other.test" } })
  }
  cli.io.confirm = async () => assert.fail("must not prompt after a refused redirect")
  assert.equal(await cli.run("computers", "join", "--name", "Workshop", "--org", "beta"), 1)
  assert.deepEqual(requested, ["https://den.test/v1/me/orgs"])
  assert.match(cli.err.at(-1) ?? "", /without redirects/)
})

type Dependencies = NonNullable<Parameters<typeof join>[1]>

function joinContext(cli: ReturnType<typeof harness>): Context {
  return {
    io: cli.io,
    args: [],
    json: false,
    flags: {
      name: "  Workshop  ",
      org: "beta",
      json: false,
      force: false,
      dryRun: false,
      everyone: false,
      all: false,
      reset: false,
      lock: false,
      unlock: false,
      pending: false,
      mine: false,
      start: false,
      createTeam: false,
      clear: false,
    },
  }
}

test("pair resolves a desktop name, confirms the online source and keeps ambiguous grants closed", async () => {
  const device = { label: "Laptop", provider: "openwork_desktop", access: "mine", kind: "desktop", disconnectedAt: null, availability: "online", id: `rdv_${"1".repeat(26)}` }
  const peer = { ...device, id: `rdv_${"2".repeat(26)}`, availability: "offline" }
  const owner = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "member" },
    routes: ({ path }) => path.endsWith("remote-devices") ? { body: { devices: [peer, device] } } : { body: { code: "b".repeat(32) } } })
  const run = () => owner.run("computers", "pair", "--name", "Workshop", "--from", "Laptop")
  assert.equal(await run(), 0)
  assert.deepEqual(owner.calls[1]?.body, { label: "Workshop", sourceId: device.id })
  peer.availability = "online"
  assert.notEqual(await run(), 0)
  assert.equal(owner.calls.filter(c => c.path.endsWith("/pair")).length, 1)
})

test("guided pairing and a rename use the chosen owned desktop, not its OS name", async () => {
  const computerId = `rdv_${"2".repeat(26)}`
  const desktop = { label: "Desk", id: `rdv_${"3".repeat(26)}`, kind: "desktop", access: "mine", canRename: true,
    disconnectedAt: null, availability: "online", provider: "openwork_desktop" }
  const owner = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "member" },
    routes: ({ path, method }) => {
      if (path.endsWith("remote-devices")) return { body: { devices: [desktop] } }
      if (method === "PATCH") return { body: { device: { ...desktop, label: "Studio" } } }
      if (method === "GET") return { body: { connected: true, computerId, sourceId: desktop.id } }
      return { body: { code: "a".repeat(32), computerId } }
    } })
  const answers = ["Workshop", "1"]
  owner.io.prompt = async () => answers.shift()!
  assert.equal(await owner.run("computers", "pair"), 0)
  assert.deepEqual(owner.calls[1]?.body, { label: "Workshop", sourceId: desktop.id })
  assert.match(owner.out.at(-1) ?? "", /Workshop connected. Native shell is available from "Desk"/)
  assert.equal(owner.calls[2]?.headers.get("X-OpenWork-Pairing-Device"), computerId)
  assert.equal(await owner.run("computers", "rename", "Desk", "--name", "Studio"), 0)
  const patch = owner.calls.at(-1)
  assert.equal(patch?.method, "PATCH")
  assert.equal(patch?.path, `/v1/remote-devices/${desktop.id}`)
  assert.deepEqual(patch?.body, { label: "Studio" })
  desktop.canRename = false
  assert.notEqual(await owner.run("computers", "rename", "Desk", "--name", "Other"), 0)
  assert.equal(owner.calls.filter(call => call.method === "PATCH").length, 1)
})

test("pair needs a member; enroll never uses or saves account credentials", async () => {
  const code = "a".repeat(32)
  const token = "b".repeat(64)
  const computerId = `rdv_${"0".repeat(26)}`
  const owner = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "member" },
    routes: () => ({ body: { code } }) })
  assert.equal(await owner.run("computers", "pair", "--name", "Workshop"), 0)
  assert.equal(owner.calls[0]?.headers.get("authorization"), "Bearer member")
  assert.deepEqual(owner.calls[0]?.body, { label: "Workshop" })
  const cli = harness({ interactive: true, hidden: code, confirm: true,
    env: { OPENWORK_API_TOKEN: "never-send", OPENWORK_API_KEY: "never-send" },
    routes: ({ path }) => path.endsWith("/enroll")
      ? { body: { label: "Workshop", token, computerId, memberId: "mem_1", organizationId: "org_1", renewWhileRunning: true } }
      : { body: { computerId } } })
  cli.io.confirm = async prompt => {
    assert.match(prompt, /while this command runs/)
    return true
  }
  await enroll(joinContext(cli), {
    loadSpawn: async () => () => assert.fail("no PTY requested"),
    runTerminalHost: async ({ request, signal }) => { await request({ ack: 0, code: "c".repeat(32) }, signal) },
  })
  assert.equal(cli.calls[0]?.headers.get("X-OpenWork-Terminal-Lifetime"), "while-running")
  assert.deepEqual(cli.calls.map(c => [c.path, c.headers.get("authorization"), c.headers.has("x-api-key")]), [
    ["/v1/computer-terminals/enroll", `Pair ${code}`, false],
    ["/v1/computer-terminals/machine", `Machine ${token}`, false],
  ])
  assert.deepEqual(readdirSync(cli.configDir), [])
  for (const secret of [code, token, "never-send"]) assert.ok(![...cli.err, ...cli.out].join("").includes(secret))
  assert.equal(await cli.run("computers", "enroll", "--base-url", "http://unsafe.test"), 1)
  assert.equal(cli.calls.length, 2)
})

test("join uses the chosen sign-in, prints the code after readiness, and stops on Ctrl+C", async () => {
  const cli = harness({ interactive: true })
  assert.equal(await cli.run("auth", "login"), 0)
  cli.out.length = 0
  cli.err.length = 0
  const fetch = cli.io.fetch
  cli.io.fetch = (input, init) => {
    assert.equal(init?.redirect, "error")
    return fetch(input, init)
  }

  const steps: string[] = []
  cli.io.confirm = async () => {
    steps.push("confirmed")
    return true
  }
  const spawn = () => assert.fail("join does not start a PTY itself")
  const request = async () => ({ computerId: "device_1", commands: [], attached: false })
  const code = "0123456789abcdef0123456789abcdef"
  const previousListeners = process.listeners("SIGINT")
  const dependencies: Dependencies = {
    loadSpawn: async () => {
      steps.push("native terminal")
      return spawn
    },
    registerTerminalHost: async (io, session, label, consent) => {
      steps.push("registered")
      assert.equal(io, cli.io)
      assert.equal(session.orgId, BETA.id)
      assert.deepEqual(session.auth, { kind: "token", value: "session-1" })
      assert.equal(label, "Workshop")
      assert.equal(consent, undefined)
      return { request }
    },
    runTerminalHost: async (host) => {
      assert.equal(host.request, request)
      assert.equal(host.spawn, spawn)
      assert.equal(host.cwd, process.cwd())
      assert.ok(!Object.hasOwn(host, "chatSourceId"))
      assert.doesNotMatch(cli.out.join("\n"), /Access code:/)
      host.onReady({ code, computerId: "device_1" })
      assert.match(cli.out.at(-1) ?? "", /openwork computers terminal device_1/)
      assert.match(cli.out.at(-1) ?? "", new RegExp(`Access code: ${code}`))
      assert.equal(host.signal.aborted, false)
      const stop = process.listeners("SIGINT").at(-1)
      assert.ok(stop && !previousListeners.includes(stop))
      stop("SIGINT")
      assert.equal(host.signal.aborted, true)
      steps.push("stopped")
    },
  }
  await join(joinContext(cli), dependencies)
  assert.deepEqual(steps, ["confirmed", "native terminal", "registered", "stopped"])
  assert.deepEqual(process.listeners("SIGINT"), previousListeners)
  assert.equal(cli.out.at(-1), "Terminal sharing stopped.")
  assert.deepEqual(cli.err, [])
})

test("join asks separately for the resolved source before starting the native chat grant", async () => {
  const sourceId = `rdv_${"1".repeat(26)}`
  const computerId = `rdv_${"2".repeat(26)}`
  const cli = harness({
    interactive: true,
    env: { OPENWORK_API_TOKEN: "test-session" },
    routes(call) {
      if (call.path === "/v1/org") return { body: { organization: BETA, features: { computers: true, computerTerminals: true } } }
      if (call.path === "/v1/remote-devices") {
        assert.equal(call.headers.get("x-openwork-org-id"), BETA.id)
        assert.equal(call.headers.get("authorization"), "Bearer test-session")
        return { body: { devices: [{
          id: sourceId, label: "Laptop", kind: "desktop", provider: "openwork_desktop", access: "mine", disconnectedAt: null,
        }] } }
      }
      if (call.path === "/v1/session-runners/token") return { body: { token: "runner", expiresAt: Date.now() + 60_000 } }
      if (call.path === "/v1/remote-devices/this-computer") return { body: { device: { id: computerId }, reportAfterSeconds: 300 } }
      if (call.path === "/v1/computer-terminals/host") return { body: { computerId, commands: [], attached: false, chatJob: null } }
    },
  })
  const context = joinContext(cli)
  context.flags.from = "  Laptop  "
  context.flags.force = true
  const previousListeners = process.listeners("SIGINT")
  const deps = {
    loadSpawn: async () => () => assert.fail("an interactive shell was not requested"),
    registerTerminalHost,
    runTerminalHost: async host => {
      assert.equal(host.chatSourceId, sourceId)
      await runTerminalHost({ ...host, onReady(info) {
        host.onReady(info)
        const stop = process.listeners("SIGINT").at(-1)
        assert.ok(stop && !previousListeners.includes(stop))
        stop("SIGINT")
      } })
    },
  } satisfies Dependencies

  let approve = false
  let nativePrompts = 0
  cli.io.confirm = async question => {
    if (question === "Share this computer's terminal?") return true
    nativePrompts++
    assert.match(question, /"Laptop".*native shell commands/)
    assert.match(cli.out.at(-1) ?? "", new RegExp(`"Laptop" \\(${sourceId}\\).*"Workshop".*outside the sandbox.*local account's permissions`))
    assert.ok(cli.calls.every(call => call.method === "GET"), "approval comes before registration")
    return approve
  }

  await assert.rejects(join(context, deps), { code: "aborted" })
  assert.equal(nativePrompts, 1)
  assert.ok(cli.calls.every(call => call.method === "GET"))
  assert.doesNotMatch(cli.out.join("\n"), /Access code:/)

  approve = true
  await join(context, deps)
  assert.equal(nativePrompts, 2)
  const [ready, stop] = cli.sent("POST", "/v1/computer-terminals/host")
  assert.equal(ready?.headers.get("authorization"), "Bearer runner")
  assert.equal(field(field(ready?.body, "chat"), "sourceId"), sourceId)
  assert.equal(field(stop?.body, "stop"), true)
  assert.match(cli.out.join("\n"), /check this computer’s OS.*Native shell in the computer menu/)
  assert.equal(cli.out.at(-1), "Terminal sharing stopped.")
  assert.deepEqual(process.listeners("SIGINT"), previousListeners)
})

test("join does not relay error bodies or leave signal handlers after a refusal", async () => {
  const cli = harness({ interactive: true, confirm: true, env: { OPENWORK_API_TOKEN: "test-session" } })
  const previousListeners = process.listeners("SIGINT")
  const refused = Object.assign(new Error("sensitive response content"), { status: 403 })
  await assert.rejects(join(joinContext(cli), {
    loadSpawn: async () => () => assert.fail("must not spawn a PTY"),
    registerTerminalHost: async () => ({ request: async () => { throw refused } }),
    runTerminalHost: async ({ request, signal }) => { await request({ code: "0".repeat(32), ack: 0 }, signal) },
  }), (error: unknown) => error instanceof CliError && error.message === "OpenWork stopped terminal sharing (HTTP 403).")
  assert.doesNotMatch(cli.out.join("\n"), /Access code:/)
  assert.deepEqual(cli.err, [])
  assert.deepEqual(process.listeners("SIGINT"), previousListeners)
})
