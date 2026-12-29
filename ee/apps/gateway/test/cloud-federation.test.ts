import { bedrockEmail } from "../src/credentials/bedrock-email.js"
import { applyFederatedAttribution } from "../src/credentials/federated-attribution.js"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bedrockLease, googleLease, createFederationMinter } from "../src/credentials/cloud-federation.js"
import { AWS_EXTERNAL_ID_PATTERN, parseInferenceProviderSecret } from "@openwork/types/den/inference"

test("streaming Gemini, Claude and Bedrock calls carry the authenticated member", () => {
  const url = (path: string) => new URL(path, "https://example.test")
  const headers = new Headers()
  const labels = { team: "research", openwork_member: "caller-supplied" }
  const expected = { team: "research", openwork_member: "om_authenticated" }
  const gemini = { labels }
  assert.ok(applyFederatedAttribution("gcp_workload_identity", "om_authenticated", "google_vertex", url("/models/example:streamGenerateContent"), headers, gemini))
  assert.deepEqual(gemini.labels, expected)
  const bedrock = { requestMetadata: labels }
  assert.ok(applyFederatedAttribution("aws_assume_role", "om_authenticated", "bedrock", url("/model/example/converse-stream"), headers, bedrock))
  assert.deepEqual(bedrock.requestMetadata, expected)
  applyFederatedAttribution("gcp_workload_identity", "om_authenticated", "google_vertex_anthropic", url("/models/example:streamRawPredict"), headers, {})
  assert.deepEqual(JSON.parse(Buffer.from(headers.get("X-Vertex-AI-Labels")!, "base64").toString()), { openwork_member: "om_authenticated" })
})

const roleArn = "arn:aws:iam::123456789012:role/inference"
const organizationId = "org_01arzg3ndektsv4rrffq69g5fa"
const orgMembershipId = "om_01arzg3ndektsv4rrffq69g5fa"
const identity = { organizationId, orgMembershipId }
const externalId = "owx_0123456789abcdefghijklmnopqrstuv"
const target = { kind: "aws_assume_role" as const, roleArn, externalId }
const awsKeys = { accessKeyId: "example", sessionToken: "session", secretAccessKey: "secret" }
const credentials = { AccessKeyId: "example", SessionToken: "session", SecretAccessKey: "secret", Expiration: new Date(900_000) }

test("email requires an exact organization and role opt-in and an STS-compatible address", async () => {
  const pair = `${organizationId}=${roleArn}`
  let reads = 0
  const lookup = async () => { reads++; return "member+team@example.test" }
  for (const pairs of ["", "*", `other=${roleArn}`, `${pair}-other`, `${pair},other`]) {
    assert.equal(await bedrockEmail(identity, roleArn, pairs, lookup), undefined)
  }
  assert.equal(reads, 0)
  assert.equal(await bedrockEmail(identity, roleArn, `other; ${pair}`, lookup), "member+team@example.test")
  const limit = "a".repeat(51) + "@example.test"
  assert.equal(await bedrockEmail(identity, roleArn, pair, async () => limit), limit)
  for (const address of [undefined, `a${limit}`, "no-address", "a/b@example.test", "é@example.test"]) {
    assert.equal(await bedrockEmail(identity, roleArn, pair, async () => address), undefined)
  }
  assert.equal(await bedrockEmail(identity, roleArn, pair, async () => { throw new Error("unavailable") }), undefined)
})

test("changing or removing email cannot reuse an attributed AWS session", async () => {
  let address: string | undefined = "one@example.test"
  const names: Array<string | undefined> = []
  const mint = createFederationMinter({ now: () => 0, enabled: async () => true,
    vertex: async () => { throw new Error("unexpected") },
    bedrock: (role, id, member, _, email) => bedrockLease(role, id, member, async input => {
      if (input.ExternalId !== externalId) throw Object.assign(new Error("Denied"), { name: "AccessDenied" })
      names.push(input.RoleSessionName)
      assert.equal(input.SourceIdentity, orgMembershipId)
      assert.deepEqual(input.Tags, [{ Key: "OpenWorkMember", Value: orgMembershipId }, { Key: "OpenWorkOrganization", Value: organizationId }])
      return { Credentials: credentials, $metadata: {} }
    }, email),
  }, async () => address)
  for (address of ["one@example.test", "one@example.test", "two@example.test", undefined]) {
    const lease = await mint(target, identity)
    assert.ok(lease.kind === "aws_keys")
    assert.equal(lease.attributionEmail, address)
  }
  assert.deepEqual(names, ["one@example.test", "two@example.test", orgMembershipId])
})

test("Bedrock reserves attribution in bounded Converse metadata and InvokeModel headers only", () => {
  const email = "one@example.test"
  const url = (operation: string) => new URL(`https://example.test/model/example/${operation}`)
  const expected = { openwork_member: orgMembershipId, openwork_email: email }
  const header = "X-Amzn-Bedrock-Request-Metadata"
  for (const operation of ["converse", "converse-stream"]) {
    const custom = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`key${i}`, "value"]))
    const body = { requestMetadata: { ...custom, openwork_email: "spoof", openwork_member: "spoof" } }
    assert.ok(applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock", url(operation), new Headers(), body, email))
    assert.deepEqual(body.requestMetadata, { ...Object.fromEntries(Object.entries(custom).slice(0, 14)), ...expected })
    applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock", url(operation), new Headers(), body)
    assert.ok(!Object.hasOwn(body.requestMetadata, "openwork_email"))
  }
  for (const operation of ["invoke", "invoke-with-response-stream"]) {
    const headers = new Headers({ [header]: "spoof" })
    const body = { prompt: "hello" }
    assert.equal(applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock", url(operation), headers, body, email), false)
    assert.deepEqual(JSON.parse(headers.get(header)!), expected)
    assert.deepEqual(body, { prompt: "hello" })
    applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock", url(operation), headers, null)
    assert.deepEqual(JSON.parse(headers.get(header)!), { openwork_member: orgMembershipId })
  }
  const headers = new Headers()
  applyFederatedAttribution("aws_keys", orgMembershipId, "bedrock", url("invoke"), headers, {}, email)
  applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock_mantle", url("invoke"), headers, {}, email)
  applyFederatedAttribution("aws_assume_role", orgMembershipId, "bedrock", url("count-tokens"), headers, {}, email)
  assert.equal(headers.has(header), false)
})

test("Bedrock assumes the role with the provider's external ID and binds the member", async () => {
  const calls: Array<string | undefined> = []
  const lease = await bedrockLease(roleArn, externalId, identity, async input => {
    calls.push(input.ExternalId)
    if (input.ExternalId !== externalId) throw Object.assign(new Error("Denied"), { name: "AccessDenied" })
    assert.equal(input.RoleArn, roleArn)
    assert.equal(input.RoleSessionName, orgMembershipId)
    assert.equal(input.SourceIdentity, orgMembershipId)
    assert.deepEqual(input.Tags, [{ Key: "OpenWorkMember", Value: orgMembershipId }, { Key: "OpenWorkOrganization", Value: organizationId }])
    return { Credentials: credentials, $metadata: {} }
  })
  assert.equal(calls.length, 3)
  assert.equal(calls[0], undefined)
  assert.match(calls[1] ?? "", AWS_EXTERNAL_ID_PATTERN)
  assert.notEqual(calls[1], externalId)
  assert.notEqual(calls[1], organizationId)
  assert.equal(calls[2], externalId)
  assert.deepEqual(lease, { kind: "aws_keys", awsKeys, expires: 900_000 })
  await assert.rejects(bedrockLease(roleArn, externalId, identity, async () => ({ Credentials: credentials, $metadata: {} })), /external ID/)
})

test("concurrent calls coalesce by member, rotate at expiry and honor the kill switch with a warm cache", async () => {
  let calls = 0
  let enabled = true
  let now = 0
  const mint = createFederationMinter({ now: () => now, enabled: async () => enabled,
    vertex: async () => { throw new Error("unexpected") },
    bedrock: async () => { calls++; return { kind: "aws_keys", awsKeys, expires: now + 900_000 } },
  })
  await Promise.all([mint(target, identity), mint(target, identity)])
  assert.equal(calls, 1)
  await mint(target, { ...identity, orgMembershipId: "om_01arzg3ndektsv4rrffq69g5fb" })
  assert.equal(calls, 2)
  now = 900_000
  await mint(target, identity)
  assert.equal(calls, 3)
  enabled = false
  assert.equal((await mint(target, identity)).kind, "error")
})

test("Vertex exchanges the mounted JWT and requests a Vertex-only service account token", async t => {
  const dir = await mkdtemp(join(tmpdir(), "gateway-federation-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const email = "inference@sample.iam.gserviceaccount.com"
  const source = join(dir, "workload.jwt")
  const impersonation = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + email + ":generateAccessToken"
  const sts = "https://sts.googleapis.com/v1/token"
  await mkdir(join(dir, organizationId))
  await writeFile(source, "fixture-workload-jwt")
  await writeFile(join(dir, organizationId, email + ".json"), JSON.stringify({
    type: "external_account", audience: "//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/example/providers/example",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt", token_url: sts,
    service_account_impersonation_url: impersonation, credential_source: { file: source },
  }))
  const calls: string[] = []
  const lease = await googleLease(email, organizationId, "https://www.googleapis.com/auth/aiplatform", dir, async (url, init) => {
    const request = new Request(url, init)
    calls.push(request.url)
    if (request.url === sts) {
      const exchange = new URLSearchParams(await request.text())
      assert.equal(exchange.get("subject_token"), "fixture-workload-jwt")
      assert.equal(exchange.get("scope"), "https://www.googleapis.com/auth/iam")
      return Response.json({ access_token: "workload", token_type: "Bearer", expires_in: 3600 })
    }
    assert.equal(request.url, impersonation)
    assert.equal(request.headers.get("authorization"), "Bearer workload")
    assert.deepEqual((await request.json()).scope, ["https://www.googleapis.com/auth/aiplatform"])
    return Response.json({ accessToken: "vertex-access", expireTime: "2036-01-01T00:00:00Z" })
  })
  assert.deepEqual(calls, [sts, impersonation])
  assert.deepEqual(lease, { kind: "secret", secret: "vertex-access", expires: Date.parse("2036-01-01T00:00:00Z") })
})

test("Vertex reuses credentials only for the configured organization, service account and scope", async () => {
  const calls: string[] = []
  const mint = createFederationMinter({ now: () => 0, enabled: async () => true,
    bedrock: async () => { throw new Error("unexpected") },
    vertex: async (email, org, scope) => { calls.push(org + "/" + email + " " + scope); return { kind: "secret", secret: "access", expires: 900_000 } },
  })
  const serviceAccountEmail = "inference@sample.iam.gserviceaccount.com"
  const google = { kind: "gcp_workload_identity" as const, serviceAccountEmail }
  await mint(google, identity)
  await mint(google, identity)
  await mint(google, { ...identity, organizationId: "org_01arzg3ndektsv4rrffq69g5fb" })
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0], calls[1])
  assert.ok(calls[0].endsWith(" https://www.googleapis.com/auth/cloud-platform"))
  await mint(google, identity, "https://www.googleapis.com/auth/aiplatform")
  await mint(google, identity, "https://www.googleapis.com/auth/aiplatform")
  assert.equal(calls.length, 3)
  assert.ok(calls[2].endsWith(" https://www.googleapis.com/auth/aiplatform"))
  assert.throws(() => parseInferenceProviderSecret(google.kind, JSON.stringify({ serviceAccountEmail, credential_source: { file: "/etc/passwd" } })))
  assert.throws(() => parseInferenceProviderSecret(target.kind, JSON.stringify({ roleArn, ExternalId: "another-tenant" })))
})
