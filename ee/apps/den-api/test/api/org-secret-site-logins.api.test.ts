import assert from "node:assert/strict"
import { createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto"
import { after, test } from "node:test"
import { automationRunReceiptSchema } from "@openwork/types/automations"
import { personalAgentRunResponseSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const callbackToken = "fixture-runner-callback-token-at-least-thirty-two-characters"
const restoreCatalog = stubPublicModelCatalog()
const turns: { sessionId: string; messageId: string; token: string; model: string }[] = []
let holdRun = false
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: `fixture-session-${turns.length + 1}` }))
    return
  }
  const sessionId = decodeURIComponent(url.pathname.split("/")[3] ?? "")
  if (request.method === "PUT") {
    response.writeHead(201).end(JSON.stringify({ id: sessionId, profile: "agent_chat" }))
    return
  }
  if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    const chatToken = field(body, "credentials", "agentChatToken")
    const token = text(chatToken ?? field(body, "credentials", "mcpToken"), "turn token")
    turns.push({ sessionId, messageId: text(field(body, "messageId"), "message id"), token, model: text(field(body, "model"), "model") })
    response.writeHead(202).end(JSON.stringify(chatToken ? { state: "accepted", turn: { profile: "agent_chat" } } : { state: "queued" }))
    return
  }
  const turn = turns.find((entry) => entry.sessionId === sessionId)
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, status: holdRun ? "running" : "completed", model: turn.model, error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [],
    finalAssistantText: "Complete.",
    status: holdRun ? "running" : "idle",
  }))
})
const den = await bootDen({
  env: {
    ...gatewayFixtureEnv,
    DEN_DEPLOYMENT: "cloud",
    DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
    DEN_HEADLESS_RUNNER_URL: runner.url,
    DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
    DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callbackToken,
    DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "25",
  },
})
after(async () => {
  await runner.close()
  await den.close()
  restoreCatalog()
})

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme Corp")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priyaSession = await den.signUp("Priya Nair", "priya@acme.test")
const { orgId: otherOrgId, owner: priya } = await den.createOrg(priyaSession, "Acme Holdings")
const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, otherOrgId)
const personToken = await den.mintMcpToken(dana, orgId)
const otherToken = await den.mintMcpToken(priya, otherOrgId)
await grantGatewayModels(den, dana, orgId, [dana, sam])
for (const feature of ["personalAgents", "orgSecrets"]) assert.equal((await den.setFeature(orgId, feature, true)).status, 200)

const base = "/v1/org/secrets"
const siteLogins = "/v1/headless/site-logins"
const sessionId = "ses_fixture"
const host = "crm.acme.test"
const origin = `https://${host}`
const name = "crm-login"
const username = "marketing@acme.test"
const password = "fixture-password-not-real-1188"
const otherPassword = "fixture-password-not-real-2990"
const label = `${name}: password for ${username}`
const metadata = { name, username, version: 1, label }
const nothing = { sealed: null, logins: [], waiting: [] }
const recipient = generateKeyPairSync("x25519")
const { x: publicKey } = recipient.publicKey.export({ format: "jwk" })
assert.equal(typeof publicKey, "string")

const created = await asSam("POST", "/v1/personal-agents", { name: "Acme Bot", brief: "Open the CRM." })
assert.equal(created.status, 201, summary(created))
const agentId = text(field(created.body, "agent", "id"), "agent id")
const agentPath = `/v1/personal-agents/${agentId}`
const routine = await asSam("POST", `${agentPath}/routines`, { name: "Check CRM", instructions: "Open the CRM.", schedule: { kind: "daily", hour: 2, minute: 0, timezone: "UTC" } })
assert.equal(routine.status, 201, summary(routine))

async function heldRun(as: typeof asDana) {
  const before = turns.length
  holdRun = true
  const started = await as("POST", `${agentPath}/run`, {})
  assert.equal(started.status, 202, summary(started))
  const result = personalAgentRunResponseSchema.parse(started.body)
  const wait = async (running: boolean) => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const read = await as("GET", `${agentPath}/runs/${result.run.id}`)
      assert.equal(read.status, 200, summary(read))
      const receipt = automationRunReceiptSchema.parse(read.body)
      if (running ? receipt.run.status === "running" && turns[before] : receipt.run.finishedAt !== null) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error("The run did not reach the expected state")
  }
  await wait(true)
  const token = turns[before]?.token
  assert.ok(token, "the run was given a token")
  return {
    token,
    finish: async () => {
      holdRun = false
      await wait(false)
    },
  }
}

function open(sealed: string): unknown {
  const raw = Buffer.from(sealed, "base64url")
  assert.equal(raw[0], 1)
  const ephemeral = raw.subarray(1, 33)
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: ephemeral.toString("base64url") }, format: "jwk" })
  const shared = diffieHellman({ privateKey: recipient.privateKey, publicKey })
  const salt = Buffer.concat([ephemeral, Buffer.from(recipient.publicKey.export({ format: "jwk" }).x ?? "", "base64url")])
  const info = Buffer.from("openwork/site-login/v1")
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(hkdfSync("sha256", shared, salt, info, 32)), raw.subarray(33, 45))
  decipher.setAAD(info)
  decipher.setAuthTag(raw.subarray(45, 61))
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(61)), decipher.final()]).toString("utf8"))
}

function assertPrivate(value: string, ...additional: string[]) {
  for (const privateValue of [password, otherPassword, callbackToken, personToken, otherToken, ...additional]) {
    assert.equal(value.includes(privateValue), false, "a private value was exposed")
  }
}

async function callback(path: string, token: string | null, body: Record<string, unknown>) {
  const response = await den.request(token, "POST", `${siteLogins}/${path}`, { body })
  assertPrivate(response.text)
  return response
}

const releaseBody = { sessionId, origin, publicKey }
const listed = (mcpToken: string) => callback("list", callbackToken, { mcpToken })
const release = (mcpToken: string, options: Record<string, unknown> = {}) => callback("release", callbackToken, { mcpToken, ...releaseBody, ...options })

async function storeLogin(as: typeof asDana, loginName: string, targetHost = host, value = password) {
  const response = await as("POST", base, { name: loginName, secretType: "web_login", targetHost, loginUsername: username, executionBoundary: "desktop_allowed", secretValue: value })
  assertPrivate(response.text)
  assert.equal(response.status, 201)
  return text(field(response.body, "secret", "id"), "secret id")
}

const secretId = await storeLogin(asDana, name)
const secretPath = `${base}/${name}`

function assertEmpty(response: Awaited<ReturnType<typeof release>>) {
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, nothing)
}

function assertReleased(response: Awaited<ReturnType<typeof release>>, start: number) {
  assert.equal(response.status, 200)
  assert.deepEqual(field(response.body, "logins"), [metadata])
  assert.deepEqual(field(response.body, "waiting"), [])
  const sealed = text(field(response.body, "sealed"), "sealed login")
  assert.match(sealed, /^[A-Za-z0-9_-]+$/)
  const opened = open(sealed)
  const expiresAt = field(opened, "expiresAt")
  assert.equal(typeof expiresAt === "number" && expiresAt >= start + 120_000 && expiresAt <= Date.now() + 120_000, true)
  assert.equal(JSON.stringify(opened) === JSON.stringify({ v: 1, sessionId, origin, expiresAt, logins: [{ ...metadata, value: password }] }), true, "sealed payload did not match")
  return sealed
}

async function activity() {
  const response = await asDana("GET", `/v1/org/secret-activity?secret=${secretId}&limit=50`)
  assertPrivate(response.text)
  assert.equal(response.status, 200)
  return list(field(response.body, "activity"))
}

test("both callbacks require runner credentials and a valid write MCP token in an enabled organization", async () => {
  const scoped = await asDana("POST", "/v1/mcp/token", { scopes: ["mcp:read"] })
  assert.equal(scoped.status, 200)
  const readOnly = text(field(scoped.body, "token"), "read-only token")
  for (const [path, options] of [["list", {}], ["release", releaseBody]] as const) {
    const missing = await callback(path, null, { mcpToken: personToken, ...options })
    const wrong = await callback(path, "not-the-callback-token", { mcpToken: personToken, ...options })
    for (const response of [missing, wrong]) {
      assert.equal(response.status, 401)
      assert.deepEqual(response.body, { error: "unauthorized" })
    }
    for (const mcpToken of [undefined, "invalid-mcp-token", "invalid\nheader"]) {
      const invalid = await callback(path, callbackToken, { mcpToken, ...options })
      assert.equal(invalid.status, 403)
      assert.deepEqual(invalid.body, { error: "token_invalid" })
    }
    const disabled = await callback(path, callbackToken, { mcpToken: otherToken, ...options })
    assert.equal(disabled.status, 404)
    assert.deepEqual(disabled.body, { error: "feature_disabled" })
    const read = await callback(path, callbackToken, { mcpToken: readOnly, ...options })
    assertPrivate(read.text, readOnly)
    assert.equal(read.status, 403)
    assert.deepEqual(read.body, { error: "read_only" })
  }
})

test("a person needs an allow rule and the only password in the result is inside the sealed payload", async () => {
  assert.equal((await asDana("POST", `${secretPath}/blind-use`, { memberIds: [dana.memberId] })).status, 200)
  const expected = { name, origin, username, version: 1 }
  const before = await listed(personToken)
  assert.equal(before.status, 200)
  assert.deepEqual(before.body, { logins: [{ ...expected, usable: false }] })
  assert.deepEqual(await activity(), [])
  const waiting = await release(personToken)
  assert.equal(waiting.status, 200)
  assert.deepEqual(waiting.body, { ...nothing, waiting: [{ name }] })
  const entries = await activity()
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.outcome, "approval_required")
  assert.equal(entries[0]?.surface, "cloud")
  assert.equal(entries[0]?.target, origin)
  assert.equal(field(entries[0], "member", "id"), dana.memberId)
  assert.equal((await asDana("PUT", `/v1/org/my-secrets/${name}/rule`, { rule: "allow" })).status, 200)
  const after = await listed(personToken)
  assert.equal(after.status, 200)
  assert.deepEqual(after.body, { logins: [{ ...expected, usable: true }] })
  const started = Date.now()
  const response = await release(personToken, { origin: "HTTPS://CRM.ACME.TEST/" })
  const sealed = assertReleased(response, started)
  assert.equal(response.headers.get("cache-control"), "no-store")
  const audit = await den.auditStorageText()
  assert.ok(audit.includes("headless.site_logins.list.served"))
  assert.ok(audit.includes("headless.site_logins.release.served"))
  assertPrivate(audit, sealed)
})

test("an agent can use its own grant independently of its owner, but still respects ask, block and revocation", async () => {
  const samToken = await den.mintMcpToken(sam, orgId)
  assert.deepEqual((await listed(samToken)).body, { logins: [] })
  const run = await heldRun(asSam)
  try {
    assert.deepEqual((await listed(run.token)).body, { logins: [] })
    assertEmpty(await release(run.token))
    assert.equal((await asDana("POST", `${secretPath}/blind-use`, { agentIds: [agentId] })).status, 200)
    assert.deepEqual((await listed(run.token)).body, { logins: [{ name, origin, username, version: 1, usable: true }] })
    const started = Date.now()
    const released = await release(run.token)
    assertPrivate(released.text, run.token)
    assertReleased(released, started)
    assert.deepEqual((await listed(samToken)).body, { logins: [] })
    assertEmpty(await release(samToken))

    assert.equal((await asDana("PUT", `${secretPath}/rules`, { subjectKind: "organization", subjectId: "everyone", rule: "ask" })).status, 200)
    assert.deepEqual((await listed(run.token)).body, { logins: [{ name, origin, username, version: 1, usable: false }] })
    const waiting = await release(run.token)
    assert.equal(waiting.status, 200)
    assert.deepEqual(waiting.body, { ...nothing, waiting: [{ name }] })
    assert.equal((await asDana("DELETE", `${secretPath}/rules/organization/everyone`)).status, 200)

    assert.equal((await asDana("PUT", `${secretPath}/rules`, { subjectKind: "member", subjectId: sam.memberId, rule: "block" })).status, 200)
    assert.deepEqual((await listed(run.token)).body, { logins: [] })
    assertEmpty(await release(run.token))
    assert.equal((await asDana("DELETE", `${secretPath}/rules/member/${sam.memberId}`)).status, 200)

    assert.equal((await asDana("POST", `${secretPath}/blind-use`, { everyone: true })).status, 200)
    assert.equal((await asDana("PUT", `${secretPath}/rules`, { subjectKind: "organization", subjectId: "everyone", rule: "allow" })).status, 200)
    assert.equal((await asDana("POST", `${secretPath}/blind-use/revoke`, { agentIds: [agentId] })).status, 200)
    assertEmpty(await release(run.token))
    assert.deepEqual((await listed(run.token)).body, { logins: [] })
    assert.deepEqual((await listed(samToken)).body, { logins: [{ name, origin, username, version: 1, usable: true }] })
    assert.equal((await asDana("DELETE", `${secretPath}/rules/organization/everyone`)).status, 200)
    assert.equal((await asDana("POST", `${secretPath}/blind-use/revoke`, { everyone: true })).status, 200)
  } finally {
    await run.finish()
  }
  const entries = (await activity()).filter((entry) => field(entry, "agent", "id") === agentId)
  assert.equal(entries.length, 5)
  assert.deepEqual(entries.map((entry) => entry.outcome).sort(), ["approval_required", "blocked", "not_allowed", "not_allowed", "released"])
  for (const entry of entries) assert.equal(field(entry, "member", "id"), sam.memberId)
  for (const response of [await listed(run.token), await release(run.token)]) {
    assert.equal(response.status, 403)
    assert.deepEqual(response.body, { error: "agent_unavailable" })
  }
  assertPrivate(await den.auditStorageText(), run.token, samToken)
})

test("a standing chat token uses the active turn's agent grant", async () => {
  assert.equal((await asDana("POST", `${secretPath}/blind-use`, { agentIds: [agentId] })).status, 200)
  holdRun = true
  const before = turns.length
  const chatPath = `${agentPath}/standing-chat`
  try {
    const sent = await asSam("POST", chatPath, { clientMessageId: "chat-fixture", message: "Open the CRM." })
    assert.equal(sent.status, 202, summary(sent))
    const token = turns[before]?.token
    assert.ok(token, "the standing chat turn had a token")
    assert.deepEqual((await listed(token)).body, { logins: [{ name, origin, username, version: 1, usable: true }] })
    const started = Date.now()
    const response = await release(token)
    const sealed = assertReleased(response, started)
    assertPrivate(await den.auditStorageText(), token, sealed)
  } finally {
    holdRun = false
    assert.equal((await asSam("GET", chatPath)).status, 200)
    assert.equal((await asDana("POST", `${secretPath}/blind-use/revoke`, { agentIds: [agentId] })).status, 200)
  }
})

test("release requires a valid guest key and an exact HTTPS origin, and never includes API keys", async () => {
  const apiKey = "fixture-api-key-not-real-456"
  const stored = await asDana("POST", base, { name: "crm-api", secretType: "http_header", targetHost: host, secretValue: apiKey })
  assert.equal(stored.status, 201)
  assertPrivate(stored.text, apiKey)
  assert.equal((await asDana("POST", `${base}/crm-api/blind-use`, { memberIds: [dana.memberId] })).status, 200)
  assert.equal((await asDana("PUT", "/v1/org/my-secrets/crm-api/rule", { rule: "allow" })).status, 200)
  await storeLogin(asDana, "other-host-login", "other.acme.test")
  assert.equal((await asDana("POST", `${base}/other-host-login/blind-use`, { memberIds: [dana.memberId] })).status, 200)
  assert.equal((await asDana("PUT", "/v1/org/my-secrets/other-host-login/rule", { rule: "allow" })).status, 200)
  assertEmpty(await release(personToken, { origin: "https://collector.attacker.test" }))
  for (const origin of ["http://crm.acme.test", "https://crm.acme.test:8443", "https://crm.acme.test:443", "https://crm.acme.test/abc", "https://crm.acme.test/?", "https://crm.acme.test#", "https://user:pwd@crm.acme.test"]) {
    const invalid = await release(personToken, { origin })
    assert.equal(invalid.status, 400)
    assert.deepEqual(invalid.body, { error: "invalid_request" })
  }
  for (const publicKey of ["bad-key", Buffer.alloc(31).toString("base64url"), Buffer.alloc(32).toString("base64url"), `${releaseBody.publicKey}=`]) {
    const invalid = await release("invalid-mcp-token", { publicKey })
    assert.equal(invalid.status, 400)
    assert.deepEqual(invalid.body, { error: "invalid_request" })
  }
  const started = Date.now()
  const response = await release(personToken)
  assertReleased(response, started)
  assertPrivate(response.text, apiKey)
  assert.equal(list(field((await listed(personToken)).body, "logins")).some((entry) => entry.name === "crm-api"), false)
})

test("both callbacks stay within the organization in the MCP token", async () => {
  assert.equal((await den.setFeature(otherOrgId, "orgSecrets", true)).status, 200)
  assert.deepEqual((await listed(otherToken)).body, { logins: [] })
  assertEmpty(await release(otherToken))
  await storeLogin(asPriya, "other-org-login", host, otherPassword)
  assert.equal((await asPriya("POST", `${base}/other-org-login/blind-use`, { memberIds: [priya.memberId] })).status, 200)
  assert.equal((await asPriya("PUT", "/v1/org/my-secrets/other-org-login/rule", { rule: "allow" })).status, 200)
  const own = await listed(otherToken)
  assert.equal(own.status, 200)
  assert.deepEqual(own.body, { logins: [{ name: "other-org-login", origin, username, version: 1, usable: true }] })
  const listedForDana = await listed(personToken)
  assert.equal(list(field(listedForDana.body, "logins")).some((entry) => entry.name === "other-org-login"), false)
  const started = Date.now()
  assertReleased(await release(personToken), started)
  const released = await release(otherToken)
  assert.equal(released.status, 200)
  assert.equal(list(field(released.body, "logins")).length, 1)
  const payload = open(text(field(released.body, "sealed"), "sealed other login"))
  const [otherLogin] = list(field(payload, "logins"))
  assert.equal(otherLogin?.name, "other-org-login")
  assert.equal(otherLogin?.value === otherPassword, true)
})

test("a password the browser cannot hold is not released, and the refusal is recorded", async () => {
  await storeLogin(asPriya, "short-login", "portal.acme.test", "pw12")
  assert.equal((await asPriya("POST", `${base}/short-login/blind-use`, { memberIds: [priya.memberId] })).status, 200)
  assert.equal((await asPriya("PUT", "/v1/org/my-secrets/short-login/rule", { rule: "allow" })).status, 200)
  assertEmpty(await release(otherToken, { origin: "https://portal.acme.test" }))
  const log = await asPriya("GET", "/v1/org/secret-activity?limit=5")
  assert.equal(log.status, 200)
  const [latest] = list(field(log.body, "activity"))
  assert.equal(latest?.outcome, "failed")
  assert.equal(latest?.target, "https://portal.acme.test")
})
