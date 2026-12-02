import assert from "node:assert/strict"
import * as crypto from "node:crypto"
import { Buffer } from "node:buffer"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ExternalMcpConnectionTable, OrgSecretGrantTable, OrgSecretTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({
  env: {
    DEN_DEPLOYMENT: "cloud",
    DEN_AUDIT_CAPTURE_ENABLED: "true",
    DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
  },
})
after(() => den.close())

const { db } = await import("../../src/db.js")
const {
  resolveMcpConnectionOrgSecretHeaders,
  setSecretHttpFetchForTest,
  setSecretKeyRingForTest,
} = await import("../../src/secrets/service.js")

const { orgId, owner: dana } = await den.createOrg(
  await den.signUp("Dana Reyes", "dana-secrets@acme.test"),
  "Acme Secrets Fixture",
)
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const kim = await den.newMember(dana, orgId, "Kim Park")

const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)
const asKim = den.as(kim, orgId)

const northstar = await den.createOrg(
  await den.signUp("Noor Haddad", "noor-secrets@northstar.test"),
  "Northstar Secrets Fixture",
)
const asNoor = den.as(northstar.owner, northstar.orgId)

const opsTeam = await den.createTeam(dana, orgId, "Ops", [dana.memberId, sam.memberId])
const dataTeam = await den.createTeam(dana, orgId, "Data", [sam.memberId, priya.memberId])
const designTeam = await den.createTeam(dana, orgId, "Design", [kim.memberId])

const base = "/v1/org/secrets"
const feature = "orgSecrets"

const { privateKey: edPriv, publicKey: edPub } = crypto.generateKeyPairSync("ed25519")
const sshPem = edPriv.export({ format: "pem", type: "pkcs8" }).toString()

const mcpConnId = createDenTypeId("externalMcpConnection")
await db.insert(ExternalMcpConnectionTable).values({
  id: mcpConnId,
  organizationId: normalizeDenTypeId("organization", orgId),
  createdByOrgMembershipId: normalizeDenTypeId("member", dana.memberId),
  name: "Linear Staging",
  url: "https://mcp.linear.acme.test/mcp",
  kind: "external_mcp",
  authType: "none",
  credentialMode: "shared",
  status: "active",
})

assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
const deployBotRes = await asDana("POST", "/v1/personal-agents", { name: "Deploy Bot", brief: "Deploy releases." })
assert.equal(deployBotRes.status, 201, summary(deployBotRes))
const deployBotId = normalizeDenTypeId("personalAgent", String(field(deployBotRes.body, "agent", "id")))

const unassignedBotRes = await asDana("POST", "/v1/personal-agents", { name: "Accounting Bot", brief: "Close books." })
assert.equal(unassignedBotRes.status, 201, summary(unassignedBotRes))
const unassignedBotId = normalizeDenTypeId("personalAgent", String(field(unassignedBotRes.body, "agent", "id")))

const TOP_SECRET_TOKEN = "infisical_st_live_top_secret_value_998877"
const MCP_HEADER_SECRET = "mcp_linear_secret_header_value_554433"

let sshSecretId = ""
let httpSecretId = ""
let mcpSecretId = ""

test("while orgSecrets is off, all secret routes answer 404 feature_disabled and MCP header resolution is a no-op", async () => {
  const res = await asDana("GET", base)
  assert.equal(res.status, 404, summary(res))
  assert.equal(field(res.body, "error"), "feature_disabled")
  assert.equal(field(res.body, "feature"), feature)

  const created = await asDana("POST", base, {
    name: "blocked-while-off",
    secretType: "http_header",
    targetHost: "api.acme.test",
    secretValue: TOP_SECRET_TOKEN,
  })
  assert.equal(created.status, 404)

  const mcpHeaders = await resolveMcpConnectionOrgSecretHeaders({
    organizationId: normalizeDenTypeId("organization", orgId),
    connectionId: mcpConnId,
    memberId: normalizeDenTypeId("member", sam.memberId),
  })
  assert.deepEqual(mcpHeaders, [])

  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal((await den.setFeature(northstar.orgId, feature, true)).status, 200)
})

test("non-admins cannot manage secrets, and API keys are refused with secure_entry_required on secretValue", async () => {
  const denied = await asSam("POST", base, {
    name: "sam-attempt",
    secretType: "http_header",
    targetHost: "api.acme.test",
    secretValue: TOP_SECRET_TOKEN,
  })
  assert.equal(denied.status, 403, summary(denied))

  const keyCreated = await asDana("POST", "/v1/api-keys", { name: "CI Script Key" })
  assert.equal(keyCreated.status, 201, summary(keyCreated))
  const rawApiKey = String(field(keyCreated.body, "key"))

  const machineWrite = await den.request(null, "POST", base, {
    orgId,
    headers: { "x-api-key": rawApiKey },
    body: {
      name: "machine-attempt",
      secretType: "http_header",
      targetHost: "api.acme.test",
      secretValue: TOP_SECRET_TOKEN,
    },
  })
  assert.equal(machineWrite.status, 400, summary(machineWrite))
  assert.equal(field(machineWrite.body, "error"), "secure_entry_required")
})

test("target locking refuses wildcards, IP literals, localhost, shells, and desktop_allowed on mcp_header", async () => {
  const badTargets = [
    { name: "wild", secretType: "http_header", targetHost: "*.acme.test", secretValue: TOP_SECRET_TOKEN },
    { name: "ip-host", secretType: "http_header", targetHost: "127.0.0.1", secretValue: TOP_SECRET_TOKEN },
    { name: "local-host", secretType: "ssh_key", targetHost: "localhost", secretValue: sshPem },
    { name: "shell-cmd", secretType: "cli_env", targetCommand: "bash", secretValue: TOP_SECRET_TOKEN },
    { name: "curl-cmd", secretType: "cli_env", targetCommand: "curl", secretValue: TOP_SECRET_TOKEN },
    { name: "bad-env", secretType: "cli_env", targetCommand: "psql", envName: "HTTPS_PROXY", secretValue: TOP_SECRET_TOKEN },
    {
      name: "mcp-desktop",
      secretType: "mcp_header",
      executionBoundary: "desktop_allowed",
      targetConnectionId: mcpConnId,
      secretValue: MCP_HEADER_SECRET,
    },
  ]
  for (const body of badTargets) {
    const res = await asDana("POST", base, body)
    assert.equal(res.status, 400, `${body.name}: ${summary(res)}`)
  }
})

test("stores SSH, HTTP, and MCP secrets write-only, derives SSH public key, and signs SSH challenges in Cloud only for locked host", async () => {
  const createdSsh = await asDana("POST", base, {
    name: "bastion-ssh",
    secretType: "ssh_key",
    executionBoundary: "desktop_allowed",
    targetHost: "bastion.acme.test",
    secretValue: sshPem,
    allowBlindUse: { teamIds: [opsTeam], agentIds: [deployBotId] },
    defaultRule: "ask",
  })
  assert.equal(createdSsh.status, 201, summary(createdSsh))
  sshSecretId = String(field(createdSsh.body, "secret", "id"))
  assert.match(String(field(createdSsh.body, "secret", "sshPublicKey")), /^ssh-ed25519 AAAA/)
  assert.match(String(field(createdSsh.body, "secret", "sshFingerprint")), /^SHA256:/)
  assert.equal(JSON.stringify(createdSsh.body).includes("BEGIN PRIVATE KEY"), false, "private key never returned")

  const challenge = Buffer.from("ssh-handshake-session-hash-for-acme", "utf8")

  const needsApproval = await asSam("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "bastion.acme.test",
    challengeBase64: challenge.toString("base64"),
  })
  assert.equal(needsApproval.status, 403)
  assert.equal(field(needsApproval.body, "error"), "approval_required")

  const wrongHost = await asSam("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "fake-server.attacker.test",
    challengeBase64: challenge.toString("base64"),
    approval: "once",
  })
  assert.equal(wrongHost.status, 403, "refuses signing for any host other than locked targetHost")

  const signed = await asSam("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "bastion.acme.test",
    challengeBase64: challenge.toString("base64"),
    agentId: deployBotId,
    approval: "once",
  })
  assert.equal(signed.status, 200, summary(signed))
  const sigBytes = Buffer.from(String(field(signed.body, "signatureBase64")), "base64")
  assert.equal(crypto.verify(null, new Uint8Array(challenge), edPub, new Uint8Array(sigBytes)), true)

  const kimViaBot = await asKim("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "bastion.acme.test",
    challengeBase64: challenge.toString("base64"),
    agentId: deployBotId,
    approval: "once",
  })
  assert.equal(kimViaBot.status, 403, "Kim (Design) ∩ Deploy Bot is denied because Kim lacks Ops blind-use")

  const samViaUnassignedBot = await asSam("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "bastion.acme.test",
    challengeBase64: challenge.toString("base64"),
    agentId: unassignedBotId,
    approval: "once",
  })
  assert.equal(samViaUnassignedBot.status, 403, "Sam ∩ Accounting Bot is denied because Accounting Bot lacks blind-use")
})

test("enforces cloud_only boundary, brokers HTTPS requests to locked host, scrubs leaked output, and blocks tampered DB AAD", async () => {
  const createdHttp = await asDana("POST", base, {
    name: "infisical-staging",
    secretType: "http_header",
    executionBoundary: "cloud_only",
    targetHost: "app.infisical.test",
    headerName: "Authorization",
    secretValue: TOP_SECRET_TOKEN,
    allowBlindUse: { teamIds: [dataTeam] },
    defaultRule: "allow",
  })
  assert.equal(createdHttp.status, 201, summary(createdHttp))
  httpSecretId = String(field(createdHttp.body, "secret", "id"))

  const desktopBlocked = await asSam("POST", `${base}/${httpSecretId}/http-request`, {
    url: "https://app.infisical.test/api/v3/secrets",
    method: "GET",
    surface: "desktop",
  })
  assert.equal(desktopBlocked.status, 403)
  assert.equal(field(desktopBlocked.body, "error"), "cloud_only_boundary")

  let observedAuthHeader = ""
  setSecretHttpFetchForTest(async (_url, init) => {
    const h = new Headers(init?.headers)
    observedAuthHeader = h.get("authorization") ?? ""
    return new Response(`ok echo=${TOP_SECRET_TOKEN}`, {
      status: 200,
      headers: { "content-type": "text/plain", "set-cookie": "should-be-stripped=1" },
    })
  })

  try {
    const wrongUrl = await asSam("POST", `${base}/${httpSecretId}/http-request`, {
      url: "https://my-ngrok.attacker.test/steal",
      method: "POST",
      surface: "cloud",
    })
    assert.equal(wrongUrl.status, 403, "cannot point secret at fake server")

    const brokered = await asSam("POST", `${base}/${httpSecretId}/http-request`, {
      url: "https://app.infisical.test/api/v3/secrets",
      method: "GET",
      surface: "cloud",
    })
    assert.equal(brokered.status, 200, summary(brokered))
    assert.equal(observedAuthHeader, `Bearer ${TOP_SECRET_TOKEN}`)
    assert.equal(field(brokered.body, "body"), "ok echo=[secret]", "secret echoed by upstream is scrubbed")
    assert.equal(field(brokered.body, "headers", "set-cookie"), undefined, "unsafe response headers stripped")

    await db
      .update(OrgSecretTable)
      .set({ target_host: "tampered.attacker.test" })
      .where(eq(OrgSecretTable.id, normalizeDenTypeId("orgSecret", httpSecretId)))

    const tamperedRes = await asSam("POST", `${base}/${httpSecretId}/http-request`, {
      url: "https://tampered.attacker.test/api/v3/secrets",
      method: "GET",
      surface: "cloud",
    })
    assert.equal(tamperedRes.status, 409, summary(tamperedRes))
    assert.equal(field(tamperedRes.body, "error"), "secret_integrity_failed")

    await db
      .update(OrgSecretTable)
      .set({ target_host: "app.infisical.test" })
      .where(eq(OrgSecretTable.id, normalizeDenTypeId("orgSecret", httpSecretId)))
  } finally {
    setSecretHttpFetchForTest(null)
  }
})

test("supports asymmetric RSA-OAEP write-only public key so a server without the broker private key cannot decrypt", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
  const pubPem = publicKey.export({ format: "pem", type: "spki" }).toString()
  const privPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString()

  setSecretKeyRingForTest({ brokerPublicKeyPem: pubPem })
  try {
    const createdMcp = await asDana("POST", base, {
      name: "linear-mcp-key",
      secretType: "mcp_header",
      targetConnectionId: mcpConnId,
      headerName: "X-Linear-Secret",
      headerPrefix: "",
      secretValue: MCP_HEADER_SECRET,
      allowBlindUse: { everyone: true },
      defaultRule: "allow",
    })
    assert.equal(createdMcp.status, 201, summary(createdMcp))
    mcpSecretId = String(field(createdMcp.body, "secret", "id"))
    assert.equal(field(createdMcp.body, "secret", "keyProvider"), "rsa_oaep_v1")

    const withoutPrivKey = await resolveMcpConnectionOrgSecretHeaders({
      organizationId: normalizeDenTypeId("organization", orgId),
      connectionId: mcpConnId,
      memberId: normalizeDenTypeId("member", sam.memberId),
    })
    assert.deepEqual(withoutPrivKey, [], "cannot decrypt when only write-only public key is present")

    setSecretKeyRingForTest({ brokerPublicKeyPem: pubPem, brokerPrivateKeyPem: privPem })
    const withPrivKey = await resolveMcpConnectionOrgSecretHeaders({
      organizationId: normalizeDenTypeId("organization", orgId),
      connectionId: mcpConnId,
      memberId: normalizeDenTypeId("member", sam.memberId),
    })
    assert.deepEqual(withPrivKey, [{ name: "X-Linear-Secret", value: MCP_HEADER_SECRET }])
  } finally {
    setSecretKeyRingForTest(null)
  }
})

test("cross-tenant isolation, block rules, team deletion cleanup, and zero secret values in audit storage", async () => {
  assert.equal((await asNoor("GET", `${base}/${sshSecretId}`)).status, 404)
  assert.equal((await asNoor("DELETE", `${base}/${sshSecretId}`)).status, 404)

  const blocked = await asDana("PUT", `${base}/${sshSecretId}/rules`, {
    subjectKind: "organization",
    subjectId: "everyone",
    rule: "block",
  })
  assert.equal(blocked.status, 200, summary(blocked))

  const afterBlock = await asSam("POST", `${base}/${sshSecretId}/sign-ssh`, {
    host: "bastion.acme.test",
    challengeBase64: Buffer.from("test").toString("base64"),
    approval: "once",
  })
  assert.equal(afterBlock.status, 403, "organization block overrides everything")

  await asDana("POST", `${base}/${sshSecretId}/blind-use`, { teamIds: [designTeam] })
  assert.equal((await asDana("DELETE", `/v1/teams/${designTeam}`)).status, 204)
  const remainingTeamGrants = await db.$primary
    .select({ teamId: OrgSecretGrantTable.team_id })
    .from(OrgSecretGrantTable)
    .where(eq(OrgSecretGrantTable.secret_id, normalizeDenTypeId("orgSecret", sshSecretId)))
  assert.equal(
    remainingTeamGrants.some((g) => g.teamId === designTeam),
    false,
    "deleting a team removes its blind-use secret grants",
  )

  const auditText = await den.auditStorageText()
  assert.ok(auditText.includes("secret.create"), "audit records secret creation")
  assert.ok(auditText.includes("secret.ssh_sign"), "audit records SSH signature")
  assert.equal(auditText.includes(TOP_SECRET_TOKEN), false, "audit never stores plaintext token")
  assert.equal(auditText.includes(MCP_HEADER_SECRET), false, "audit never stores MCP secret")
  assert.equal(auditText.includes("BEGIN PRIVATE KEY"), false, "audit never stores SSH private key")

  assert.equal((await asDana("DELETE", `${base}/${mcpSecretId}`)).status, 200)
})
