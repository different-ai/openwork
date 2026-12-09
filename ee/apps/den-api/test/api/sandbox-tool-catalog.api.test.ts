import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ExternalMcpConnectionTable, SandboxOrganizationTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { toolPermissionsSchema } from "@openwork/types/den/tool-permissions"
import { sandboxToolCatalog } from "../../src/sandbox-tool-catalog.js"
import { bootDen, field, isRecord, list, startFakeHttpServer, startFakeOAuthMcpServer, summary, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_SANDBOX_GATEWAY_API_KEY: "", OPENROUTER_MANAGEMENT_API_KEY: "" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { sandboxConnectorUrls } = await import("../../src/sandbox-organizations.js")
const connectionsPath = "/v1/mcp-connections"
const jiraKey = "sandbox-jira"
const samplePath = "/workplace/jira/mcp"
let issuer: Awaited<ReturnType<typeof startFakeOAuthMcpServer>>
const workplaceRequests: string[] = []
const workplace = await startFakeHttpServer(async (request, raw, response) => {
  const path = request.url ?? "/"
  workplaceRequests.push(path)
  if (path === "/workplace/_workshop/microsoft/clients" && request.method === "POST") {
    response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({
      client_id: "sandbox-catalog-fixture", client_secret: "synthetic-client-secret", tenant_id: "00000000-0000-4000-8000-000000000001",
    }))
    return
  }
  if (path === "/workplace/_workshop/slack/apps" && request.method === "POST") {
    response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({
      team_id: "TFIXTURE", app_id: "AFIXTURE", bot_user_id: "UFIXTURE", bot_token: "xoxb-open-workplace-synthetic", signing_secret: "synthetic-signing-secret",
    }))
    return
  }
  // Mount the harness fake MCP server at the exact sandbox sample URL.
  if (path !== samplePath && !path.startsWith("/.well-known/")) {
    response.writeHead(404).end()
    return
  }
  const headers = new Headers()
  for (const name of ["accept", "authorization", "content-type", "mcp-protocol-version", "mcp-session-id"]) {
    const value = request.headers[name]
    if (typeof value === "string") headers.set(name, value)
  }
  const target = new URL(path === samplePath ? "/mcp" : path, issuer.url)
  const answer = await fetch(target, { method: request.method, headers, body: raw || undefined, redirect: "error" })
  for (const name of ["content-type", "www-authenticate", "mcp-session-id"]) {
    const value = answer.headers.get(name)
    if (value !== null) response.setHeader(name, value)
  }
  response.writeHead(answer.status).end(await answer.text())
})
after(() => workplace.close())
const baseUrl = `${workplace.url}/workplace/`
const jiraUrl = `${workplace.url}${samplePath}`
issuer = await startFakeOAuthMcpServer({ protectedResource: jiraUrl, responseIssuer: true })
after(() => issuer.close())

function expectStatus(call: Call, status: number) {
  assert.equal(call.status, status, summary(call))
  return call.body
}

function expectNotReady(call: Call) {
  const body = expectStatus(call, 409)
  assert.ok(isRecord(body))
  assert.deepEqual(Object.keys(body).sort(), ["connectionStatus", "error", "message"])
  assert.equal(body.error, "connection_not_ready")
  return body
}

function traffic() {
  return { workplace: workplaceRequests.length, issuer: issuer.requests.length, token: issuer.tokenRequests() }
}

type Caller = ReturnType<typeof den.as>
function tools(caller: Caller, id: string, query = "") {
  return caller("GET", `${connectionsPath}/${id}/tools${query}`)
}

const listWithFallback = (caller: Caller, id: string) => tools(caller, id, "?fallback=catalog")

function expectCatalog(call: Call, app: string) {
  const expected = sandboxToolCatalog(app)
  assert.ok(expected?.length, `static ${app} tools are defined`)
  const body = expectStatus(call, 200)
  assert.ok(isRecord(body))
  assert.equal(body.source, "catalog")
  assert.deepEqual(body.tools, expected.map(({ name, title, description, readOnly }) => ({
    name,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: readOnly },
  })))
  return body
}

async function saveConnection(caller: Caller, input: { externalKey?: string; url?: string; credentialMode?: "per_member" | "shared"; access?: { orgWide: boolean; memberIds?: string[] } } = {}) {
  const body = expectStatus(await caller("POST", connectionsPath, {
    name: "Sample Jira", url: jiraUrl, authType: "oauth", credentialMode: "per_member", access: { orgWide: true }, ...input,
  }), 200)
  assert.equal(field(body, "externalKey"), input.externalKey ?? null)
  assert.equal(field(body, "url"), input.url ?? jiraUrl)
  return text(field(body, "id"), "connection ID")
}

let fixture: Awaited<ReturnType<typeof setup>>
async function setup() {
  const session = await den.signUp("Sandbox Owner")
  const sandbox = async (name: string) => {
    const { orgId, owner } = await den.createOrg(session, name)
    const id = createDenTypeId("sandboxOrganization")
    await db.insert(SandboxOrganizationTable).values({
      id, organizationId: normalizeDenTypeId("organization", orgId),
      createdByUserId: normalizeDenTypeId("user", owner.userId), joinToken: id, connectorBaseUrl: baseUrl,
      memberLimit: 8, expiresAt: new Date(Date.now() + 86_400_000),
    })
    return { id, orgId, owner, call: den.as(owner, orgId) }
  }
  const primary = await sandbox("Sandbox Catalog")
  const sandboxAdmin = await den.newMember(primary.owner, primary.orgId, "Sandbox Admin", "admin")
  const member = await den.newMember(primary.owner, primary.orgId, "Sandbox Member")
  const outsideOrg = await den.createOrg(await den.signUp("Other Workspace Owner"), "Other Workspace")
  const admin = den.as(sandboxAdmin, primary.orgId)
  const outside = den.as(outsideOrg.owner, outsideOrg.orgId)
  const jira = sandboxConnectorUrls(baseUrl).find(({ key }) => key === "jira")
  assert.equal(jira?.url, jiraUrl)
  const id = await saveConnection(admin, { externalKey: jiraKey, url: jira?.url })
  const outsideId = await saveConnection(outside, { externalKey: jiraKey })
  return { sandbox, primary, admin, member, outside, outsideOrg, outsideId, id }
}
before(async () => { fixture = await setup() })

test("an unconnected admin still gets the original 409 sign-in prompt without opt-in", async () => {
  const { admin, id } = fixture
  const body = expectNotReady(await tools(admin, id))
  assert.equal(body.message, "Connect your account before using this MCP's tools.")
  assert.equal(field(body, "connectionStatus", "connectionId"), id)
  assert.equal(field(body, "connectionStatus", "state"), "needs_connection")
  assert.equal(field(body, "connectionStatus", "action", "type"), "connect")
})

test("opt-in returns only the static Jira tools in order and the live policy shape", async () => {
  const body = expectCatalog(await listWithFallback(fixture.admin, fixture.id), "jira")
  assert.deepEqual(Object.keys(body).sort(), ["policy", "source", "tools"])
  assert.deepEqual(body.policy, { allDisabled: false, disabledTools: [], updatedBy: null, updatedAt: null })
})

test("catalog fallback does not contact the MCP server or exchange a token", async () => {
  const before = traffic()
  expectCatalog(await listWithFallback(fixture.admin, fixture.id), "jira")
  assert.deepEqual(traffic(), before)
})

test("the same key and URL do not qualify in a non-sandbox organization", async () => {
  const { outside, outsideId } = fixture
  assert.deepEqual(expectNotReady(await listWithFallback(outside, outsideId)), expectNotReady(await tools(outside, outsideId)))
})

test("the sample key does not qualify with a different host, path, trailing slash, or query", async () => {
  const { call } = await fixture.sandbox("Sandbox URL Match")
  const id = await saveConnection(call, { externalKey: jiraKey })
  expectCatalog(await listWithFallback(call, id), "jira")
  const expected = expectNotReady(await tools(call, id))
  const before = traffic()
  const row = eq(ExternalMcpConnectionTable.id, normalizeDenTypeId("externalMcpConnection", id))
  const otherHost = new URL(jiraUrl)
  otherHost.hostname = "localhost"
  for (const url of [otherHost.href, `${issuer.url}${samplePath}`, `${workplace.url}/workplace/other/mcp`, `${jiraUrl}/`, `${jiraUrl}?extra=1`]) {
    await db.update(ExternalMcpConnectionTable).set({ url }).where(row)
    assert.deepEqual(expectNotReady(await listWithFallback(call, id)), expected, url)
  }
  assert.deepEqual(traffic(), before)
})

test("changing or clearing the sandbox base URL stops a previously verified catalog", async () => {
  const { call, id: sandboxId } = await fixture.sandbox("Sandbox Base Change")
  const id = await saveConnection(call, { externalKey: jiraKey })
  expectCatalog(await listWithFallback(call, id), "jira")
  const expected = expectNotReady(await tools(call, id))
  for (const connectorBaseUrl of [`${workplace.url}/different-workplace`, null]) {
    await db.update(SandboxOrganizationTable).set({ connectorBaseUrl }).where(eq(SandboxOrganizationTable.id, sandboxId))
    assert.deepEqual(expectNotReady(await listWithFallback(call, id)), expected)
  }
})

test("a sandbox base address with a query never verifies a connection, even one built from it", async () => {
  const { call, id: sandboxId } = await fixture.sandbox("Sandbox Malformed Base")
  const malformedBase = `${workplace.url}/workplace?demo=1`
  await db.update(SandboxOrganizationTable).set({ connectorBaseUrl: malformedBase }).where(eq(SandboxOrganizationTable.id, sandboxId))
  const built = sandboxConnectorUrls(malformedBase).find(({ key }) => key === "jira")
  assert.ok(built)
  const id = await saveConnection(call, { externalKey: jiraKey, url: built.url })
  expectNotReady(await listWithFallback(call, id))
})

test("an unknown sample key and a missing external key do not qualify", async () => {
  const { admin } = fixture
  for (const input of [{ externalKey: "sandbox-unknown", url: `${baseUrl}unknown/mcp` }, {}]) {
    const id = await saveConnection(admin, input)
    assert.deepEqual(expectNotReady(await listWithFallback(admin, id)), expectNotReady(await tools(admin, id)))
  }
})

test("another organization cannot discover the connection, and a nonmember cannot use its organization scope", async () => {
  const { outside, id, outsideOrg, primary } = fixture
  assert.deepEqual(expectStatus(await listWithFallback(outside, id), 404), expectStatus(await tools(outside, id), 404))
  const nonmember = den.as(outsideOrg.owner, primary.orgId)
  const denied = expectStatus(await tools(nonmember, id), 404)
  assert.deepEqual(denied, { error: "organization_not_found" })
  assert.deepEqual(expectStatus(await listWithFallback(nonmember, id), 404), denied)
})

test("an anonymous caller cannot list the catalog", async () => {
  const { primary, id } = fixture
  const path = `${connectionsPath}/${id}/tools`
  assert.deepEqual(
    expectStatus(await den.request(null, "GET", `${path}?fallback=catalog`, { orgId: primary.orgId }), 401),
    expectStatus(await den.request(null, "GET", path, { orgId: primary.orgId }), 401),
  )
})

test("a member with no view permission or connection grant is still refused", async () => {
  const { call, orgId, owner } = await fixture.sandbox("Sandbox Private Connection")
  const member = await den.newMember(owner, orgId, "Unassigned Member")
  const id = await saveConnection(call, { externalKey: jiraKey, access: { orgWide: false, memberIds: [owner.memberId] } })
  const asMember = den.as(member, orgId)
  expectCatalog(await listWithFallback(call, id), "jira")
  const baseline = expectStatus(await tools(asMember, id), 403)
  assert.equal(field(baseline, "error"), "forbidden")
  assert.deepEqual(expectStatus(await listWithFallback(asMember, id), 403), baseline)
})

test("an unconfigured shared credential cannot use the catalog", async () => {
  const { call } = await fixture.sandbox("Sandbox Shared Connection")
  const id = await saveConnection(call, { externalKey: jiraKey, credentialMode: "shared" })
  const baseline = expectNotReady(await tools(call, id))
  assert.equal(field(baseline, "connectionStatus", "state"), "needs_connection")
  assert.equal(field(baseline, "connectionStatus", "credentialMode"), "shared")
  assert.deepEqual(expectNotReady(await listWithFallback(call, id)), baseline)
})

test("the catalog cannot bypass a changed OAuth issuer review hold", async () => {
  const { call } = await fixture.sandbox("Sandbox Issuer Review")
  const id = await saveConnection(call, { externalKey: jiraKey })
  expectCatalog(await listWithFallback(call, id), "jira")
  await db.update(ExternalMcpConnectionTable).set({ oauthIssuerReviewRequiredAt: new Date() })
    .where(eq(ExternalMcpConnectionTable.id, normalizeDenTypeId("externalMcpConnection", id)))
  const before = traffic()
  const baseline = expectNotReady(await tools(call, id))
  assert.equal(field(baseline, "connectionStatus", "state"), "reauth_required")
  assert.equal(field(baseline, "connectionStatus", "actor"), "organization_admin")
  assert.deepEqual(expectNotReady(await listWithFallback(call, id)), baseline)
  assert.deepEqual(traffic(), before)
})

test("an unsupported fallback query value is invalid", async () => {
  expectStatus(await tools(fixture.admin, fixture.id, "?fallback=other"), 400)
})

test("live tools win for a connected owner without lending the catalog or credential to other members", async () => {
  const { primary, admin, member, id } = fixture
  const start = expectStatus(await primary.call("GET", `${connectionsPath}/${id}/connect/start`), 200)
  const authorizeUrl = new URL(text(field(start, "authorizeUrl"), "authorize URL"))
  assert.equal(authorizeUrl.origin, issuer.url)
  const authorization = await fetch(authorizeUrl, { redirect: "manual" })
  assert.equal(authorization.status, 302)
  const callback = new URL(text(authorization.headers.get("location"), "callback URL"))
  const beforeExchange = issuer.tokenRequests()
  expectStatus(await den.request(null, "GET", `${callback.pathname}${callback.search}`, { headers: { cookie: primary.owner.cookie } }), 200)
  assert.equal(issuer.tokenRequests(), beforeExchange + 1)

  const beforeLive = workplaceRequests.length
  const live = expectStatus(await listWithFallback(primary.call, id), 200)
  assert.ok(workplaceRequests.slice(beforeLive).includes(samplePath))
  const baseline = expectStatus(await tools(primary.call, id), 200)
  assert.deepEqual(baseline, {
    tools: [{ name: "read_notes", description: "Read notes", inputSchema: { type: "object", properties: {} } }],
    policy: { allDisabled: false, disabledTools: [], updatedBy: null, updatedAt: null },
  })
  assert.deepEqual(live, { ...baseline, source: "live" })

  const before = traffic()
  const asMember = den.as(member, primary.orgId)
  assert.deepEqual(expectCatalog(await listWithFallback(asMember, id), "jira").policy, baseline.policy)
  const catalog = expectCatalog(await listWithFallback(admin, id), "jira")
  assert.deepEqual(catalog.policy, baseline.policy)
  const refused = expectNotReady(await tools(admin, id))
  const name = text(list(catalog.tools)[0]?.name, "catalog tool name")
  assert.deepEqual(expectNotReady(await admin("POST", `${connectionsPath}/${id}/tools/call`, { toolName: name, arguments: {} })), refused)
  assert.deepEqual(traffic(), before)
})

test("a catalog tool cannot be executed before sign-in, even with the opt-in query", async () => {
  const { admin, id, outside, outsideId } = fixture
  const catalog = expectCatalog(await listWithFallback(admin, id), "jira")
  const toolName = text(list(catalog.tools)[0]?.name, "catalog tool name")
  const input = { toolName, arguments: {} }
  const before = traffic()
  const baseline = expectNotReady(await outside("POST", `${connectionsPath}/${outsideId}/tools/call`, input))
  const refused = expectNotReady(await admin("POST", `${connectionsPath}/${id}/tools/call`, input))
  assert.equal(refused.message, baseline.message)
  assert.equal(field(refused.connectionStatus, "state"), field(baseline.connectionStatus, "state"))
  assert.deepEqual(refused, expectNotReady(await tools(admin, id)))
  assert.deepEqual(expectNotReady(await admin("POST", `${connectionsPath}/${id}/tools/call?fallback=catalog`, input)), refused)
  assert.deepEqual(traffic(), before)
})

test("an admin can list the catalog and save and read an organization block rule before sign-in", async () => {
  const { primary, admin, id } = fixture
  expectStatus(await den.setFeature(primary.orgId, "toolPermissions", true), 200)
  const before = traffic()
  const catalog = expectCatalog(await listWithFallback(admin, id), "jira")
  const toolName = text(list(catalog.tools)[0]?.name, "catalog tool name")
  const path = "/v1/org/tool-permissions"
  expectStatus(await admin("PUT", `${path}/rule`, { subject: { kind: "organization" }, connectionId: id, toolName, rule: "block" }), 200)
  const result = toolPermissionsSchema.parse(expectStatus(await admin("GET", `${path}?connectionId=${id}`), 200))
  assert.equal(result.rules.length, 1)
  const [rule] = result.rules
  assert.equal(rule?.connectionId, id)
  assert.equal(rule?.toolName, toolName)
  assert.equal(rule?.rule, "block")
  assert.equal(rule?.subject.kind, "organization")
  assert.deepEqual(traffic(), before)
})

test("the admin sandbox creation endpoint provisions verified catalogs for Jira, Confluence and Slack", async () => {
  const created = expectStatus(await den.asPlatformAdmin("POST", "/v1/admin/sandbox-orgs", {
    name: "Provisioned Sandbox", connectorBaseUrl: baseUrl, days: 2, memberLimit: 5, allowedEmailDomains: [], demoFeatures: false, starterData: false,
  }), 200)
  const orgId = text(field(created, "sandbox", "organizationId"), "sandbox organization ID")
  assert.equal(field(created, "sandbox", "sampleMicrosoft365"), true)
  assert.equal(field(created, "sandbox", "sampleSlack"), true)
  const me = expectStatus(await den.asPlatformAdmin("GET", "/v1/me"), 200)
  const email = text(field(me, "user", "email"), "platform admin email")
  const session = expectStatus(await den.signIn(email), 200)
  const token = text(field(session, "token"), "creator session token")
  const before = traffic()
  const connections = expectStatus(await den.request(token, "GET", `${connectionsPath}?scope=manageable`, { orgId }), 200)
  const rows = list(field(connections, "connections"))
  for (const app of ["jira", "confluence", "slack"]) {
    const id = text(rows.find(({ externalKey }) => externalKey === `sandbox-${app}`)?.id, `${app} connection ID`)
    expectCatalog(await den.request(token, "GET", `${connectionsPath}/${id}/tools?fallback=catalog`, { orgId }), app)
  }
  const native = text(rows.find(({ externalKey }) => externalKey === "sandbox-microsoft-365")?.id, "native connection ID")
  expectStatus(await den.request(token, "GET", `${connectionsPath}/${native}/tools?fallback=catalog`, { orgId }), 400)
  assert.deepEqual(traffic(), before)
})
