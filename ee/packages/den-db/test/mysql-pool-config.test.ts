import assert from "node:assert/strict"
import test from "node:test"
import {
  createDenDb,
  readMySqlPoolConfigFromEnv,
  resolveMySqlPoolConfig,
} from "../src/client.ts"

const databaseUrl = "mysql://primary-user:primary-secret@127.0.0.1:3306/openwork_den"
const planetscale = { host: "db.example.internal", username: "primary-user", password: "primary-secret" }

function withPoolEnv<T>(values: Record<string, string | undefined>, fn: () => T): T {
  const keys = [
    "DATABASE_POOL_CONNECTION_LIMIT",
    "DATABASE_POOL_MAX_IDLE",
    "DATABASE_POOL_IDLE_TIMEOUT_MS",
    "DATABASE_POOL_QUEUE_LIMIT",
  ]
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    const next = values[key]
    if (next === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = next
    }
  }
  try {
    return fn()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test("readMySqlPoolConfigFromEnv omits unset and blank values", () => {
  assert.deepEqual(readMySqlPoolConfigFromEnv({}), {})
  assert.deepEqual(
    readMySqlPoolConfigFromEnv({
      DATABASE_POOL_CONNECTION_LIMIT: "  ",
      DATABASE_POOL_MAX_IDLE: "",
      DATABASE_POOL_IDLE_TIMEOUT_MS: "\t",
      DATABASE_POOL_QUEUE_LIMIT: "",
    }),
    {},
  )
})

test("readMySqlPoolConfigFromEnv parses valid integer values", () => {
  assert.deepEqual(
    readMySqlPoolConfigFromEnv({
      DATABASE_POOL_CONNECTION_LIMIT: " 25 ",
      DATABASE_POOL_MAX_IDLE: "0",
      DATABASE_POOL_IDLE_TIMEOUT_MS: "120000",
      DATABASE_POOL_QUEUE_LIMIT: "200",
    }),
    {
      connectionLimit: 25,
      maxIdle: 0,
      idleTimeoutMs: 120_000,
      queueLimit: 200,
    },
  )
})

test("readMySqlPoolConfigFromEnv rejects invalid and out-of-range values", () => {
  const invalidCases: Array<[string, Record<string, string>]> = [
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "0" }],
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "-5" }],
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "10.5" }],
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "1e2" }],
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "abc" }],
    ["DATABASE_POOL_CONNECTION_LIMIT", { DATABASE_POOL_CONNECTION_LIMIT: "1001" }],
    ["DATABASE_POOL_MAX_IDLE", { DATABASE_POOL_MAX_IDLE: "-1" }],
    ["DATABASE_POOL_MAX_IDLE", { DATABASE_POOL_MAX_IDLE: "1001" }],
    ["DATABASE_POOL_MAX_IDLE", { DATABASE_POOL_MAX_IDLE: "2.5" }],
    ["DATABASE_POOL_IDLE_TIMEOUT_MS", { DATABASE_POOL_IDLE_TIMEOUT_MS: "0" }],
    ["DATABASE_POOL_IDLE_TIMEOUT_MS", { DATABASE_POOL_IDLE_TIMEOUT_MS: "999" }],
    ["DATABASE_POOL_IDLE_TIMEOUT_MS", { DATABASE_POOL_IDLE_TIMEOUT_MS: "86400001" }],
    ["DATABASE_POOL_IDLE_TIMEOUT_MS", { DATABASE_POOL_IDLE_TIMEOUT_MS: "60s" }],
    ["DATABASE_POOL_QUEUE_LIMIT", { DATABASE_POOL_QUEUE_LIMIT: "-1" }],
    ["DATABASE_POOL_QUEUE_LIMIT", { DATABASE_POOL_QUEUE_LIMIT: "100001" }],
    ["DATABASE_POOL_QUEUE_LIMIT", { DATABASE_POOL_QUEUE_LIMIT: "unlimited" }],
  ]
  for (const [envName, env] of invalidCases) {
    assert.throws(() => readMySqlPoolConfigFromEnv(env), new RegExp(envName))
  }
})

test("resolveMySqlPoolConfig applies safe defaults and keeps default maxIdle < connectionLimit when connectionLimit > 1", () => {
  assert.deepEqual(resolveMySqlPoolConfig(undefined, {}), {
    connectionLimit: 10,
    maxIdle: 5,
    idleTimeoutMs: 60_000,
    queueLimit: 0,
  })
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 1 }, {}).maxIdle, 1)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 2 }, {}).maxIdle, 1)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 3 }, {}).maxIdle, 2)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 4 }, {}).maxIdle, 3)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 5 }, {}).maxIdle, 4)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 8 }, {}).maxIdle, 4)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 10 }, {}).maxIdle, 5)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 15 }, {}).maxIdle, 7)
  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 20 }, {}).maxIdle, 10)
})

test("resolveMySqlPoolConfig lets explicit overrides beat env and clamps maxIdle <= connectionLimit", () => {
  assert.deepEqual(
    resolveMySqlPoolConfig(
      { connectionLimit: 6, queueLimit: 50 },
      {
        DATABASE_POOL_CONNECTION_LIMIT: "20",
        DATABASE_POOL_MAX_IDLE: "12",
        DATABASE_POOL_IDLE_TIMEOUT_MS: "30000",
        DATABASE_POOL_QUEUE_LIMIT: "100",
      },
    ),
    {
      connectionLimit: 6,
      maxIdle: 6,
      idleTimeoutMs: 30_000,
      queueLimit: 50,
    },
  )

  assert.deepEqual(
    resolveMySqlPoolConfig(undefined, {
      DATABASE_POOL_CONNECTION_LIMIT: "8",
      DATABASE_POOL_MAX_IDLE: "20",
    }),
    {
      connectionLimit: 8,
      maxIdle: 8,
      idleTimeoutMs: 60_000,
      queueLimit: 0,
    },
  )

  assert.equal(resolveMySqlPoolConfig({ connectionLimit: 10, maxIdle: 0 }, {}).maxIdle, 0)
})

test("resolveMySqlPoolConfig rejects invalid explicit numeric options", () => {
  assert.throws(() => resolveMySqlPoolConfig({ connectionLimit: 0 }, {}), /connectionLimit/)
  assert.throws(() => resolveMySqlPoolConfig({ connectionLimit: 10.5 }, {}), /connectionLimit/)
  assert.throws(() => resolveMySqlPoolConfig({ connectionLimit: Number.NaN }, {}), /connectionLimit/)
  assert.throws(() => resolveMySqlPoolConfig({ maxIdle: -1 }, {}), /maxIdle/)
  assert.throws(() => resolveMySqlPoolConfig({ idleTimeoutMs: 500 }, {}), /idleTimeoutMs/)
  assert.throws(() => resolveMySqlPoolConfig({ queueLimit: -1 }, {}), /queueLimit/)
})

test("createDenDb wires resolved MySQL pool config to primary and read replica pools", async () => {
  const defaultDb = withPoolEnv({}, () => createDenDb({ mode: "mysql", databaseUrl }))
  try {
    assert.equal(defaultDb.client.pool.config.connectionLimit, 10)
    assert.equal(defaultDb.client.pool.config.maxIdle, 5)
    assert.equal(defaultDb.client.pool.config.idleTimeout, 60_000)
    assert.equal(defaultDb.client.pool.config.queueLimit, 0)
  } finally {
    await defaultDb.client.end()
  }

  const configuredDb = withPoolEnv(
    {
      DATABASE_POOL_CONNECTION_LIMIT: "20",
      DATABASE_POOL_MAX_IDLE: "12",
      DATABASE_POOL_IDLE_TIMEOUT_MS: "90000",
      DATABASE_POOL_QUEUE_LIMIT: "150",
    },
    () =>
      createDenDb({
        mode: "mysql",
        databaseUrl,
        readReplica: { username: "reader", password: "reader-secret" },
        pool: { connectionLimit: 8 },
      }),
  )
  try {
    assert.ok(configuredDb.readClient)
    for (const poolClient of [configuredDb.client, configuredDb.readClient]) {
      assert.equal(poolClient.pool.config.connectionLimit, 8)
      assert.equal(poolClient.pool.config.maxIdle, 8)
      assert.equal(poolClient.pool.config.idleTimeout, 90_000)
      assert.equal(poolClient.pool.config.queueLimit, 150)
    }
  } finally {
    await Promise.all([configuredDb.client.end(), configuredDb.readClient?.end()])
  }
})

test("createDenDb keeps PlanetScale mode unaffected by MySQL pool env vars", () => {
  const planetscaleDb = withPoolEnv(
    {
      DATABASE_POOL_CONNECTION_LIMIT: "not-a-number",
      DATABASE_POOL_MAX_IDLE: "-99",
    },
    () =>
      createDenDb({
        mode: "planetscale",
        planetscale,
        pool: { connectionLimit: 25 },
      }),
  )
  assert.equal(planetscaleDb.client.config.host, planetscale.host)
  assert.equal(planetscaleDb.readClient, null)
})
