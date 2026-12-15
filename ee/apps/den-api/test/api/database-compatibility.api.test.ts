import assert from "node:assert/strict"
import { after, test } from "node:test"
import { orgDiagnosticsSchema } from "@openwork/types/den/diagnostics"
import { bootDen, summary } from "./harness.js"

const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "self_hosted",
  DEN_FEATURE_DATABASE_COMPATIBILITY_DIAGNOSTICS: "true",
  DEN_BOOTSTRAP_ADMIN_EMAILS: "operator@example.test",
  GATEWAY_ENABLED: "false",
} })
after(async () => { await den.close() })

const operator = await den.signUp("Installation operator", "operator@example.test")
const { orgId, owner } = await den.createOrg(await den.signUp("Organization owner"), "Compatibility fixture")
await den.join(owner, orgId, operator)
const ownerRequest = den.as(owner, orgId)
const operatorRequest = den.as(operator, orgId)
const path = "/v1/org/diagnostics"

const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Expected a MySQL fixture pool")
const pool = client

function fixtureReport(body: unknown) {
  const report = orgDiagnosticsSchema.parse(body)
  assert.equal(report.deployment, "self_hosted")
  return report
}

test("a workspace owner cannot trigger or see the installation compatibility check", async (t) => {
  const lease = t.mock.method(pool, "getConnection")
  const response = await ownerRequest("GET", path)
  assert.equal(response.status, 200, summary(response))
  const report = fixtureReport(response.body)
  assert.deepEqual(report.installation, { access: "locked", reason: "installation_admin_required" })
  assert.equal(lease.mock.callCount(), 0)
  assert.ok(!report.attention.some((item) => item.targetId === "database-compatibility"))
})

test("an installation operator sees an aggregate warning; a failed refresh leaves other Diagnostics intact", async (t) => {
  const timestamp = Date.now()
  const clock = t.mock.method(Date, "now", () => timestamp)
  const acquire = pool.getConnection.bind(pool)
  let zone = "SYSTEM"
  const lease = t.mock.method(pool, "getConnection", async () => {
    const connection = await acquire()
    await connection.query("SET SESSION time_zone = ?", [zone])
    return connection
  })
  const [systemRows] = await pool.query("SELECT @@system_time_zone AS zone")
  assert.ok(Array.isArray(systemRows))
  const isUtc = /^(UTC|Etc\/UTC|\+00:00|GMT)$/i.test(String(systemRows[0].zone))
  const healthy = await operatorRequest("GET", path)
  assert.equal(healthy.status, 200, summary(healthy))
  const healthyReport = fixtureReport(healthy.body)
  assert.equal(healthyReport.installation.access, "operator")
  assert.equal(healthyReport.installation.databaseCompatibility?.sessionTimeZone, isUtc ? "UTC" : "SYSTEM")
  assert.equal(healthyReport.installation.databaseCompatibility?.status, isUtc ? "ok" : "unknown")

  zone = "+01:00"
  clock.mock.mockImplementation(() => timestamp + 31_000)
  await pool.query("CREATE TABLE aggregate_fixture (legacy_value VARCHAR(12) CHARACTER SET latin1, unicode_value TEXT CHARACTER SET utf8mb4, binary_value VARBINARY(12), enum_value ENUM('one') CHARACTER SET latin1)")
  const response = await operatorRequest("GET", `${path}?strict=1`)
  assert.equal(response.status, 200, summary(response))
  const report = fixtureReport(response.body)
  assert.equal(report.installation.access, "operator")
  assert.equal(report.installation.databaseCompatibility?.engine, "mysql")
  assert.match(report.installation.databaseCompatibility?.version ?? "", /^\d+\.\d+\.\d+$/)
  assert.equal(report.installation.databaseCompatibility?.sessionTimeZone, "+01:00")
  assert.equal(report.installation.databaseCompatibility?.nonUtf8mb4ColumnCount, 1)
  assert.equal(report.installation.databaseCompatibility?.status, "warning")
  assert.deepEqual(report.attention.filter((item) => item.targetId === "database-compatibility").map(({ code, severity }) => [code, severity]), [
    ["non_utc_session_timezone", "warning"], ["non_utf8mb4_encoding", "warning"],
  ])
  assert.doesNotMatch(response.text, /aggregate_fixture|legacy_value|unicode_value|binary_value|enum_value|operator@example\.test/)
  assert.ok(report.attention.filter((item) => item.targetId === "database-compatibility").every((item) => item.detail))

  clock.mock.mockImplementation(() => timestamp + 62_000)
  lease.mock.mockImplementation(async () => { throw new Error("synthetic sensitive driver error") })
  const failed = await operatorRequest("GET", path)
  assert.equal(failed.status, 200, summary(failed))
  const afterFailure = fixtureReport(failed.body)
  assert.equal(afterFailure.installation.access, "operator")
  assert.equal(afterFailure.installation.databaseCompatibility?.status, "unknown")
  assert.equal(afterFailure.installation.databaseCompatibility?.version, null)
  assert.deepEqual(afterFailure.installation.databaseCompatibility?.reasons, [])
  assert.ok(afterFailure.installation.services.services.some((service) => service.id === "database"))
  assert.doesNotMatch(failed.text, /synthetic sensitive driver error/)
})
