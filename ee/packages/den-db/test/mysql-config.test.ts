import assert from "node:assert/strict"
import test from "node:test"
import { parseMySqlConnectionConfig } from "../src/mysql-config.ts"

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
