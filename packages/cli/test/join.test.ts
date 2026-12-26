import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "../src/commands/join.ts"
import type { Context } from "../src/context.ts"
import { CliError } from "../src/io.ts"
import { BETA, harness } from "./harness.ts"

test("computers help lists the share and connect commands", async () => {
  const cli = harness()
  assert.equal(await cli.run("help", "computers"), 0)
  assert.match(cli.out[0] ?? "", /openwork computers join --name <label>/)
  assert.match(cli.out[0] ?? "", /openwork computers terminal <id>/)
})

test("join requires a terminal even with --force", async () => {
  for (const cli of [harness(), harness({ interactive: true })]) {
    cli.io.confirm = async () => assert.fail("must not prompt")
    const flags = cli.io.interactive ? ["--json"] : []
    assert.equal(await cli.run("computers", "join", "--name", "Workshop", "--force", ...flags), 1)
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
  assert.equal(await withKey.run("computers", "join", "--name", "Workshop", "--org", "beta"), 1)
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
    registerTerminalHost: async (io, session, label) => {
      steps.push("registered")
      assert.equal(io, cli.io)
      assert.equal(session.orgId, BETA.id)
      assert.deepEqual(session.auth, { kind: "token", value: "session-1" })
      assert.equal(label, "Workshop")
      return { request }
    },
    runTerminalHost: async (host) => {
      assert.equal(host.request, request)
      assert.equal(host.spawn, spawn)
      assert.equal(host.cwd, process.cwd())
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
