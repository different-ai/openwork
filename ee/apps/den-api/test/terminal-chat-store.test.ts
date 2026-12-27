import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import Redis from "ioredis"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { chatExchange, hostExchange } from "../src/computers/terminal-relay.js"
import { createTerminalStore } from "../src/computers/terminal-store.js"

const redisInstalled = spawnSync("redis-server", ["--version"]).status === 0

test("encrypted Redis leases preserve named chat grants across replicas and expire with the host lease", {
  skip: !redisInstalled && "redis-server is not installed",
  timeout: 15_000,
}, async (t) => {
  process.env.DEN_DB_ENCRYPTION_KEY = "terminal-chat-store-test-only-encryption-key"
  const directory = await mkdtemp(join(tmpdir(), "ow-chat-"))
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

  const [inspector, peer] = connections
  const writer = createTerminalStore(inspector)
  const reader = createTerminalStore(peer)
  const computerId = createDenTypeId("remoteDevice")
  const key = `org:member:${computerId}`
  const host = { code: "a".repeat(32), ack: 0 }
  const legacyLease = hostExchange(null, host, Date.now()).state
  assert.ok(legacyLease)
  await writer.update(key, () => ({ state: legacyLease, response: undefined }))
  assert.deepEqual(await reader.read(key), legacyLease)

  const grant = { sourceId: createDenTypeId("remoteDevice"), grantId: randomUUID() }
  const sharing = { ...host, chat: grant }
  await writer.update(key, (state) => hostExchange(state, sharing, Date.now()))
  const job = {
    computerId,
    grantId: grant.grantId,
    id: randomUUID(),
    command: "printf fixture-command",
    workdir: "fixture-directory",
    timeoutMs: 5_000,
  }
  const run = { ...job, action: "run" } as const
  const cancel = { computerId, grantId: grant.grantId, id: job.id, action: "cancel" } as const

  // Let dispatch read first, then make cancellation win the compare-and-swap.
  const beforeCommit = Promise.withResolvers<void>()
  const releaseCommit = Promise.withResolvers<void>()
  let commits = 0
  const delayed = createTerminalStore({
    get: inspector.get.bind(inspector),
    async eval(...args) {
      if (++commits === 1) {
        beforeCommit.resolve()
        await releaseCommit.promise
      }
      return inspector.eval(...args)
    },
  })
  const dispatch = delayed.update(key, (state) => chatExchange(state, grant.sourceId, run, Date.now()))
  await beforeCommit.promise
  try {
    assert.deepEqual(await reader.update(key, (state) => chatExchange(state, grant.sourceId, cancel, Date.now())), { state: "cancelled" })
  } finally {
    releaseCommit.resolve()
  }
  assert.deepEqual(await dispatch, { state: "cancelled" })
  assert.equal(commits, 2)
  assert.equal((await writer.update(key, (state) => hostExchange(state, sharing, Date.now()))).chatJob, null)

  const [storedKey] = await inspector.keys("openwork:computer-terminals:*")
  assert.ok(storedKey)
  const leaseDeadline = await inspector.pexpiretime(storedKey)
  const nextId = randomUUID()
  assert.deepEqual(await reader.update(key, (state) => chatExchange(state, grant.sourceId, { ...run, id: nextId }, Date.now())), { state: "running" })
  assert.equal(await inspector.pexpiretime(storedKey), leaseDeadline)
  const pending = await inspector.get(storedKey)
  assert.ok(pending)
  const pendingBytes = Buffer.from(pending.slice(36), "base64")
  for (const value of [grant.sourceId, grant.grantId, job.id, nextId, job.command, job.workdir]) {
    assert.equal(pendingBytes.includes(Buffer.from(value)), false)
  }

  const offered = await writer.update(key, (state) => hostExchange(state, sharing, Date.now()))
  assert.equal(offered.chatJob?.id, nextId)
  assert.equal(offered.chatJob?.command, job.command)
  assert.equal(offered.chatJob?.workdir, job.workdir)
  const result = { id: nextId, output: "private fixture output", exitCode: 0, truncated: false }
  await writer.update(key, (state) => hostExchange(state, { ...host, chat: { ...grant, result } }, Date.now()))
  const poll = { ...cancel, action: "poll", id: nextId } as const
  const { id: _id, ...reported } = result
  assert.deepEqual(await reader.update(key, (state) => chatExchange(state, grant.sourceId, poll, Date.now())), { state: "done", ...reported })
  const completed = await inspector.get(storedKey)
  assert.ok(completed)
  assert.equal(Buffer.from(completed.slice(36), "base64").includes(Buffer.from(result.output)), false)

  const expiresAt = Date.now() + 1_000
  await writer.update(key, (state) => {
    assert.ok(state)
    return { state: { ...state, expiresAt }, response: undefined }
  })
  assert.equal(await inspector.pexpiretime(storedKey), expiresAt)
  await delay(Math.max(0, expiresAt - Date.now()) + 25)
  assert.equal(await reader.read(key), null)
  assert.equal(await inspector.exists(storedKey), 0)
})
