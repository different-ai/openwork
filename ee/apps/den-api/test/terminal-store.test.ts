import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import Redis from "ioredis"
import { clientExchange, hostExchange, type ClientRequest, type HostRequest } from "../src/computers/terminal-relay.js"
import { createTerminalStore, type TerminalStore } from "../src/computers/terminal-store.js"

const code = "a".repeat(32)
const computerId = "computer"
const key = `org:member:${computerId}`

function host(store: TerminalStore, request: Partial<HostRequest> = {}) {
  return store.update(key, (state) => hostExchange(state, { code, ack: 0, ...request }, Date.now()))
}

function client(store: TerminalStore, request: Partial<ClientRequest>) {
  return store.update(key, (state) => clientExchange(state, { code, computerId, after: 0, ...request }, Date.now()))
}

test("memory leases expire 15 seconds after the last host exchange, regardless of client activity", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  const store = createTerminalStore()

  await host(store)
  t.mock.timers.tick(10_000)
  await host(store)
  t.mock.timers.tick(14_999)
  await client(store, { action: "open" })
  assert.ok(await store.read(key))
  t.mock.timers.tick(1)
  assert.equal(await store.read(key), null)
  await assert.rejects(client(store, {}), { status: 410 })

  await host(store)
  assert.ok(await store.read(key))
  await host(store, { stop: true })
  assert.equal(await store.read(key), null)
})

test("memory updates are atomic and failed transitions cannot mutate stored state", async () => {
  const store = createTerminalStore()
  await host(store)
  assert.equal(await store.read(`another-org:member:${computerId}`), null)

  const snapshot = await store.read(key)
  assert.ok(snapshot)
  snapshot.commands.push({ seq: 1, type: "close" })
  const refusal = new Error("transition refused")
  await assert.rejects(store.update(key, (state) => {
    assert.ok(state)
    state.commands.push({ seq: 1, type: "close" })
    throw refusal
  }), (error) => error === refusal)

  await Promise.all([
    client(store, { action: "open" }),
    client(store, { action: "input", data: "sample" }),
  ])
  const { commands } = await host(store)
  assert.deepEqual(commands, [{ seq: 1, type: "open" }, { seq: 2, type: "input", data: "sample" }])
})

test("Redis errors fail closed without retrying an ambiguous commit", async () => {
  let commits = 0
  const store = createTerminalStore({
    get: async () => null,
    eval: async () => {
      commits += 1
      throw new Error("sensitive Redis command details")
    },
  })
  await assert.rejects(store.update(key, () => ({ state: null, response: "uncommitted" })), {
    message: "terminal_store_unavailable",
  })
  assert.equal(commits, 1)
  assert.equal(await store.read(key), null)

  const unavailableStore = createTerminalStore({
    get: async () => { throw new Error("sensitive Redis connection details") },
    eval: async () => assert.fail("must not commit without a current revision"),
  })
  await assert.rejects(unavailableStore.read(key), { message: "terminal_store_unavailable" })
  await assert.rejects(unavailableStore.update(key, () => assert.fail("must not fall back to memory")), {
    message: "terminal_store_unavailable",
  })
})

const redisInstalled = spawnSync("redis-server", ["--version"]).status === 0
test("Redis serializes competing replicas and keeps only a private, expiring lease", {
  skip: !redisInstalled && "redis-server is not installed",
  timeout: 15_000,
}, async (t) => {
  process.env.DEN_DB_ENCRYPTION_KEY = "terminal-store-test-only-encryption-key"
  const directory = await mkdtemp(join(tmpdir(), "ow-terminal-"))
  const socket = join(directory, "redis.sock")
  const child = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--unixsocketperm", "700", "--save", "", "--appendonly", "no"], {
    cwd: directory,
    stdio: "ignore",
  })
  const closed = once(child, "close")
  const connections = [new Redis(socket, { commandTimeout: 3_000 }), new Redis(socket, { commandTimeout: 3_000 })]
  for (const redis of connections) redis.on("error", () => {})
  t.after(async () => {
    for (const redis of connections) redis.disconnect()
    child.kill("SIGTERM")
    await closed
    await rmdir(directory)
  })
  await Promise.all(connections.map((redis) => redis.ping()))
  const [inspector] = connections
  const hostStore = createTerminalStore(inspector)
  const output = "private sample output"
  await host(hostStore)
  await host(hostStore, { output: { seq: 1, data: output } })
  const [storedKey] = await inspector.keys("openwork:computer-terminals:*")
  assert.ok(storedKey)
  const deadline = await inspector.pexpiretime(storedKey)
  assert.ok(deadline > Date.now() && deadline <= Date.now() + 15_000)

  // Hold both replicas at their initial read so one must retry a rejected CAS.
  let releaseReads!: () => void
  const firstReads = new Promise<void>((resolve) => { releaseReads = resolve })
  let reads = 0
  const replicas = connections.map((redis) => createTerminalStore({
    async get(key) {
      const value = await redis.get(key)
      reads += 1
      if (reads === connections.length) releaseReads()
      await firstReads
      return value
    },
    eval: redis.eval.bind(redis),
  }))
  const inputs = ["private sample input one", "private sample input two"]
  const responses = await Promise.all(replicas.map((replica, i) => client(replica, { action: "input", data: inputs[i] })))
  assert.equal(reads, 3)
  assert.deepEqual(responses.map((response) => response.output), [[{ seq: 1, data: output }], [{ seq: 1, data: output }]])
  assert.equal(await inspector.pexpiretime(storedKey), deadline)
  const raw = await inspector.get(storedKey)
  assert.ok(raw && ![code, output, ...inputs].some((value) => raw.includes(value)))

  const { commands } = await host(hostStore)
  assert.deepEqual(commands.map(({ seq }) => seq), [1, 2])
  assert.deepEqual(commands.map(({ data }) => data).sort(), inputs)
  await host(hostStore, { stop: true })
  assert.equal(await replicas[1].read(key), null)
  assert.equal(await inspector.exists(storedKey), 0)
})
