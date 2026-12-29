import assert from "node:assert/strict"
import { PassThrough, Writable } from "node:stream"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { terminal } from "../src/commands/terminal.ts"
import type { Context } from "../src/context.ts"

const CODE = "00112233445566778899aabbccddeeff"
const COMPUTER = "sharing-computer"
const CLIENT_PATH = "/v1/computer-terminals/client"

type Exchange = {
  computerId: string
  code: string
  action?: "open" | "resize" | "input" | "detach"
  after: number
  data?: string
  cols?: number
  rows?: number
}

function reply(output: { seq: number; data: string }[] = [], attached = true): Response {
  return Response.json({ output, attached })
}

function viewer() {
  const requests: Array<{ url: URL; init?: RequestInit; exchange?: Exchange }> = []
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) { this.isRaw = mode; rawModes.push(mode) },
  })
  const rawModes: boolean[] = []
  const shown: string[] = []
  const prompts: string[] = []
  const delays: number[] = []
  const output = Object.assign(new Writable({
    write(chunk, _encoding, done) {
      shown.push(String(chunk))
      done()
    },
  }), { isTTY: true, columns: 91, rows: 27 })
  const context: Context = {
    args: [COMPUTER],
    json: false,
    flags: { json: false, force: false, dryRun: false, everyone: false, all: false, reset: false, lock: false, unlock: false, pending: false, mine: false, start: false, createTeam: false, clear: false },
    io: {
      interactive: true,
      env: { OPENWORK_API_URL: "https://den.test", OPENWORK_API_TOKEN: "member-token" },
      homeDir: "/nonexistent",
      out: (text) => shown.push(text),
      err: (text) => prompts.push(text),
      hidden: async (prompt) => {
        prompts.push(prompt)
        return ` ${CODE} `
      },
      piped: async () => assert.fail("terminal code must not come from a pipe"),
      confirm: async () => assert.fail("terminal viewer only prompts for the code"),
      exec: async () => assert.fail("terminal viewer must not start local programs"),
      fetch: async () => assert.fail("unexpected request"),
      sleep: async (ms) => { delays.push(ms); await setImmediate() },
    },
  }
  function routes(handle: (request: typeof requests[number]) => Response | Promise<Response>) {
    context.io.fetch = async (url, init) => {
      const exchange = init?.body ? JSON.parse(String(init.body)) as Exchange : undefined
      const request = { url: new URL(String(url)), init, exchange }
      requests.push(request)
      return handle(request)
    }
  }
  return {
    context, input, output, requests, routes, rawModes, shown, prompts, delays,
    run: () => terminal(context, { input, output }),
  }
}

test("the viewer serializes open, output, resize, input and Ctrl+] detach", { timeout: 5_000 }, async () => {
  const cli = viewer()
  const paste = `${"a".repeat(4_095)}🙂\r\x03`
  let polling = 0
  let duringExchange = 0
  let overlapping = false
  cli.context.flags.org = "team"
  cli.routes(async ({ url, exchange }) => {
    if (url.pathname === "/v1/me/orgs") return Response.json({ orgs: [{ id: "org_test", slug: "team" }] })
    duringExchange++
    if (duringExchange > 1) overlapping = true
    try {
      switch (exchange?.action) {
        case "open":
          cli.input.write("ignored until open succeeds")
          await setImmediate()
          return reply([{ seq: 7, data: "\x1b[32mready\x1b[0m" }])
        case "resize":
          return reply()
        case "input":
          await setImmediate()
          return reply()
        case "detach":
          return reply([], false)
        default:
          if (++polling === 1) {
            cli.output.columns = 18
            cli.output.rows = 210
            return reply([{ seq: 7, data: "duplicate" }, { seq: 9, data: "\r\noutput" }])
          }
          cli.input.write(`${paste}\x1dnot sent`)
          await setImmediate()
          return reply()
      }
    } finally {
      duringExchange--
    }
  })

  await cli.run()
  const [organizationLookup, ...exchanges] = cli.requests
  assert.equal(organizationLookup?.url.pathname, "/v1/me/orgs")
  assert.equal(new Headers(organizationLookup?.init?.headers).get("x-openwork-org-id"), null)
  assert.deepEqual(exchanges.map(({ exchange }) => exchange), [
    { computerId: COMPUTER, code: CODE, after: 0, action: "open", cols: 91, rows: 27 },
    { computerId: COMPUTER, code: CODE, after: 7, action: "resize", cols: 91, rows: 27 },
    { computerId: COMPUTER, code: CODE, after: 7 },
    { computerId: COMPUTER, code: CODE, after: 9, action: "resize", cols: 20, rows: 200 },
    { computerId: COMPUTER, code: CODE, after: 9 },
    { computerId: COMPUTER, code: CODE, after: 9, action: "input", data: "a".repeat(4_095) },
    { computerId: COMPUTER, code: CODE, after: 9, action: "input", data: "🙂\r\x03" },
    { computerId: COMPUTER, code: CODE, after: 9, action: "detach" },
  ])
  for (const { url, init } of exchanges) {
    assert.equal(url.href, `https://den.test${CLIENT_PATH}`)
    assert.equal(init?.method, "POST")
    assert.equal(init?.redirect, "manual")
    const headers = new Headers(init?.headers)
    assert.equal(headers.get("authorization"), "Bearer member-token")
    assert.equal(headers.get("x-openwork-org-id"), "org_test")
  }
  assert.equal(overlapping, false)
  assert.deepEqual(cli.delays, [100, 100])
  assert.deepEqual(cli.prompts, ["Terminal access code (hidden): ", "Press Ctrl+] to detach."])
  assert.deepEqual(cli.shown.slice(0, 2), ["\x1b[32mready\x1b[0m", "\r\noutput"])
  assert.match(cli.shown[2] ?? "", /\x1b\[\?25h/)
  assert.equal(cli.shown.length, 3)
  assert.deepEqual(cli.rawModes, [true, false])
  assert.equal(cli.input.listenerCount("data"), 0)
  assert.equal(cli.output.listenerCount("error"), 0)
})

test("an ambiguous input failure restores the TTY without retrying or logging data", async () => {
  const cli = viewer()
  const typed = "private terminal input"
  cli.routes(async ({ exchange }) => {
    if (!exchange?.action) {
      cli.input.write(typed)
      await setImmediate()
    }
    if (exchange?.action === "input") throw new Error(`transport failed: ${CODE} ${typed}`)
    return reply()
  })
  await assert.rejects(cli.run(), (error: Error) =>
    /Could not reach/.test(error.message) && !error.message.includes(CODE) && !error.message.includes(typed))
  assert.deepEqual(cli.requests.map(({ exchange }) => exchange?.action), ["open", "resize", undefined, "input"])
  assert.deepEqual(cli.rawModes, [true, false])
})

test("the viewer rejects an oversized response without displaying it", async () => {
  const cli = viewer()
  cli.routes(() => reply(Array.from({ length: 22 }, (_, index) => ({ seq: index + 1, data: "\x00".repeat(16_384) }))))
  await assert.rejects(cli.run(), /invalid computer terminal response/)
  assert.deepEqual(cli.shown, [])
  assert.deepEqual(cli.rawModes, [true, false])
})

test("refusals and redirects stop the viewer without displaying the response body", async () => {
  for (const status of [307, 403, 404, 410]) {
    const cli = viewer()
    cli.routes(() => Response.json({ message: CODE }, { status, headers: { location: "https://other.test" } }))
    await assert.rejects(cli.run(), (error: Error) => !error.message.includes(CODE))
    assert.equal(cli.requests.length, 1)
    assert.equal(cli.requests[0]?.init?.redirect, "manual")
    assert.deepEqual(cli.rawModes, [true, false])
  }
})

test("the viewer needs a TTY, a member session, a secure relay, and a valid private code", async () => {
  const piped = viewer()
  piped.context.io.interactive = false
  await assert.rejects(piped.run(), /interactive terminal/)
  assert.deepEqual(piped.prompts, [])

  const withJson = viewer()
  withJson.context.json = true
  await assert.rejects(withJson.run(), /interactive terminal/)
  assert.deepEqual(withJson.prompts, [])

  const key = viewer()
  key.context.io.env.OPENWORK_API_KEY = "test-key"
  key.context.flags.org = "team"
  await assert.rejects(key.run(), /Unset OPENWORK_API_KEY/)
  assert.deepEqual(key.prompts, [])

  const insecure = viewer()
  insecure.context.io.env.OPENWORK_API_URL = "http://127.not-loopback.test"
  await assert.rejects(insecure.run(), /need HTTPS or a loopback/)
  assert.deepEqual(insecure.prompts, [])

  const invalid = viewer()
  invalid.context.io.hidden = async () => "invalid"
  await assert.rejects(invalid.run(), /32-character access code/)
  assert.deepEqual(invalid.rawModes, [])
})
