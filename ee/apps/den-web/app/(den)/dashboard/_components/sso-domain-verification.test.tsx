import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseOrgSsoPayload } from "../../_lib/den-org";
import { parseSsoDomainChallenge, parseSsoDomainRecords, parseSsoDomainVerificationFailure, type SsoDomainRecord } from "../../_lib/sso-domain-verification";
import { SsoDomainVerification, type SsoDomainVerificationProps } from "./sso-domain-verification";

const LABEL = "_openwork-sso-v1-0123456789abcdef01234567";
const VALUE = "synthetic-verification-value";
const noop = () => undefined;

function record(domain: string): SsoDomainRecord {
  const labels = domain.split(".");
  return {
    domain,
    dnsName: `${LABEL}.${domain}`,
    hosts: labels.slice(0, -1).map((_label, depth) => {
      const host = [LABEL, ...labels.slice(0, depth)].join(".");
      return { zone: labels.slice(depth).join("."), host, exceedsProviderHostLimit: host.length > 60 };
    }),
  };
}

function render(overrides: Partial<SsoDomainVerificationProps> = {}) {
  return renderToStaticMarkup(
    <SsoDomainVerification
      records={[record("example.com")]}
      challenge={{ token: VALUE, expiresAt: "2026-12-07T10:00:00.000Z" }}
      failure={null}
      canManage
      requesting={false}
      verifying={false}
      copiedKey={null}
      onCopy={noop}
      onRequest={noop}
      onVerify={noop}
      {...overrides}
    />,
  );
}

function field(html: string, testId: string) {
  const start = html.indexOf(`data-testid="${testId}"`);
  assert.ok(start >= 0, `${testId} is shown`);
  const end = html.indexOf('data-testid="sso-domain-', start + 1);
  return html.slice(start, end < 0 ? undefined : end);
}

test("an apex domain shows the Host and the full name as separate, separately copied fields", () => {
  const html = render();
  assert.match(field(html, "sso-domain-host-example.com-example.com"), new RegExp(`<code[^>]*>${LABEL}</code>`));
  assert.match(field(html, "sso-domain-host-example.com-example.com"), /when your DNS provider adds example\.com for you/);
  assert.match(field(html, "sso-domain-name-example.com"), new RegExp(`<code[^>]*>${LABEL}\\.example\\.com</code>`));
  assert.match(field(html, "sso-domain-value"), new RegExp(`<code[^>]*>${VALUE}</code>`));
  assert.match(field(html, "sso-domain-value"), /stops working on Dec 7, 2026 \(UTC\)/);
  assert.match(html, /Host or full DNS name, never both\./);
  assert.doesNotMatch(html, /aria-label="Copy record type"/);
  assert.equal(html.match(/aria-label="Copy host \/ name"/g)?.length, 1);
  assert.equal(html.match(/aria-label="Copy full dns name"/g)?.length, 1);
});

test("a subdomain offers the Host for each parent zone, each naming the same record", () => {
  const html = render({ records: [record("login.eng.example.com")] });
  assert.match(field(html, "sso-domain-host-login.eng.example.com-login.eng.example.com"), new RegExp(`${LABEL}<(?:(?!data-testid).)*when the DNS zone you edit is login\\.eng\\.example\\.com\\.`, "s"));
  assert.match(field(html, "sso-domain-host-login.eng.example.com-eng.example.com"), new RegExp(`${LABEL}\\.login<(?:(?!data-testid).)*when the DNS zone you edit is eng\\.example\\.com\\.`, "s"));
  assert.match(field(html, "sso-domain-host-login.eng.example.com-example.com"), new RegExp(`${LABEL}\\.login\\.eng<(?:(?!data-testid).)*when the DNS zone you edit is example\\.com\\.`, "s"));
  assert.equal(html.match(/aria-label="Copy host \/ name"/g)?.length, 3);
  assert.doesNotMatch(html, new RegExp(`${LABEL}\\.login\\.eng\\.example\\.com\\.example\\.com`), "no Host repeats its zone");
});

test("a Host longer than some providers accept says so instead of being shortened", () => {
  const html = render({ records: [record("identity.platform.engineering.example.com")] });
  const longest = field(html, "sso-domain-host-identity.platform.engineering.example.com-example.com");
  assert.match(longest, /71 characters: some DNS providers accept at most 60 in this field/);
  assert.match(longest, new RegExp(`${LABEL}\\.identity\\.platform\\.engineering<`));
});

test("several domains each get their own record and share one value", () => {
  const html = render({ records: [record("example.com"), record("example.org")] });
  assert.equal(html.match(/data-testid="sso-domain-record"/g)?.length, 2);
  assert.match(html, /Add one record with the same value for each domain\./);
  assert.equal(html.match(new RegExp(VALUE, "g"))?.length, 1);
});

test("before the value is shown, verifying is unavailable and nothing pretends to be a value", () => {
  const html = render({ challenge: null });
  assert.match(field(html, "sso-domain-value"), /Request a token to see the TXT value\./);
  assert.match(html, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Verify domain/s);
  assert.doesNotMatch(html, /aria-label="Copy value"/);
});

test("a failed check names what DNS shows for each domain", () => {
  const failure = parseSsoDomainVerificationFailure({
    error: "sso_domain_not_verified",
    reason: "not_verified",
    message: "1 of 2 domains are not verified yet: example.org.",
    domains: [
      { domain: "example.com", status: "verified", dnsName: `${LABEL}.example.com`, publishedName: null, message: "Verified." },
      { domain: "example.org", status: "misplaced", dnsName: `${LABEL}.example.org`, publishedName: `${LABEL}.example.org.example.org`, message: `The value is published at ${LABEL}.example.org.example.org: the domain was added twice.` },
    ],
    domainVerificationToken: null,
    domainVerificationExpiresAt: null,
  });
  assert.ok(failure);
  const html = render({ records: [record("example.com"), record("example.org")], failure });
  assert.match(html, /data-reason="not_verified"/);
  assert.match(html, /data-status="verified"[^>]*>(?:(?!<\/li>).)*Verified(?:(?!<\/li>).)*example\.com/s);
  assert.match(html, /data-status="misplaced"[^>]*>(?:(?!<\/li>).)*Wrong name(?:(?!<\/li>).)*example\.org(?:(?!<\/li>).)*the domain was added twice/s);
});

test("an expired value is replaced by the new one with the reason", () => {
  const failure = parseSsoDomainVerificationFailure({
    error: "sso_domain_not_verified",
    reason: "challenge_expired",
    message: "The previous verification value expired. Replace the TXT record's value with the new one shown here, then verify again.",
    domains: [],
    domainVerificationToken: "replacement-value",
    domainVerificationExpiresAt: "2026-12-14T10:00:00.000Z",
  });
  assert.deepEqual(failure?.challenge, { token: "replacement-value", expiresAt: "2026-12-14T10:00:00.000Z" });
  const html = render({ failure, challenge: failure?.challenge ?? null });
  assert.match(html, /data-reason="challenge_expired"/);
  assert.match(html, /The previous verification value expired\./);
  assert.match(field(html, "sso-domain-value"), /replacement-value/);
});

test("responses are read strictly: other errors are not verification results", () => {
  assert.equal(parseSsoDomainVerificationFailure({ error: "invalid_request", details: [] }), null);
  assert.equal(parseSsoDomainVerificationFailure({ error: "sso_domain_not_verified", reason: "anything", message: "x" }), null);
  assert.equal(parseSsoDomainChallenge({ domainVerificationToken: "" }), null);
  assert.deepEqual(parseSsoDomainChallenge({ domainVerificationToken: VALUE }), { token: VALUE, expiresAt: null });
});

test("a server without per-zone hosts still shows the Host and full name it sent", () => {
  const fallback = [{ domain: "example.com", dnsName: `${LABEL}.example.com` }];
  assert.deepEqual(parseSsoDomainRecords(undefined, fallback, LABEL), [
    { domain: "example.com", dnsName: `${LABEL}.example.com`, hosts: [{ zone: "example.com", host: LABEL, exceedsProviderHostLimit: false }] },
  ]);
  const parsed = parseOrgSsoPayload({
    connection: {
      id: "ssc_1", providerId: "ssc_1", kind: "oidc", issuer: "https://idp.example.com", domain: "example.com", status: "disabled", testStatus: "untested",
      signInPath: "/sso/acme", signInUrl: "https://app.example.com/sso/acme", redirectUrl: "https://app.example.com/api/auth/sso/callback/ssc_1",
      domainVerificationHost: LABEL, domainVerificationDnsName: `${LABEL}.example.com`,
      domainVerificationRecords: [record("login.example.com")],
    },
    domainVerificationToken: VALUE,
    domainVerificationExpiresAt: "2026-12-07T10:00:00.000Z",
  });
  assert.deepEqual(parsed.connection?.domainVerificationRecords, [record("login.example.com")]);
  assert.equal(parsed.domainVerificationExpiresAt, "2026-12-07T10:00:00.000Z");
});
