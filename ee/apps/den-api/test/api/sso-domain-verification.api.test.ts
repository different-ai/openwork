import assert from "node:assert/strict"
import { after, beforeEach, test } from "node:test"
import { bootDen, field, list, summary, text, type Member } from "./harness.js"

const den = await bootDen()
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("SSO domain fixtures require the disposable MySQL harness")
const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
const { getSsoDomainVerificationChallengeKey, DNS_PROVIDER_HOST_MAX_LENGTH } = await import("@openwork-ee/den-sso")
after(() => den.close())

type Zone = Map<string, string[][]>
type Lookup = { zone: Zone; queried: string[]; failing: Set<string>; before: ((name: string) => Promise<void>) | null }

const dns: Lookup = { zone: new Map(), queried: [], failing: new Set(), before: null }

function dnsError(code: string) {
  return Object.assign(new Error(code), { code })
}

setSsoDomainTxtLookupForTest(async (name) => {
  dns.queried.push(name)
  await dns.before?.(name)
  if (dns.failing.has(name)) throw dnsError("ESERVFAIL")
  const records = dns.zone.get(name)
  if (!records) throw dnsError("ENOTFOUND")
  return records
})

beforeEach(async () => {
  dns.zone.clear()
  dns.queried.length = 0
  dns.failing.clear()
  dns.before = null
  await client.execute("DELETE FROM rate_limit WHERE `key` LIKE 'sso-domain-verify:%'")
})

type Setup = { owner: Member; orgId: string; api: ReturnType<typeof den.as>; connectionId: string; providerId: string; token: string; expiresAt: string; host: string; base: string }

let sequence = 0
async function pendingConnection(domain: string | string[], existing?: { owner: Member; orgId: string }): Promise<Setup> {
  sequence += 1
  const created = existing ?? await den.createOrg(await den.signUp(`Domain owner ${sequence}`, `domain-owner-${sequence}+${den.stamp}@example.test`), `Domain workspace ${sequence}`)
  const api = den.as(created.owner, created.orgId)
  const saved = await api("POST", "/v1/sso/connections/saml", {
    issuer: `https://idp.example.test/saml/${den.stamp}/${sequence}`,
    ...(typeof domain === "string" ? { domain } : { domains: domain }),
    entryPoint: "https://idp.example.test/saml2/sso",
    cert: "idp-test-signing-certificate",
  })
  assert.equal(saved.status, 201, summary(saved))
  const connectionId = text(field(saved.body, "connection", "id"), "connection id")
  return {
    ...created,
    api,
    connectionId,
    providerId: text(field(saved.body, "connection", "providerId"), "provider id"),
    token: text(field(saved.body, "domainVerificationToken"), "verification value"),
    expiresAt: text(field(saved.body, "domainVerificationExpiresAt"), "verification expiry"),
    host: text(field(saved.body, "connection", "domainVerificationHost"), "host"),
    base: `/v1/sso/connections/${connectionId}`,
  }
}

async function domainVerified(setup: Setup) {
  const loaded = await setup.api("GET", setup.base)
  assert.equal(loaded.status, 200, summary(loaded))
  return field(loaded.body, "connection", "domainVerified") === true
}

function checks(body: unknown) {
  return list(field(body, "domains")).map((entry) => ({ domain: entry.domain, status: entry.status, publishedName: entry.publishedName }))
}

function domainOf(name: string) {
  return `${name}-${den.stamp}.example.test`
}

test("the record name is short, the same everywhere it is shown, and carries no organization id", async () => {
  const domain = domainOf("names")
  const setup = await pendingConnection(domain)
  const loaded = await setup.api("GET", setup.base)
  const connection = field(loaded.body, "connection")

  assert.match(setup.host, /^_openwork-sso-v1-[0-9a-f]{24}$/)
  assert.ok(setup.host.length <= DNS_PROVIDER_HOST_MAX_LENGTH)
  assert.ok(!setup.host.includes(setup.orgId) && !setup.host.includes(setup.providerId))
  assert.ok(getSsoDomainVerificationChallengeKey(setup.providerId).length > DNS_PROVIDER_HOST_MAX_LENGTH, "the name used before did not fit")
  assert.equal(field(connection, "domainVerificationHost"), setup.host)
  assert.equal(field(connection, "domainVerificationDnsName"), `${setup.host}.${domain}`)
  assert.deepEqual(field(connection, "domainVerificationDnsNames"), [{ domain, dnsName: `${setup.host}.${domain}` }])
  assert.deepEqual(field(connection, "domainVerificationRecords"), [{
    domain,
    dnsName: `${setup.host}.${domain}`,
    hosts: [
      { zone: domain, host: setup.host, exceedsProviderHostLimit: false },
      { zone: "example.test", host: `${setup.host}.names-${den.stamp}`, exceedsProviderHostLimit: `${setup.host}.names-${den.stamp}`.length > DNS_PROVIDER_HOST_MAX_LENGTH },
    ],
  }])
  assert.ok(!loaded.text.includes(setup.token), "reading a connection never returns the verification value")

  const again = await setup.api("POST", `${setup.base}/request-domain-verification`, {})
  assert.equal(again.status, 201, summary(again))
  assert.equal(field(again.body, "domainVerificationToken"), setup.token, "an active value is reused, not replaced")
  assert.equal(field(again.body, "domainVerificationExpiresAt"), setup.expiresAt)
  const lifetimeDays = (Date.parse(setup.expiresAt) - Date.now()) / 86_400_000
  assert.ok(lifetimeDays > 6.9 && lifetimeDays <= 7, `expires in seven days, got ${lifetimeDays}`)
})

test("the value at the short name verifies the domain, once, and is then used up", async () => {
  const domain = domainOf("verify")
  const setup = await pendingConnection(domain)
  const name = `${setup.host}.${domain}`
  dns.zone.set(name, [["v=spf1 -all"], [setup.token.slice(0, 5), setup.token.slice(5)]])

  const verified = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(verified.status, 204, summary(verified))
  assert.deepEqual(dns.queried, [name], "only the name that was shown is looked up")
  assert.equal(await domainVerified(setup), true)
  const [challenges] = await client.query("SELECT COUNT(*) AS count FROM verification WHERE identifier = ?", [getSsoDomainVerificationChallengeKey(setup.providerId)])
  assert.deepEqual(challenges, [{ count: 0 }], "a used value is removed")

  dns.queried.length = 0
  const repeated = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(repeated.status, 204, summary(repeated))
  assert.deepEqual(dns.queried, [], "a verified domain is not looked up again")
})

test("a missing record, a different value and a failed lookup are told apart, and nothing is verified", async () => {
  const domain = domainOf("pending")
  const setup = await pendingConnection(domain)
  const name = `${setup.host}.${domain}`

  const missing = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(missing.status, 409, summary(missing))
  assert.equal(field(missing.body, "error"), "sso_domain_not_verified")
  assert.equal(field(missing.body, "reason"), "not_verified")
  assert.deepEqual(checks(missing.body), [{ domain, status: "not_found", publishedName: null }])
  assert.match(text(field(missing.body, "message"), "message"), new RegExp(`No TXT record was found at ${name.replaceAll(".", "\\.")}`))
  assert.equal(dns.queried[0], name)

  const stale = "a-value-from-another-connection"
  dns.zone.set(name, [[stale]])
  const wrong = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(wrong.status, 409, summary(wrong))
  assert.deepEqual(checks(wrong.body), [{ domain, status: "wrong_value", publishedName: null }])
  assert.ok(!wrong.text.includes(stale), "TXT data that was found is never echoed")
  assert.ok(!wrong.text.includes(setup.token), "the expected value is not repeated in an error")

  dns.failing.add(name)
  const failed = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(failed.status, 409, summary(failed))
  assert.deepEqual(checks(failed.body), [{ domain, status: "lookup_failed", publishedName: null }])
  assert.equal(await domainVerified(setup), false)
})

test("a value published at the wrong name is pointed out and never accepted", async () => {
  const domain = `login.${domainOf("misplaced")}`
  const parent = domainOf("misplaced")
  const setup = await pendingConnection(domain)
  const name = `${setup.host}.${domain}`

  dns.zone.set(`${name}.${parent}`, [[setup.token]])
  const doubled = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(doubled.status, 409, summary(doubled))
  assert.deepEqual(checks(doubled.body), [{ domain, status: "misplaced", publishedName: `${name}.${parent}` }])
  assert.match(text(field(doubled.body, "message"), "message"), new RegExp(`enter only ${setup.host}\\.login as the Host`))

  dns.zone.clear()
  dns.zone.set(`${setup.host}.${parent}`, [[setup.token]])
  const parentLevel = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.deepEqual(checks(parentLevel.body), [{ domain, status: "misplaced", publishedName: `${setup.host}.${parent}` }])
  assert.match(text(field(parentLevel.body, "message"), "message"), new RegExp(`enter ${setup.host}\\.login as the Host`))

  dns.zone.clear()
  dns.zone.set(domain, [["v=spf1 -all"], [setup.token]])
  const apex = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.deepEqual(checks(apex.body), [{ domain, status: "misplaced", publishedName: domain }])
  assert.equal(await domainVerified(setup), false, "a parent or doubled name proves nothing")
})

test("every domain of a connection needs the record: all or nothing", async () => {
  const first = domainOf("multi-a")
  const second = domainOf("multi-b")
  const setup = await pendingConnection([first, second])
  dns.zone.set(`${setup.host}.${first}`, [[setup.token]])

  const partial = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(partial.status, 409, summary(partial))
  assert.deepEqual(checks(partial.body), [
    { domain: first, status: "verified", publishedName: null },
    { domain: second, status: "not_found", publishedName: null },
  ])
  assert.equal(await domainVerified(setup), false)

  dns.zone.set(`${setup.host}.${second}`, [[setup.token]])
  const complete = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(complete.status, 204, summary(complete))
  assert.equal(await domainVerified(setup), true)
})

test("a value handed out under the earlier long name still verifies there; a new value does not", async () => {
  const domain = domainOf("earlier")
  const earlier = await pendingConnection(domain)
  const key = getSsoDomainVerificationChallengeKey(earlier.providerId)
  // What a deployment before the short label stored when it showed the long name.
  await client.execute("UPDATE sso_connection SET domain_verification_token = ? WHERE id = ?", [earlier.token, earlier.connectionId])
  dns.zone.set(`${key}.${domain}`, [[`${key}=${earlier.token}`]])
  const kept = await earlier.api("POST", `${earlier.base}/verify-domain`, {})
  assert.equal(kept.status, 204, summary(kept))
  assert.deepEqual(dns.queried, [`${earlier.host}.${domain}`, `${key}.${domain}`])
  const [marker] = await client.query("SELECT domain_verification_token AS token FROM sso_connection WHERE id = ?", [earlier.connectionId])
  assert.deepEqual(marker, [{ token: null }])

  const other = domainOf("current")
  const current = await pendingConnection(other)
  const currentKey = getSsoDomainVerificationChallengeKey(current.providerId)
  dns.zone.clear()
  dns.queried.length = 0
  dns.zone.set(`${currentKey}.${other}`, [[current.token]])
  const refused = await current.api("POST", `${current.base}/verify-domain`, {})
  assert.equal(refused.status, 409, summary(refused))
  assert.ok(!dns.queried.includes(`${currentKey}.${other}`), "the long name is not looked up for a value issued with the short one")
  assert.equal(await domainVerified(current), false)
})

test("an expired value is replaced: the old one stops verifying and the new one is shown", async () => {
  const domain = domainOf("expired")
  const setup = await pendingConnection(domain)
  const name = `${setup.host}.${domain}`
  dns.zone.set(name, [[setup.token]])
  await client.execute("UPDATE verification SET expires_at = ? WHERE identifier = ?", [new Date(Date.now() - 60_000), getSsoDomainVerificationChallengeKey(setup.providerId)])

  const expired = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(expired.status, 409, summary(expired))
  assert.equal(field(expired.body, "reason"), "challenge_expired")
  const replacement = text(field(expired.body, "domainVerificationToken"), "replacement value")
  assert.notEqual(replacement, setup.token)
  assert.ok(Date.parse(text(field(expired.body, "domainVerificationExpiresAt"), "replacement expiry")) > Date.now())
  assert.deepEqual(dns.queried, [], "an expired value is never looked up")

  const shown = await setup.api("POST", `${setup.base}/request-domain-verification`, {})
  assert.equal(field(shown.body, "domainVerificationToken"), replacement, "the value shown is the value that verifies")

  const old = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(old.status, 409, summary(old))
  assert.deepEqual(checks(old.body), [{ domain, status: "wrong_value", publishedName: null }])
  assert.equal(await domainVerified(setup), false)

  dns.zone.set(name, [[replacement]])
  const renewed = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(renewed.status, 204, summary(renewed))
})

test("another organization cannot verify a domain with someone else's record or value", async () => {
  const domain = domainOf("contested")
  const holder = await pendingConnection(domain)
  const claimant = await pendingConnection(domain)
  assert.notEqual(claimant.host, holder.host, "each organization's record has its own name")
  assert.notEqual(claimant.token, holder.token)

  dns.zone.set(`${holder.host}.${domain}`, [[holder.token]])
  const borrowedRecord = await claimant.api("POST", `${claimant.base}/verify-domain`, {})
  assert.equal(borrowedRecord.status, 409, summary(borrowedRecord))
  assert.deepEqual(checks(borrowedRecord.body), [{ domain, status: "not_found", publishedName: null }])

  dns.zone.set(`${claimant.host}.${domain}`, [[holder.token]])
  const borrowedValue = await claimant.api("POST", `${claimant.base}/verify-domain`, {})
  assert.deepEqual(checks(borrowedValue.body), [{ domain, status: "wrong_value", publishedName: null }])
  assert.equal(await domainVerified(claimant), false)

  const reach = await claimant.api("POST", `/v1/sso/connections/${holder.connectionId}/verify-domain`, {})
  assert.equal(reach.status, 404, summary(reach))
  assert.equal(await domainVerified(holder), false, "the holder's own verification is untouched")

  const own = await holder.api("POST", `${holder.base}/verify-domain`, {})
  assert.equal(own.status, 204, summary(own))
})

test("only people who manage single sign-on can request a value or verify", async () => {
  const domain = domainOf("access")
  const setup = await pendingConnection(domain)
  dns.zone.set(`${setup.host}.${domain}`, [[setup.token]])
  const member = await den.newMember(setup.owner, setup.orgId, `Domain member ${sequence}`)
  const asMember = den.as(member, setup.orgId)

  for (const action of ["request-domain-verification", "verify-domain"]) {
    const refused = await asMember("POST", `${setup.base}/${action}`, {})
    assert.equal(refused.status, 403, `${action}: ${summary(refused)}`)
    assert.ok(!refused.text.includes(setup.token))
    const signedOut = await den.request(null, "POST", `${setup.base}/${action}`, { orgId: setup.orgId, body: {} })
    assert.equal(signedOut.status, 401, `${action}: ${summary(signedOut)}`)
  }
  assert.deepEqual(dns.queried, [])
  assert.equal(await domainVerified(setup), false)
})

test("a connection edited while its domain is being checked is not verified by the stale check", async () => {
  const domain = domainOf("edited")
  const setup = await pendingConnection(domain)
  const moved = domainOf("moved")
  dns.zone.set(`${setup.host}.${domain}`, [[setup.token]])
  dns.before = async () => {
    dns.before = null
    await client.execute("UPDATE sso_provider SET domain = ? WHERE provider_id = ?", [moved, setup.providerId])
    await client.execute("UPDATE sso_connection SET domain = ? WHERE id = ?", [moved, setup.connectionId])
  }

  const stale = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(stale.status, 409, summary(stale))
  assert.equal(field(stale.body, "reason"), "connection_changed")
  const [provider] = await client.query("SELECT domain, domain_verified AS verified FROM sso_provider WHERE provider_id = ?", [setup.providerId])
  assert.deepEqual(provider, [{ domain: moved, verified: 0 }], "the new domain was never proven")
})

test("verification attempts are bounded per connection", async () => {
  const domain = domainOf("bounded")
  const setup = await pendingConnection(domain)
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const pending = await setup.api("POST", `${setup.base}/verify-domain`, {})
    assert.equal(pending.status, 409, summary(pending))
  }
  dns.queried.length = 0
  const limited = await setup.api("POST", `${setup.base}/verify-domain`, {})
  assert.equal(limited.status, 429, summary(limited))
  assert.equal(field(limited.body, "error"), "rate_limited")
  assert.ok(Number(limited.headers.get("retry-after")) >= 1)
  assert.deepEqual(dns.queried, [], "a refused attempt makes no DNS lookups")
})

test("domains are stored in one normal form, and names DNS cannot hold are refused with the fix", async () => {
  const owner = await den.createOrg(await den.signUp("Normal form owner"), "Normal form workspace")
  const api = den.as(owner.owner, owner.orgId)
  const register = (domain: string) => api("POST", "/v1/sso/connections/saml", {
    issuer: `https://idp.example.test/saml/${den.stamp}/normal`, domain, entryPoint: "https://idp.example.test/saml2/sso", cert: "idp-test-signing-certificate",
  })

  const plain = domainOf("normal")
  const normalized = await register(` @${plain.toUpperCase()}. `)
  assert.equal(normalized.status, 201, summary(normalized))
  assert.deepEqual(field(normalized.body, "connection", "domains"), [plain])
  assert.equal(field(normalized.body, "connection", "domainVerificationDnsName"), `${field(normalized.body, "connection", "domainVerificationHost")}.${plain}`)

  const unicode = await register("bücher.example")
  assert.equal(unicode.status, 400, summary(unicode))
  assert.match(unicode.text, /Enter its ASCII form instead: xn--bcher-kva\.example/)

  const address = await register("https://example.com/login")
  assert.equal(address.status, 400, summary(address))
  assert.match(address.text, /Enter only the email domain/)

  const label = await register(`_openwork-sso-v1-0123456789abcdef01234567.${plain}`)
  assert.equal(label.status, 400, summary(label))

  const long = await register(`${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(30)}.example`)
  assert.equal(long.status, 400, summary(long))
  assert.match(long.text, /too long to verify/)
})
