import assert from "node:assert/strict"
import test from "node:test"
import { mysqlConnectionConfigFromEnv, parseMySqlConnectionConfig } from "../src/mysql-config.ts"

test("parses a Cloud SQL Unix socket from DATABASE_URL", () => {
  assert.deepEqual(
    parseMySqlConnectionConfig(
      "mysql://openwork:secret@localhost/openwork_den?socket=%2Fcloudsql%2Fexample%3Aus-central1%3Aopenwork",
    ),
    {
      host: "localhost",
      port: 3306,
      user: "openwork",
      password: "secret",
      database: "openwork_den",
      socketPath: "/cloudsql/example:us-central1:openwork",
      ssl: undefined,
    },
  )
})

test("keeps TCP database URLs unchanged", () => {
  assert.deepEqual(parseMySqlConnectionConfig("mysql://openwork:secret@10.0.0.4:3307/openwork_den"), {
    host: "10.0.0.4",
    port: 3307,
    user: "openwork",
    password: "secret",
    database: "openwork_den",
    ssl: undefined,
  })
})

test("DATABASE_URL takes precedence over discrete fields and is trimmed", () => {
  const databaseUrl = "mysql://openwork:secret@db.example.test:3307/openwork_den?sslmode=verify-full"
  assert.deepEqual(
    mysqlConnectionConfigFromEnv({ DATABASE_URL: ` ${databaseUrl} `, DATABASE_HOST: "ignored", DATABASE_PORT: "invalid" }),
    parseMySqlConnectionConfig(databaseUrl),
  )
})

const discreteEnv = { DATABASE_HOST: " db.example.test ", DATABASE_USERNAME: " openwork ", DATABASE_NAME: " openwork_den " }

test("discrete fields are trimmed with a default port and verified TLS", () => {
  assert.deepEqual(mysqlConnectionConfigFromEnv({ ...discreteEnv, DATABASE_URL: " ", DATABASE_PORT: " " }), {
    host: "db.example.test",
    port: 3306,
    user: "openwork",
    password: "",
    database: "openwork_den",
    ssl: { rejectUnauthorized: true },
  })
  assert.equal(mysqlConnectionConfigFromEnv({ ...discreteEnv, DATABASE_PORT: " 3307 " }).port, 3307)
})

test("discrete passwords preserve whitespace and allow empty or absent values", () => {
  for (const password of [" secret ", " ", "", undefined]) {
    assert.equal(mysqlConnectionConfigFromEnv({ ...discreteEnv, DATABASE_PASSWORD: password }).password, password ?? "")
  }
})

test("discrete configuration requires host, username and database", () => {
  for (const key of Object.keys(discreteEnv)) {
    for (const value of [undefined, " "]) {
      assert.throws(() => mysqlConnectionConfigFromEnv({ ...discreteEnv, [key]: value }), {
        message: "Provide DATABASE_URL, or DATABASE_HOST/DATABASE_USERNAME/DATABASE_PASSWORD/DATABASE_NAME.",
      })
    }
  }
})

test("discrete ports must be positive integers", () => {
  for (const port of ["0", "-1", "1.5", "invalid", "Infinity"]) {
    assert.throws(() => mysqlConnectionConfigFromEnv({ ...discreteEnv, DATABASE_PORT: port }), {
      message: "DATABASE_PORT must be a positive integer",
    })
  }
})

const ssl = (query: string) => parseMySqlConnectionConfig(`mysql://openwork:secret@db.example.test:3306/openwork_den?${query}`).ssl

test("verify-full checks the certificate's chain and that it names the host", () => {
  for (const query of ["sslmode=verify-full", "ssl-mode=VERIFY_IDENTITY", "ssl-mode=verify-identity"]) {
    assert.deepEqual(ssl(query), { rejectUnauthorized: true, verifyIdentity: true }, query)
  }
})

test("verify-ca, require and sslaccept=strict check the chain only", () => {
  for (const query of ["sslmode=verify-ca", "ssl-mode=VERIFY_CA", "sslmode=require", "sslaccept=strict"]) {
    assert.deepEqual(ssl(query), { rejectUnauthorized: true }, query)
  }
})

test("sslaccept=accept encrypts without checking the certificate", () => {
  assert.deepEqual(ssl("sslaccept=accept"), { rejectUnauthorized: false })
})
