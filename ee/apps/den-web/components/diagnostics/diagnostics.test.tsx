import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DatabaseCompatibility } from "@openwork/types/den/diagnostics";
import { diagnosticsReportText, parseOrgDiagnostics } from "./diagnostics-data";
import { InstallationSection } from "./diagnostics-sections";
import { NOW, report } from "./diagnostics-test-fixtures";

const compatibility: DatabaseCompatibility = {
  engine: "mariadb", version: "10.11.14", sessionTimeZone: "+01:00", isUtc: false,
  databaseCharset: "latin1", databaseCollation: "latin1_swedish_ci", connectionCharset: "utf8mb4",
  nonUtf8mb4ColumnCount: 2, status: "warning", reasons: ["non_mysql_engine", "non_utc_session_timezone", "non_utf8mb4_encoding"],
};
const fixture = report();
if (fixture.installation.access !== "operator") throw new Error("Expected an installation fixture");
const operator = { ...fixture, installation: { ...fixture.installation, databaseCompatibility: compatibility } };

function render(value: typeof fixture) {
  return renderToStaticMarkup(<InstallationSection report={value} now={NOW} orgSlug={null} />);
}

test("installation details show the database facts inside a warning disclosure", () => {
  const html = render(operator);
  for (const token of ["diagnostics-installation", "diagnostics-installation-database-compatibility", "Needs attention", "MariaDB 10.11.14", "+01:00", "latin1_swedish_ci", "Text columns not using utf8mb4", ">2</code>"]) {
    assert.ok(html.includes(token), token);
  }
  assert.doesNotMatch(render(fixture), /Database compatibility/);
  const locked = { ...fixture, installation: { access: "locked", reason: "installation_admin_required" } } as const;
  assert.doesNotMatch(render(locked), /Database compatibility|MariaDB/);
  assert.match(render(locked), /Installation admins only/);
  assert.ok(!diagnosticsReportText(locked).includes("databaseCompatibility"));
});

test("Copy support report includes only the validated compatibility facts", () => {
  const parsed = parseOrgDiagnostics(operator);
  assert.ok(parsed);
  const copied = diagnosticsReportText(parsed);
  assert.deepEqual(JSON.parse(copied).installation.databaseCompatibility, compatibility);
  assert.doesNotMatch(copied, /https?:\/\/|@|tableName|columnName|schemaName|password|serverVersion/);
  for (const unsafe of [{ tableName: "hidden" }, { sessionTimeZone: "Unlisted/Name" }, { databaseCollation: "utf8mb4_hidden_ci" }, { version: "10.11.14-custom" }]) {
    assert.equal(parseOrgDiagnostics({ ...operator, installation: { ...operator.installation, databaseCompatibility: { ...compatibility, ...unsafe } } }), null);
  }
});
