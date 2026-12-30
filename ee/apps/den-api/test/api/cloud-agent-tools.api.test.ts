import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectTable, MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, isRecord, list, summary, text, type Call, type Json, type Member } from "./harness.js"

const serviceToken = randomBytes(32).toString("hex")
const wrongToken = `mcp_${randomBytes(32).toString("hex")}`
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", DEN_APP_MCP_SERVERS_ENABLED: "true", OPENWORK_CHAT_DEN_TOKEN: serviceToken,
} })
after(() => den.close())
const { db } = await import("../../src/db.js")

const manifestPath = "/v1/internal/cloud-chats/agent/manifest"
const callPath = "/v1/internal/cloud-chats/agent/call"
const catalog = "/v1/mcp-apps"
const launchKey = "openwork/mcpApp"
const reactSource = "export default function Artifact() { return <main>Fixture requests</main> }"
const description = "Shows fixture requests."
const artifact = (title: string) => ({ title, description, reactSource, textFallback: description })

function ok(result: Call, status = 200, label?: string) {
  assert.equal(result.status, status, label ? `${label}: ${summary(result)}` : summary(result))
  return result.body
}

const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Admin"), "Cloud agent tools fixture")
const member = await den.newMember(owner, orgId, "Fixture Member", "member")
const unseated = await den.newMember(owner, orgId, "Fixture Unseated Member", "member")
const removed = await den.newMember(owner, orgId, "Fixture Removed Member", "member")
const foreign = await den.createOrg(await den.signUp("Fixture Outsider"), "Separate cloud agent tools fixture")
const asAdmin = den.as(owner, orgId)
const asMember = den.as(member, orgId)
const asForeign = den.as(foreign.owner, foreign.orgId)
const memberKey = `${orgId}:${member.userId}`
const foreignKey = `${foreign.orgId}:${foreign.owner.userId}`

async function grantWeb(organization: string, admin: typeof asAdmin, seats: Member[]) {
  ok(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${organization}/openwork-web-access`, {
    enabled: true, reason: "Cloud agent tools API fixture",
  }))
  for (const person of seats) ok(await admin("POST", `/v1/members/${person.memberId}/openwork-web`, { enabled: true }))
}

ok(await den.setFeature(orgId, "cloudChats", true))
ok(await den.setFeature(foreign.orgId, "cloudChats", true))
await grantWeb(orgId, asAdmin, [member, removed])
await grantWeb(foreign.orgId, asForeign, [foreign.owner])
ok(await asAdmin("POST", `/v1/members/${unseated.memberId}/openwork-web`, { enabled: false }))
await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, normalizeDenTypeId("member", removed.memberId)))

const responses: { path: string; status: number; body: string }[] = []
function assertNoCredential(raw: string, label: string) {
  assert.ok(![serviceToken, wrongToken, member.token, foreign.owner.token].some(token => raw.includes(token)), `${label} echoed a credential`)
  assert.ok(!/\bbearer\s+[a-z0-9._~+/-]{16,}={0,2}|\bmcp_[a-z0-9_-]{24,}\b/i.test(raw), `${label} contains an Authorization-like value`)
}

async function internal(method: "GET" | "POST", path: string, body?: unknown, ownerKey = memberKey, token: string | null = serviceToken): Promise<Call> {
  const headers = new Headers({ "x-openwork-chat-owner": ownerKey })
  if (token !== null) headers.set("authorization", `Bearer ${token}`)
  if (body !== undefined) headers.set("content-type", "application/json")
  const response = await den.app.request(path, { method, headers, body: JSON.stringify(body) })
  const raw = await response.text()
  assertNoCredential(raw, `${method} ${path} (${response.status})`)
  responses.push({ path, status: response.status, body: raw })
  let parsed: Json = raw
  try { parsed = JSON.parse(raw) } catch {}
  return { status: response.status, body: parsed, text: raw, headers: response.headers }
}

const approval = (approvedAt = new Date().toISOString()) => ({ requestId: `per_${randomUUID()}`, approvedAt })
const tool = (name: string, args: Record<string, unknown> = {}, agent: "build" | "plan" = "build") => ({
  name, arguments: args, agent,
  ...(["create_app", "update_app", "create_skill", "update_skill"].includes(name) ? { approval: approval(), idempotencyKey: randomBytes(32).toString("hex") } : {}),
})
const call = (name: string, args: Record<string, unknown>, ownerKey = memberKey) => internal("POST", callPath, tool(name, args), ownerKey)

function success(result: Call, label: string) {
  const body = ok(result, 200, label)
  assert.ok(!field(body, "isError"), `${label}: ${summary(result)}`)
  assert.equal(typeof field(body, "text"), "string", label)
  const truncated = field(body, "truncated")
  if (truncated !== undefined) assert.equal(typeof truncated, "boolean", label)
  return body
}

function output(result: Call, label: string) {
  return JSON.parse(text(field(success(result, label), "text"), `${label} text`)) as unknown
}

function launch(body: unknown) {
  const meta = field(body, "meta")
  assert.ok(isRecord(meta), "missing launch metadata")
  assert.deepEqual(Object.keys(meta), [launchKey])
  const ref = meta[launchKey]
  assert.ok(isRecord(ref), "missing artifact launch reference")
  assert.deepEqual(Object.keys(ref).sort(), ["arguments", "connectionId", "resourceUri", "toolName"])
  assert.equal(ref.toolName, "open_app")
  const appId = text(ref.connectionId, "launch connection ID")
  const resourceUri = text(ref.resourceUri, "launch resource URI")
  assert.match(resourceUri, /^ui:\/\//)
  assert.ok(isRecord(ref.arguments))
  assert.deepEqual(Object.keys(ref.arguments), ["input"])
  assert.ok(isRecord(ref.arguments.input))
  return { appId, resourceUri, input: ref.arguments.input }
}

async function create(title: string) {
  return launch(success(await call("create_app", artifact(title)), "create_app"))
}

async function apps(as: typeof asMember) {
  const body = ok(await as("GET", catalog))
  const entries = field(body, "apps")
  assert.ok(Array.isArray(entries), "missing artifact catalog")
  return list(entries)
}

async function countArtifacts(organization = orgId) {
  const rows = await db.$primary.select({ id: ConfigObjectTable.id }).from(ConfigObjectTable).where(and(
    eq(ConfigObjectTable.organizationId, normalizeDenTypeId("organization", organization)), eq(ConfigObjectTable.objectType, "app"),
  ))
  return rows.length
}

function expectError(result: Call, status: number, code: string, label: string) {
  assert.equal(field(ok(result, status, label), "error"), code, label)
}

test("manifest lists the shared tools with correct effects and a stable version", async () => {
  const first = ok(await internal("GET", manifestPath))
  const second = ok(await internal("GET", manifestPath))
  const version = text(field(first, "version"), "manifest version")
  assert.match(version, /^sha256:[a-f0-9]{64}$/i)
  assert.equal(field(second, "version"), version)
  const entries = field(first, "tools")
  assert.ok(Array.isArray(entries) && entries.length <= 24)
  assert.deepEqual(entries.map(entry => {
    assert.ok(isRecord(entry))
    const name = text(entry.name, "tool name")
    assert.match(name, /^[a-z][a-z0-9_]{0,63}$/)
    text(entry.title, `${name} title`)
    text(entry.description, `${name} description`)
    assert.ok(isRecord(entry.inputSchema), `${name} inputSchema is not a JSON Schema object`)
    assert.equal(entry.approval, entry.effect === "write" ? "always" : undefined, `${name} approval`)
    return `${name}:${entry.effect}`
  }).sort(), ["create_app:write", "create_skill:write", "execute_capability:read", "prepare_app:read", "read_app:read", "search_capabilities:read", "update_app:write", "update_skill:write"])
})

test("Cloud saves a private skill, reads it back and publishes edits only for its editor", async () => {
  const path = "/v1/internal/cloud-chats/skills"
  const viewer = await den.newMember(owner, orgId, "Fixture Viewer", "member")
  ok(await asAdmin("POST", `/v1/members/${viewer.memberId}/openwork-web`, { enabled: true }))
  const viewerKey = `${orgId}:${viewer.userId}`
  const pluginName = "Weekly summary"
  const skillMarkdown = "---\nname: weekly-summary\ndescription: Prepare the weekly summary.\n---\n\nSummarize the week."
  const files = [{ path: "templates/outline.md", text: "Decisions and follow-ups" }]
  const input = { pluginName, skillMarkdown, files }
  const created = output(await call("create_skill", input), "create_skill")
  assert.ok(isRecord(created))
  const pluginId = text(created.pluginId, "created plugin")
  const skillId = text(created.skillId, "created skill")
  const matches = ok(await internal("POST", path, { action: "list", query: "weekly-summary" }))
  const capability = `plugin:${pluginId}:${skillId}`
  const listed = list(field(matches, "skills")).find(skill => skill.capability === capability)
  assert.ok(listed)
  const lookup = { action: "list", query: skillId }
  assert.deepEqual(ok(await internal("POST", path, lookup)), { skills: [{ ...listed, title: created.name }] })
  assert.deepEqual(ok(await internal("POST", path, lookup, viewerKey)), { skills: [] })
  const read = { action: "get", name: capability }
  assert.equal((await internal("POST", path, read, viewerKey)).status, 404)
  ok(await asMember("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: viewer.memberId, role: "viewer" }), 201)
  const original = ok(await internal("POST", path, read, viewerKey))
  assert.match(text(field(original, "content"), "original"), /Summarize the week/)
  const edit = { skillId, skillMarkdown: `${skillMarkdown}\nAdd milestones.` }
  for (const [name, args] of [["create_skill", input], ["update_skill", edit]] as const) {
    expectError(await internal("POST", callPath, tool(name, args, "plan")), 403, "plan_read_only", name)
    expectError(await internal("POST", callPath, { ...tool(name, args), approval: undefined }), 403, "needs_approval", name)
  }
  for (const key of [viewerKey, foreignKey]) {
    assert.equal(field(ok(await call("update_skill", edit, key)), "isError"), true, "unauthorized edit")
  }
  assert.deepEqual(ok(await internal("POST", path, read)), original)
  const published = output(await call("update_skill", edit), "update_skill")
  assert.ok(isRecord(published))
  assert.equal(published.mode, "updated")
  assert.equal(published.skillId, skillId)
  assert.equal(published.pluginId, pluginId)
  const edited = ok(await internal("POST", path, read, viewerKey))
  assert.match(text(field(edited, "content"), "edited"), /Add milestones/)
  const file = { ...read, file: files[0]!.path }
  assert.equal(field(ok(await internal("POST", path, file)), "content"), files[0]!.text)
  success(await call("update_skill", { ...edit, files: [] }), "remove supporting files")
  assert.equal((await internal("POST", path, file)).status, 404)
})

test("an artifact can be prepared, created, read, updated, discovered and launched through the bridge", async () => {
  const title = "Bridge request counter"
  const prepared = output(await call("prepare_app", { title, description }), "prepare_app")
  const preparationId = text(field(prepared, "preparationId"), "preparation ID")
  const created = launch(success(await call("create_app", { ...artifact(title), preparationId }), "create_app"))
  const { appId } = created
  const read = output(await call("read_app", { appId }), "read_app")
  assert.equal(field(read, "app", "appId"), appId)
  assert.equal(field(read, "reactSource"), reactSource)
  const expectedRevisionId = text(field(read, "app", "revisionId"), "revision ID")

  const nextTitle = "Bridge updated request counter"
  success(await call("update_app", { ...artifact(nextTitle), appId, expectedRevisionId }), "update_app")
  const edited = output(await call("read_app", { appId }), "read_app after update")
  assert.equal(field(edited, "app", "title"), nextTitle)
  assert.notEqual(text(field(edited, "app", "revisionId"), "updated revision ID"), expectedRevisionId)

  const searched = output(await call("search_capabilities", { query: nextTitle }), "search_capabilities")
  const match = list(field(searched, "matches")).find(entry => entry.kind === "mcp_app" && String(entry.name).endsWith(`:${appId}`))
  assert.ok(match, "the updated artifact was not discoverable by its title")
  const name = text(match.name, "discovered artifact capability")
  const input = { heading: "Fixture launch input" }
  const opened = launch(success(await call("execute_capability", { name, body: input }), "execute_capability"))
  assert.deepEqual(opened, { appId, resourceUri: field(match, "mcpApp", "resourceUri"), input })
  assert.notEqual(opened.resourceUri, created.resourceUri)
  expectError(await call("execute_capability", { name }, foreignKey), 403, "tool_not_available", "another organization opening the artifact")
})

test("search exposes only artifact and saved Workflow summaries and ignores connector discovery options", async () => {
  const query = "Bridge discovery fixture"
  const { resourceUri } = await create(`${query} artifact`)
  const token = await den.mintMcpToken(member, orgId)
  const draft = await den.callMcpTool(token, "execute_capability_script", { code: 'return { total: 1 }' })
  assert.equal(draft.isError, false, "could not author the fixture Workflow")
  const receiptId = text(field(draft.structured, "metadata", "receiptId"), "Workflow authoring receipt")
  const saved = ok(await asMember("POST", "/v1/workflows", { name: `${query} workflow`, description: query, receiptId }), 201)
  const workflowId = normalizeDenTypeId("configObject", text(field(saved, "configObjectId"), "Workflow ID"))

  const search = async (options = {}) => {
    const result = output(await call("search_capabilities", { query, ...options }), "search_capabilities")
    assert.ok(isRecord(result))
    assert.ok(!Object.hasOwn(result, "connectionAction") && !Object.hasOwn(result, "connectorCatalog"))
    const matches = field(result, "matches")
    assert.ok(Array.isArray(matches))
    for (const match of matches) {
      assert.ok(isRecord(match))
      assert.ok(match.kind === "mcp_app" || match.kind === "workflow", "search exposed an unshared capability")
      text(match.name, "search match name")
      text(match.summary, "search match summary")
      for (const key of Object.keys(match)) assert.ok(["name", "kind", "summary", "mcpApp"].includes(key), `unexpected search match field ${key}`)
      if (Object.hasOwn(match, "mcpApp")) {
        assert.ok(isRecord(match.mcpApp))
        assert.deepEqual(Object.keys(match.mcpApp), ["resourceUri"])
        text(match.mcpApp.resourceUri, "artifact launch resource")
      }
    }
    return matches
  }
  const baseline = await search()
  assert.ok(baseline.some(match => match.kind === "mcp_app" && field(match, "mcpApp", "resourceUri") === resourceUri), "artifact missing from search")
  assert.ok(baseline.some(match => match.kind === "workflow" && String(match.name).endsWith(`:${workflowId}`)), "saved Workflow missing from search")
  for (const type of ["admin", "mcp"]) assert.deepEqual(await search({ type, intent: "connect" }), baseline)
})

test("the public Artifacts catalog lists the bridge-created artifact only for its organization member", async () => {
  const title = "Bridge catalog receipt"
  const { appId, resourceUri } = await create(title)
  const entry = (await apps(asMember)).find(app => app.connectionId === appId)
  assert.ok(entry, "bridge-created artifact absent from the member's Artifacts catalog")
  assert.equal(entry.title, title)
  assert.equal(entry.resourceUri, resourceUri)
  assert.ok(!(await apps(asForeign)).some(app => app.connectionId === appId), "artifact leaked into another organization's catalog")
})

test("unsupported calls, publication, malformed requests and invalid actors are refused without creating artifacts", async () => {
  const mcpToken = await den.mintMcpToken(member, orgId)
  const created = await den.callMcpTool(mcpToken, "create_app", artifact("Existing refusal fixture"))
  assert.equal(created.isError, false, "could not seed an editable artifact via MCP")
  const appId = text(field(created.structured, "app", "appId"), "fixture app ID")
  const expectedRevisionId = text(field(created.structured, "app", "revisionId"), "fixture revision ID")
  const candidate = artifact("Refused bridge write")
  const replacement = { ...candidate, appId, expectedRevisionId }
  const lookup = await den.callMcpTool(mcpToken, "search_capabilities", { query: "get active organization", type: "api" })
  const capability = text(list(field(lookup.body, "matches")).find(match => match.path === "/v1/org" && match.method === "GET")?.name, "organization lookup capability")
  const tools = [{ name: "get_organization", description: "Read the active organization", capability, loadOnOpen: true }]
  const publicApp = await den.callMcpTool(mcpToken, "create_app", { ...artifact("Public refusal fixture"), public: true })
  assert.equal(publicApp.isError, false, "could not publish a public fixture via MCP")
  const siteApp = await den.callMcpTool(mcpToken, "create_app", { ...artifact("Site refusal fixture"), site: true })
  assert.equal(siteApp.isError, false, "could not publish a site fixture via MCP")
  const fromPublished = (app: typeof publicApp) => ({
    ...candidate,
    appId: text(field(app.structured, "app", "appId"), "published app ID"),
    expectedRevisionId: text(field(app.structured, "app", "revisionId"), "published revision ID"),
  })
  const before = await countArtifacts()
  const beforeForeign = await countArtifacts(foreign.orgId)
  try {
    for (const [label, payload, status, error] of [
      ["excluded tool", tool("execute_capability_script"), 403, "tool_not_available"],
      ["unknown tool", tool("made_up_tool"), 403, "tool_not_available"],
      ["external execution", tool("execute_capability", { name: "mcp:fixture:list_entries" }), 403, "tool_not_available"],
      ["invalid arguments", { ...tool("create_app", candidate), arguments: [] }, 400, "invalid_agent_tool_request"],
      ["invalid agent", { ...tool("create_app", candidate), agent: "review" }, 400, "invalid_agent_tool_request"],
      ["invalid idempotency key", { ...tool("create_app", candidate), idempotencyKey: "A".repeat(64) }, 400, "invalid_agent_tool_request"],
      ["update already public artifact", tool("update_app", fromPublished(publicApp)), 403, "not_allowed"],
      ["update existing site artifact", tool("update_app", fromPublished(siteApp)), 403, "not_allowed"],
      ...([["create_app", candidate], ["update_app", replacement]] as const).flatMap(([name, args]) => [
        [`${name} in plan mode`, tool(name, args, "plan"), 403, "plan_read_only"],
        [`${name} with public`, tool(name, { ...args, public: true }), 403, "not_allowed"],
        [`${name} with site`, tool(name, { ...args, site: true }), 403, "not_allowed"],
        [`${name} with publicName`, tool(name, { ...args, publicName: "fixture-public-name" }), 403, "not_allowed"],
        [`${name} with loadOnOpen`, tool(name, { ...args, tools }), 403, "not_allowed"],
        [`${name} without approval`, { ...tool(name, args), approval: undefined }, 403, "needs_approval"],
        [`${name} with stale approval`, { ...tool(name, args), approval: approval(new Date(Date.now() - 11 * 60_000).toISOString()) }, 403, "needs_approval"],
        [`${name} without idempotency key`, { ...tool(name, args), idempotencyKey: undefined }, 400, "invalid_agent_tool_request"],
      ] as const),
    ] as const) {
      expectError(await internal("POST", callPath, payload), status, error, label)
    }
    for (const [method, path, body] of [["GET", manifestPath, undefined], ["POST", callPath, tool("create_app", candidate)]] as const) {
      for (const token of [null, wrongToken, member.token, mcpToken]) {
        ok(await internal(method, path, body, memberKey, token), 401, `${method} with no valid service credential`)
      }
      for (const ownerKey of [`${orgId}:${foreign.owner.userId}`, `${foreign.orgId}:${member.userId}`, `${orgId}:${removed.userId}`]) {
        expectError(await internal(method, path, body, ownerKey), 404, "organization_not_found", `${method} without an active membership`)
      }
    }
  } finally {
    assert.equal(await countArtifacts(), before, "a refused call created an artifact")
    assert.equal(await countArtifacts(foreign.orgId), beforeForeign, "a refused call created a foreign artifact")
    const unchanged = (await apps(asMember)).find(app => app.connectionId === appId)
    assert.equal(unchanged?.title, "Existing refusal fixture", "a refused update modified the fixture")
  }
})

test("the Cloud chats flag and Web seat independently gate both bridge routes", async () => {
  const body = tool("create_app", artifact("Gated bridge write"))
  const before = await countArtifacts()
  ok(await den.setFeature(orgId, "cloudChats", false))
  try {
    for (const result of [await internal("GET", manifestPath), await internal("POST", callPath, body)]) {
      expectError(result, 404, "feature_disabled", "Cloud chats disabled")
      assert.equal(field(result.body, "feature"), "cloudChats")
    }
  } finally {
    ok(await den.setFeature(orgId, "cloudChats", true))
  }
  const unseatedKey = `${orgId}:${unseated.userId}`
  for (const result of [await internal("GET", manifestPath, undefined, unseatedKey), await internal("POST", callPath, body, unseatedKey)]) {
    expectError(result, 403, "openwork_web_access_required", "Web seat disabled")
  }
  assert.equal(await countArtifacts(), before)
})

test.todo("a keyed create_app replay does not duplicate artifacts — this slice has no server-side idempotency")

test("agent manifest, successful tool results and refusals never serialize Authorization credentials", async () => {
  ok(await internal("GET", manifestPath))
  await create("Bridge credential receipt")
  ok(await internal("GET", manifestPath, undefined, memberKey, wrongToken), 401)
  for (const { path, status, body } of responses) assertNoCredential(body, `${path} (${status})`)
})
