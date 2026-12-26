import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { clientExchange, hostExchange, isLive, RelayError } from "../src/computers/terminal-relay.js"
import { terminalClientSchema, terminalHostSchema } from "../src/computers/terminal-schema.js"
import { createTerminalStore } from "../src/computers/terminal-store.js"

const { createPtyHost } = await import("../../../../packages/cli/src/terminal/pty.mjs")
const { runTerminalHost } = await import("../../../../packages/cli/src/terminal/host.mjs")

type HostOptions = Parameters<typeof runTerminalHost>[0]
type Pty = ReturnType<HostOptions["spawn"]>
type ViewRequest = Omit<Parameters<typeof clientExchange>[1], "code" | "computerId">
type ViewResponse = ReturnType<typeof clientExchange>["response"]

const fixtureCode = "1".repeat(32)

function createRelay() {
  const computerId = createDenTypeId("remoteDevice")
  const key = `test-org:test-member:${computerId}`
  const store = createTerminalStore()
  return {
    computerId,
    read: () => store.read(key),
    async host(body: unknown) {
      const request = terminalHostSchema.parse(body)
      const response = await store.update(key, (state) => hostExchange(state, request, Date.now()))
      return { computerId, ...response }
    },
    client(code: string, body: ViewRequest) {
      const request = terminalClientSchema.parse({ ...body, computerId, code })
      return store.update(key, (state) => clientExchange(state, request, Date.now()))
    },
  }
}

function refused(error: unknown) {
  return error instanceof RelayError && (error.status === 403 || error.status === 410)
}

test("replayed relay commands and output are applied only once", async (t) => {
  const relay = createRelay()
  const writes: string[] = []
  let spawns = 0
  let emit: (data: string) => void = () => {}
  const subscription = { dispose() {} }
  const pty = createPtyHost({
    cwd: tmpdir(),
    shell: process.execPath,
    env: {},
    spawn: () => {
      spawns += 1
      return {
        write(data: string) {
          writes.push(data)
          emit("fixture output")
        },
        onData(listener: (data: string) => void) {
          emit = listener
          return subscription
        },
        onExit: () => subscription,
        resize() {},
        kill() {},
      }
    },
  })
  t.after(() => pty.dispose())

  await relay.host({ code: fixtureCode, ack: 0 })
  await relay.client(fixtureCode, { action: "open", after: 0 })
  await relay.client(fixtureCode, { action: "input", data: "tick\r", after: 0 })

  const pending = await relay.host({ code: fixtureCode, ack: 0 })
  const replay = await relay.host({ code: fixtureCode, ack: 0 })
  assert.deepEqual(pending.commands.map(({ seq, type }) => [seq, type]), [[1, "open"], [2, "input"]])
  assert.deepEqual(replay.commands, pending.commands)
  for (const command of [...pending.commands, ...replay.commands]) {
    pty.apply(command)
  }
  assert.equal(spawns, 1)
  assert.deepEqual(writes, ["tick\r"])

  const output = pty.peek()
  assert.ok(output)
  assert.deepEqual(output, { seq: 1, data: "fixture output" })
  // The relay committed the first exchange, but the host did not see its reply.
  const exchange = { code: fixtureCode, ack: 2, output }
  await relay.host(exchange)
  const pendingOutput = pty.peek()
  assert.deepEqual(pendingOutput, output)
  const retry = await relay.host({ ...exchange, output: pendingOutput })
  assert.deepEqual(retry.commands, [])
  pty.ack(output.seq)
  assert.equal(pty.peek(), undefined)
  assert.deepEqual((await relay.client(fixtureCode, { after: 0 })).output, [output])
  assert.deepEqual((await relay.client(fixtureCode, { after: 1 })).output, [])

  await relay.host({ code: fixtureCode, ack: 2, stop: true })
  assert.equal(await relay.read(), null)
  await assert.rejects(() => relay.client(fixtureCode, { after: 0 }), refused)
})

test("only a successful host exchange renews the share lease", async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ["Date"], now })
  const relay = createRelay()
  await relay.host({ code: fixtureCode, ack: 0 })
  await relay.client(fixtureCode, { action: "open", after: 0 })

  t.mock.timers.setTime(now + 10_000)
  const host = await relay.host({ code: fixtureCode, ack: 0 })
  const ack = host.commands.at(-1)?.seq ?? 0

  t.mock.timers.setTime(now + 24_999)
  await assert.rejects(() => relay.host({ code: "2".repeat(32), ack }), refused)
  assert.equal(isLive(await relay.read(), Date.now()), true)
  assert.equal((await relay.client(fixtureCode, { after: 0 })).attached, true)

  t.mock.timers.setTime(now + 25_000)
  assert.equal(isLive(await relay.read(), Date.now()), false)
  await assert.rejects(() => relay.client(fixtureCode, { after: 0 }), refused)
  await assert.rejects(() => relay.host({ code: fixtureCode, ack }), refused)
})

async function readUntil(
  client: (body: ViewRequest) => Promise<ViewResponse>,
  after: number,
  pattern: RegExp,
  signal: AbortSignal,
) {
  const deadline = Date.now() + 6_000
  let transcript = ""
  while (Date.now() < deadline) {
    const { output } = await client({ after })
    for (const chunk of output) {
      assert.ok(chunk.seq > after)
      after = chunk.seq
      transcript += chunk.data
    }
    const match = pattern.exec(transcript)
    if (match) return { after, match }
    await sleep(25, undefined, { signal })
  }
  assert.fail(`Timed out waiting for PTY fixture output matching ${pattern}`)
}

const counterChild = `
  const readline = require("node:readline")
  const lines = readline.createInterface({ input: process.stdin })
  let count = 0
  lines.on("line", () => process.stdout.write("COUNT:" + process.pid + ":" + ++count + ";\\n"))
  process.stdout.write("READY;\\n")
`

test("reattaching preserves the native PTY child and scrollback until the host stops", { timeout: 20_000 }, async (t) => {
  const desktopRequire = createRequire(new URL("../../../../apps/desktop/package.json", import.meta.url))
  let spawn: HostOptions["spawn"]
  try {
    ({ spawn } = desktopRequire("node-pty"))
  } catch (error) {
    if (["MODULE_NOT_FOUND", "ERR_DLOPEN_FAILED"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      t.skip("Desktop node-pty is not installed for this runtime")
      return
    }
    throw error
  }
  const relay = createRelay()
  const stop = new AbortController()
  const ready = Promise.withResolvers<{ code: string; computerId: string }>()
  const detached = Promise.withResolvers<void>()
  const exited = Promise.withResolvers<void>()
  const children = new Set<Pty>()
  let attached = false
  const host = runTerminalHost({
    cwd: tmpdir(),
    signal: AbortSignal.any([stop.signal, t.signal]),
    onReady: ready.resolve,
    async request(body, signal) {
      signal.throwIfAborted()
      const response = await relay.host(body)
      if (attached && !response.attached) detached.resolve()
      attached = response.attached
      return response
    },
    spawn(_shell, _args, options) {
      // Launch only a local counter, without a profile or inherited credentials.
      const env: Record<string, string> = { TERM: "xterm" }
      if (process.platform === "win32" && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
      const child = spawn(process.execPath, ["-e", counterChild], { ...options, env })
      children.add(child)
      child.onExit(() => {
        children.delete(child)
        exited.resolve()
      })
      return child
    },
  })
  t.after(async () => {
    stop.abort()
    try {
      await host
    } finally {
      for (const child of children) child.kill()
    }
  })
  const { code, computerId } = await Promise.race([
    ready.promise,
    host.then(() => assert.fail("Host stopped before reporting readiness")),
  ])
  assert.equal(computerId, relay.computerId)
  const client = (body: ViewRequest) => relay.client(code, body)

  assert.equal((await client({ action: "open", after: 0 })).attached, true)
  const started = await readUntil(client, 0, /READY;/, t.signal)
  await client({ action: "input", data: "tick\r", after: started.after })
  const first = await readUntil(client, started.after, /COUNT:(\d+):1;/, t.signal)

  assert.equal((await client({ action: "detach", after: first.after })).attached, false)
  await detached.promise
  const reopened = await client({ action: "open", after: 0 })
  assert.equal(reopened.attached, true)
  assert.ok(reopened.output.map(({ data }) => data).join("").includes(first.match[0]))
  await client({ action: "input", data: "tick\r", after: first.after })
  const second = await readUntil(client, first.after, /COUNT:(\d+):2;/, t.signal)
  assert.equal(second.match[1], first.match[1])
  assert.equal(children.size, 1)

  stop.abort()
  await host
  await exited.promise
  assert.equal(children.size, 0)
  assert.equal(await relay.read(), null)
  await assert.rejects(() => client({ action: "open", after: 0 }), refused)
})
