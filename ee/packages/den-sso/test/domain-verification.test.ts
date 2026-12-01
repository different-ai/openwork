import assert from "node:assert/strict"
import test from "node:test"
import {
  DNS_LABEL_MAX_LENGTH,
  DNS_NAME_MAX_LENGTH,
  DNS_PROVIDER_HOST_MAX_LENGTH,
  getSsoDomainVerificationChallengeKey,
  SSO_DOMAIN_MAX_LENGTH,
  SSO_DOMAIN_VERIFICATION_LABEL_LENGTH,
  ssoDomainVerificationLabel,
  ssoDomainVerificationRecord,
  ssoDomainVerificationValueMatches,
} from "../src/domain-verification.js"

const organizationProviderId = `openwork-sso-org_${"a".repeat(26)}`
const label = ssoDomainVerificationLabel("0123456789abcdef01234567")

test("the name used before the short label does not fit a 60-character Host field", () => {
  const before = getSsoDomainVerificationChallengeKey(organizationProviderId)
  assert.equal(before.length, 62)
  assert.ok(before.length <= DNS_LABEL_MAX_LENGTH, "valid as a DNS label")
  assert.ok(before.length > DNS_PROVIDER_HOST_MAX_LENGTH, "rejected by a 60-character Host field")
  assert.equal(`${before}.login`.length, 68)
})

test("the label is one fixed width that leaves room for subdomains in a 60-character Host field", () => {
  assert.equal(label, "_openwork-sso-v1-0123456789abcdef01234567")
  assert.equal(label.length, SSO_DOMAIN_VERIFICATION_LABEL_LENGTH)
  assert.equal(label.length, 41)
  assert.match(label, /^_[a-z0-9-]+$/)
  assert.ok(`${label}.login.eng`.length <= DNS_PROVIDER_HOST_MAX_LENGTH)
})

test("only a fixed-length lowercase hex discriminator makes a label", () => {
  for (const discriminator of ["", "0123", "0123456789ABCDEF01234567", "0123456789abcdef0123456g", "0123456789abcdef012345678", "org_aaaaaaaaaaaaaaaaaaaaaaaa"]) {
    assert.throws(() => ssoDomainVerificationLabel(discriminator), discriminator)
  }
})

test("an apex domain has one Host: the label", () => {
  assert.deepEqual(ssoDomainVerificationRecord(label, "example.com"), {
    domain: "example.com",
    dnsName: `${label}.example.com`,
    hosts: [{ zone: "example.com", host: label, exceedsProviderHostLimit: false }],
  })
})

test("a subdomain lists the Host for its own zone and for each parent zone", () => {
  const record = ssoDomainVerificationRecord(label, "login.eng.example.com")
  assert.equal(record.dnsName, `${label}.login.eng.example.com`)
  assert.deepEqual(record.hosts.map(({ zone, host }) => [zone, host]), [
    ["login.eng.example.com", label],
    ["eng.example.com", `${label}.login`],
    ["example.com", `${label}.login.eng`],
  ])
  for (const entry of record.hosts) {
    assert.equal(`${entry.host}.${entry.zone}`, record.dnsName, "every Host names the same record")
    assert.ok(!entry.host.endsWith(entry.zone), "a Host never repeats its zone")
  }
})

test("a Host past the provider limit is flagged, never shortened", () => {
  const record = ssoDomainVerificationRecord(label, "identity.platform.engineering.example.com")
  assert.deepEqual(record.hosts.map((entry) => [entry.host.length, entry.exceedsProviderHostLimit]), [
    [41, false],
    [50, false],
    [59, false],
    [71, true],
  ])
})

test("the longest accepted domain still makes a valid DNS name", () => {
  const domain = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(SSO_DOMAIN_MAX_LENGTH - 192)}`
  assert.equal(domain.length, SSO_DOMAIN_MAX_LENGTH)
  assert.equal(ssoDomainVerificationRecord(label, domain).dnsName.length, DNS_NAME_MAX_LENGTH)
})

test("a TXT record matches only the exact value, bare or under an accepted key", () => {
  const token = "synthetic-verification-value"
  const key = getSsoDomainVerificationChallengeKey(organizationProviderId)
  assert.ok(ssoDomainVerificationValueMatches(token, token))
  assert.ok(ssoDomainVerificationValueMatches(`  ${token}\n`, token))
  assert.ok(ssoDomainVerificationValueMatches(`${key}=${token}`, token, [key]))
  assert.ok(!ssoDomainVerificationValueMatches(`${key}=${token}`, token), "a keyed value needs its key accepted")
  assert.ok(!ssoDomainVerificationValueMatches(`other=${token}`, token, [key]))
  assert.ok(!ssoDomainVerificationValueMatches(`${token}x`, token))
  assert.ok(!ssoDomainVerificationValueMatches(`v=spf1 include:${token} ~all`, token))
  assert.ok(!ssoDomainVerificationValueMatches(token.toUpperCase(), token))
  assert.ok(!ssoDomainVerificationValueMatches("", ""), "an empty value never matches")
})
