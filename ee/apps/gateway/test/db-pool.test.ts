import assert from "node:assert/strict"
import test from "node:test"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"

const {
  client,
  closeUsageWriteDatabase,
  resolveGatewayAuxMySqlPoolConfig,
  usageWriteDatabase,
  usageWriteDatabaseClient,
} = await import("../src/db.js")

test.after(async () => {
  await closeUsageWriteDatabase()
  if ("end" in client) {
    await client.end()
  }
})

test("resolveGatewayAuxMySqlPoolConfig bounds auxiliary pools by default", () => {
  assert.deepEqual(resolveGatewayAuxMySqlPoolConfig({}), {
    connectionLimit: 5,
    maxIdle: 4,
    idleTimeoutMs: 60_000,
    queueLimit: 0,
  })

  assert.deepEqual(
    resolveGatewayAuxMySqlPoolConfig({ DATABASE_POOL_CONNECTION_LIMIT: "3" }),
    {
      connectionLimit: 3,
      maxIdle: 2,
      idleTimeoutMs: 60_000,
      queueLimit: 0,
    },
  )

  assert.deepEqual(
    resolveGatewayAuxMySqlPoolConfig({ DATABASE_POOL_CONNECTION_LIMIT: "30" }),
    {
      connectionLimit: 5,
      maxIdle: 4,
      idleTimeoutMs: 60_000,
      queueLimit: 0,
    },
  )
})

test("resolveGatewayAuxMySqlPoolConfig supports explicit override and clamps maxIdle", () => {
  assert.deepEqual(
    resolveGatewayAuxMySqlPoolConfig({
      DATABASE_POOL_CONNECTION_LIMIT: "30",
      DATABASE_POOL_AUX_CONNECTION_LIMIT: "12",
      DATABASE_POOL_IDLE_TIMEOUT_MS: "45000",
      DATABASE_POOL_QUEUE_LIMIT: "100",
    }),
    {
      connectionLimit: 12,
      maxIdle: 6,
      idleTimeoutMs: 45_000,
      queueLimit: 100,
    },
  )

  assert.deepEqual(
    resolveGatewayAuxMySqlPoolConfig({
      DATABASE_POOL_CONNECTION_LIMIT: "20",
      DATABASE_POOL_MAX_IDLE: "15",
    }),
    {
      connectionLimit: 5,
      maxIdle: 5,
      idleTimeoutMs: 60_000,
      queueLimit: 0,
    },
  )

  assert.deepEqual(
    resolveGatewayAuxMySqlPoolConfig({
      DATABASE_POOL_CONNECTION_LIMIT: "20",
      DATABASE_POOL_MAX_IDLE: "2",
    }),
    {
      connectionLimit: 5,
      maxIdle: 2,
      idleTimeoutMs: 60_000,
      queueLimit: 0,
    },
  )
})

test("resolveGatewayAuxMySqlPoolConfig rejects invalid DATABASE_POOL_AUX_CONNECTION_LIMIT", () => {
  for (const invalid of ["0", "-1", "abc", "5.5", "1001"]) {
    assert.throws(
      () => resolveGatewayAuxMySqlPoolConfig({ DATABASE_POOL_AUX_CONNECTION_LIMIT: invalid }),
      /DATABASE_POOL_AUX_CONNECTION_LIMIT/,
    )
  }
})

test("usageWriteDatabase initializes lazily with bounded pool defaults and closes cleanly", async () => {
  assert.equal(usageWriteDatabaseClient(), undefined)
  const usageDb = usageWriteDatabase()
  assert.ok(usageDb)
  const usageClient = usageWriteDatabaseClient()
  assert.ok(usageClient && "pool" in usageClient)
  assert.equal(usageClient.pool.config.connectionLimit, 5)
  assert.equal(usageClient.pool.config.maxIdle, 4)
  await closeUsageWriteDatabase()
  assert.equal(usageWriteDatabaseClient(), undefined)
})
