import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { createDenDb } from "@openwork-ee/den-db"

const fixtureUrl = process.env.DEN_STARTUP_TEST_MYSQL_URL
const packaged = process.env.DEN_STARTUP_TEST_PACKAGED === "1"
const bootstrap = fileURLToPath(new URL("../../../packages/den-db/dist/scripts/bootstrap.js", import.meta.url))
const entrypoint = fileURLToPath(new URL(packaged ? "../dist/main.js" : "../src/main.ts", import.meta.url))
const run = promisify(execFile)

async function eventually<T>(check: () => T | Promise<T>, diagnostics: () => string): Promise<NonNullable<T>> {
  const deadline = performance.now() + 40_000
  do {
    const result = await check()
    if (result) return result
    await sleep(50)
  } while (performance.now() < deadline)
  assert.fail(diagnostics())
}

test(`the ${packaged ? "packaged" : "source"} Den API entrypoint serves health but fences real routes until MySQL clears startup`, {
  skip: !fixtureUrl && !packaged,
  timeout: 100_000,
}, async () => {
  assert.ok(fixtureUrl, "Packaged startup conformance requires DEN_STARTUP_TEST_MYSQL_URL")
  const url = new URL(fixtureUrl)
  assert.equal(url.protocol, "mysql:")
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && !url.search)
  const schema = `exp_den_startup_${randomBytes(6).toString("hex")}`
  const runtimeUser = `${schema}_r`
  const runtimePassword = randomBytes(18).toString("hex")
  const { client } = createDenDb({ databaseUrl: url.href, mode: "mysql" })
  assert.ok("getConnection" in client)
  let createdDb = false
  const createdUsers: Array<[user: string, host: string]> = []
  try {
    const [peerRows] = await client.query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS host, VERSION() AS version")
    assert.ok(Array.isArray(peerRows))
    const [peer] = peerRows
    assert.ok(peer && "host" in peer && typeof peer.host === "string")
    if (packaged) assert.ok("version" in peer && /^8\.4\./.test(String(peer.version)), "MySQL 8.4 required")
    const accountHost = peer.host
    await client.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`)
    createdDb = true
    url.pathname = `/${schema}`
    const env = {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production",
      DATABASE_URL: url.href, DB_MODE: "mysql", DEN_BIND_HOST: "127.0.0.1", PORT: "0",
      DEN_DB_ENCRYPTION_KEY: "fixture-encryption-key-0123456789abcdef",
      BETTER_AUTH_SECRET: "fixture-authentication-secret-0123456789abcdef",
      BETTER_AUTH_URL: "http://127.0.0.1:8790",
    }
    await run(process.execPath, [bootstrap], { env, timeout: 30_000 })
    await client.query("CREATE USER ?@? IDENTIFIED BY ?", [runtimeUser, accountHost, runtimePassword])
    createdUsers.push([runtimeUser, accountHost])
    const [tables] = await client.query("SELECT table_name AS name FROM information_schema.TABLES WHERE table_schema = ? AND LEFT(table_name, 2) <> '__'", [schema])
    assert.ok(Array.isArray(tables) && tables.length > 0)
    for (const table of tables) {
      assert.ok("name" in table && typeof table.name === "string" && /^[a-zA-Z0-9_]+$/.test(table.name))
      await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${schema}\`.\`${table.name}\` TO ?@?`, [runtimeUser, accountHost])
    }
    url.username = runtimeUser
    url.password = runtimePassword
    env.DATABASE_URL = url.href
    const { client: runtimeClient } = createDenDb({ databaseUrl: url.href, mode: "mysql" })
    assert.ok("end" in runtimeClient)
    try {
      await assert.rejects(runtimeClient.query("SELECT 1 FROM __openwork_supplementary_text_repair"), { errno: 1142 })
    } finally {
      await runtimeClient.end()
    }
    const lock = await client.getConnection()
    try {
      await lock.query(`LOCK TABLES \`${schema}\`.den_instance WRITE`)
      const child = spawn(process.execPath, [...(packaged ? [] : ["--import", "tsx"]), entrypoint], { env })
      let logs = ""
      child.stdout.on("data", (data: Buffer) => { logs += data.toString() })
      child.stderr.on("data", (data: Buffer) => { logs += data.toString() })
      const exited = once(child, "exit")
      const diagnostics = () => logs.slice(-4_000)
      try {
        const port = await eventually(() => {
          assert.equal(child.exitCode, null, diagnostics())
          return logs.split("\n").find((line) => line.includes("server listening"))?.match(/"port":\s*(\d+)/)?.[1]
        }, diagnostics)
        async function status(path: string, method = "GET") {
          const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, signal: AbortSignal.timeout(3_000) })
          await response.arrayBuffer()
          return response.status
        }
        assert.equal(await status("/health"), 200)
        assert.equal(await status("/ready"), 503)
        assert.equal(await status("/"), 503)
        assert.equal(await status("/v1/config-objects", "POST"), 503)
        assert.doesNotMatch(logs, /database startup check passed/)
        if (packaged) {
          await eventually(() => logs.includes("retries continue"), diagnostics)
          await sleep(250)
          assert.equal(await status("/health"), 200)
          assert.equal(await status("/ready"), 503)
        }
        await lock.query("UNLOCK TABLES")
        await eventually(async () => await status("/ready") === 200, diagnostics)
        assert.equal(await status("/"), 200)
        const accepted = logs.split("\n").find((line) => line.includes("database startup check passed"))
        assert.ok(accepted)
        if (packaged) assert.ok(Number(accepted.match(/"attempt":\s*(\d+)/)?.[1]) > 1, accepted)
      } finally {
        child.kill("SIGTERM")
        const forceStop = setTimeout(() => child.kill("SIGKILL"), 3_000)
        try { await exited } finally { clearTimeout(forceStop) }
      }
    } finally {
      lock.destroy()
    }
  } finally {
    try {
      for (const user of createdUsers) await client.query("DROP USER IF EXISTS ?@?", user)
    } finally {
      try {
        if (createdDb) await client.query(`DROP DATABASE IF EXISTS \`${schema}\``)
      } finally {
        await client.end()
      }
    }
  }
})
