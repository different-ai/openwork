import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DatabaseCompatibility } from "@openwork/types/den/diagnostics";
import { attentionCopy } from "./diagnostics-copy";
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
  for (const token of ["diagnostics-installation", "diagnostics-installation-database-compatibility", "Needs attention", "MariaDB 10.11.14", "+01:00", "latin1_swedish_ci", "Non-utf8mb4 text columns", ">2</dd>"]) {
    assert.ok(html.includes(token), token);
  }
  assert.match(html, /data-testid="service-status-database"(?:(?!data-testid="service-status-).)*data-testid="diagnostics-database-compatibility"/);
  const ready = render({ ...operator, installation: { ...operator.installation, databaseCompatibility: { ...compatibility, status: "ok", reasons: [] } } });
  assert.match(ready, /text-emerald-700[^>]*>Compatible</);
  const unavailable = render({ ...operator, installation: { ...operator.installation, databaseCompatibility: { ...compatibility, unavailableReason: "planetscale_http" } } });
  assert.match(unavailable, /Not available with the PlanetScale HTTP driver/);
  assert.doesNotMatch(unavailable, /MariaDB|Couldn’t verify/);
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
  for (const unsafe of [{ tableName: "hidden" }, { databaseCollation: "utf8mb4_hidden.example" }, { version: "10.11.14-custom" }]) {
    assert.equal(parseOrgDiagnostics({ ...operator, installation: { ...operator.installation, databaseCompatibility: { ...compatibility, ...unsafe } } }), null);
  }
});

test("the browser accepts server-validated zones regardless of its own ICU and drops malformed values", (t) => {
  const withZone = (sessionTimeZone: unknown) => ({
    ...operator, installation: { ...operator.installation, databaseCompatibility: { ...compatibility, status: "ok", isUtc: true, reasons: [], sessionTimeZone } },
  });
  for (const sessionTimeZone of ["America/Ciudad_Juarez", "Europe/Kyiv"]) {
    const IntlWithoutZone = () => { throw new Error("Zone missing from this browser's ICU"); };
    const mock = t.mock.method(Intl, "DateTimeFormat", IntlWithoutZone);
    try {
      const parsed = parseOrgDiagnostics(withZone(sessionTimeZone));
      assert.equal(parsed?.installation.access, "operator");
      assert.equal(parsed.installation.databaseCompatibility?.sessionTimeZone, sessionTimeZone);
    } finally {
      mock.mock.restore();
    }
  }
  const malformed = parseOrgDiagnostics(withZone("not a timezone\n"));
  assert.equal(malformed?.installation.access, "operator");
  assert.deepEqual(malformed.installation.databaseCompatibility, { ...compatibility, status: "unknown", reasons: [], sessionTimeZone: null, isUtc: null });
});

test("each warning gives the operator a next step", () => {
  const messages = compatibility.reasons.map((code) => attentionCopy({
    code, severity: "warning", section: "installation", targetId: "database-compatibility", subject: "Database compatibility", count: null, detail: null,
  }).text);
  assert.match(messages[0], /Confirm.*MySQL 8\.x/);
  assert.match(messages[1], /Set.*\+00:00/);
  assert.match(messages[2], /migrate legacy text columns before upgrading/);
});
