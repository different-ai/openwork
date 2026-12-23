import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { after, mock, test } from "node:test"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { AuditEventTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeMcpServer, summary, text } from "./harness.js"

const entrySchema = {
  type: "object", properties: { title: { type: "string", description: "Entry title. ".repeat(855) } },
  required: ["title"], additionalProperties: false,
}
const provider = await startFakeMcpServer({
  tools: [
    { name: "create_entry", description: "Create one ledger entry", text: "Entry created", annotations: { destructiveHint: true },
      inputSchema: entrySchema },
    { name: "list_entries", description: "List the ledger entries", text: "Entries", annotations: { readOnlyHint: true } },
  ],
})
const serviceToken = "fixture-cloud-connector-service"
const fixtureUrl = "https://ledger-fixture.test:8443/mcp"
const sendRequest = globalThis.fetch
let responseGate: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void>; timeout: boolean } | null = null
let redirects = 0
let redirectWrite = false
const wire = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === new URL("/different", fixtureUrl).href) {
    redirects += 1
    assert.fail("a connector action followed a redirect")
  }
  if (String(input) !== fixtureUrl) return sendRequest(input, init)
  const response = await sendRequest(`${provider.url}/mcp`, init)
  if (typeof init?.body === "string" && field(JSON.parse(init.body), "method") === "tools/call") {
    if (redirectWrite) {
      await response.body?.cancel()
      return new Response(null, { status: 307, headers: { location: new URL("/different", fixtureUrl).href } })
    }
    const gate = responseGate
    if (gate) {
      gate.started.resolve()
      await gate.release.promise
      if (gate.timeout) {
        await response.body?.cancel()
        throw new DOMException("Fixture provider timed out after receiving the action", "TimeoutError")
      }
    }
  }
  return response
})
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_AUDIT_CAPTURE_ENABLED: "true", OPENWORK_CHAT_DEN_TOKEN: serviceToken } })
after(async () => { wire.mock.restore(); await den.close(); await provider.close() })
const { default: app } = await import("../../src/app.js")
const { db } = await import("../../src/db.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Owner"), "Connector write fixture")
const member = await den.newMember(owner, orgId, "Fixture Member")
const other = await den.newMember(owner, orgId, "Fixture Peer")
const api = den.as(owner, orgId)

function check(result: Awaited<ReturnType<typeof api>>, status = 200) {
  assert.equal(result.status, status, summary(result))
  return result.body
}

const internalPath = "/v1/internal/cloud-chats/mcp"
async function cloud(body: unknown, actor = member, authorization = serviceToken) {
  const response = await app.request(`http://localhost${internalPath}`, { method: "POST", body: JSON.stringify(body), headers: {
    authorization: `Bearer ${authorization}`, "x-openwork-chat-owner": `${orgId}:${actor.userId}`, "content-type": "application/json",
  } })
  const data: unknown = await response.json()
  return { status: response.status, data }
}

const calls = () => provider.wire.filter((entry) => entry.rpcMethod === "tools/call").length
const search = (query = "create entry", includeWrites = true, actor = member) => cloud({ action: "search", query, includeWrites }, actor)
const action = (entry: unknown, args = { title: "unpublished ledger entry" }) => ({ action: "call", write: true,
  name: text(field(entry, "name"), "capability"), schemaDigest: text(field(entry, "schemaDigest"), "schema digest"), arguments: args,
  approval: { requestId: `per_${randomUUID()}`, approvedAt: new Date().toISOString() },
  idempotencyKey: createHash("sha256").update(randomUUID()).digest("hex"),
})
const writeMatches = (result: Awaited<ReturnType<typeof search>>) => {
  assert.equal(result.status, 200, JSON.stringify(result.data))
  return list(field(result.data, "matches")).filter((value) => value.readOnly === false)
}
const match = async () => {
  const result = await search()
  const [write] = writeMatches(result)
  assert.ok(write, JSON.stringify(result.data))
  return write
}
const error = (status: number, code: string) => ({ status, data: { error: code } })
let connectionId = ""
const access = (memberIds: string[]) => api("PUT", `/v1/mcp-connections/${connectionId}/access`, { access: { orgWide: false, memberIds, teamIds: [] } })
const rule = (rule: string) => api("PUT", "/v1/org/tool-permissions/rule", { connectionId, toolName: "create_entry", subject: { kind: "organization" }, rule })

test("the internal connector route refuses writes when the Cloud chat flag is off", async () => {
  const request = action({ name: "mcp:fixture:create_entry", schemaDigest: `sha256:${"1".repeat(64)}` })
  const result = await cloud(request)
  assert.equal(result.status, 404)
  assert.equal(field(result.data, "error"), "feature_disabled")
  assert.deepEqual(provider.wire, [])
  assert.equal((await cloud(request, member, member.token)).status, 401)
  await db.update(OrganizationTable).set({ metadata: { plan: { tier: "enterprise", source: "manual" } } })
    .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", orgId)))
  check(await den.setFeature(orgId, "cloudChats", true))
  check(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, { enabled: true, reason: "Connector write fixture" }))
  for (const actor of [member, other]) check(await api("POST", `/v1/members/${actor.memberId}/openwork-web`, { enabled: true }))
  const created = check(await api("POST", "/v1/mcp-connections", { name: "Ledger fixture", url: fixtureUrl, authType: "none",
    access: { orgWide: false, memberIds: [member.memberId], teamIds: [] } }))
  connectionId = text(field(created, "id"), "connection ID")
})

test("the chat inventory includes the alternate HTTPS connector only for a granted member", async () => {
  for (const actor of [member, other]) {
    const response = await app.request("http://localhost/v1/internal/cloud-chats/context", { headers: {
      authorization: `Bearer ${serviceToken}`, "x-openwork-chat-owner": `${orgId}:${actor.userId}`,
    } })
    assert.equal(response.status, 200)
    assert.equal((await response.text()).includes("Ledger fixture"), actor === member)
  }
})

test("write discovery is opt-in; one approved call and all identical replays produce one provider action", async () => {
  assert.deepEqual(writeMatches(await search("create entry", false)), [])
  const write = await match()
  assert.deepEqual(write.argumentsSchema, entrySchema)
  assert.deepEqual(write.annotations, { destructiveHint: true })
  const input = action(write)
  const before = calls()
  assert.deepEqual(await cloud({ ...input, approval: undefined }), error(403, "needs_approval"))
  const first = await cloud(input)
  assert.deepEqual(first, { status: 200, data: { text: "Entry created", truncated: false, outcome: "completed" } })
  assert.deepEqual(await cloud(input), first)
  assert.deepEqual(await cloud({ ...input, arguments: { title: "different" } }), error(409, "idempotency_conflict"))
  assert.deepEqual(await cloud({ ...action(write), approval: input.approval }), error(403, "needs_approval"))
  assert.equal(calls(), before + 1)
})

test("live access and policy changes stop pending actions, including actions from another member", async () => {
  const write = await match()
  const before = calls()
  assert.deepEqual(await search("create entry", true, other), { status: 200, data: { matches: [] } })
  assert.deepEqual(await cloud(action(write), other), error(403, "not_allowed"))
  check(await access([other.memberId]))
  assert.deepEqual(await cloud(action(write)), error(403, "not_allowed"))
  check(await access([member.memberId]))
  const toolPolicy = (disabledTools: string[]) => api("PUT", `/v1/mcp-connections/${connectionId}/tool-policy`, { allDisabled: false, disabledTools })
  check(await toolPolicy(["create_entry"]))
  assert.deepEqual(writeMatches(await search()), [])
  assert.deepEqual(await cloud(action(write)), error(403, "policy_blocked"))
  check(await toolPolicy([]))
  check(await rule("block"))
  assert.deepEqual(writeMatches(await search()), [])
  assert.deepEqual(await cloud(action(write)), error(403, "policy_blocked"))
  check(await rule("ask"))
  const approvals = den.as(member, orgId)
  const requests = async () => list(field(check(await approvals("GET", "/v1/tool-approvals")), "items"))
  const discovered = await match()
  assert.equal(discovered.name, write.name)
  assert.deepEqual(await requests(), [])
  const input = action(discovered)
  assert.deepEqual(await cloud({ ...input, approval: undefined }), error(403, "needs_approval"))
  assert.deepEqual(await requests(), [])
  const refused = await cloud(input)
  assert.equal(refused.status, 403)
  assert.equal(field(refused.data, "error"), "needs_approval")
  const [pending] = await requests()
  assert.ok(pending)
  check(await approvals("POST", `/v1/tool-approvals/${text(pending.id, "approval ID")}/decision`, { decision: "allow_once" }))
  assert.deepEqual(await cloud(input), refused)
  assert.equal(calls(), before)
  assert.equal((await cloud(action(await match()))).status, 200)
  const next = await cloud(action(await match()))
  assert.equal(next.status, 403)
  assert.equal(field(next.data, "error"), "needs_approval")
  check(await rule("allow"))
  assert.equal(calls(), before + 1)
})

test("connector schema, provider annotations and complete input are verified before dispatch", async () => {
  const input = action(await match())
  const before = calls()
  assert.deepEqual(await cloud({ ...input, schemaDigest: `sha256:${"0".repeat(64)}` }), error(403, "policy_blocked"))
  const read = list(field((await search("list entries", false)).data, "matches")).find((entry) => entry.readOnly === true)
  assert.ok(read)
  assert.deepEqual(await cloud(action(read)), error(403, "not_allowed"))
  assert.deepEqual(await cloud({ ...action(await match()), arguments: { title: 7 } }), error(400, "invalid_connector_request"))
  assert.deepEqual(await cloud(action(await match(), { title: "x".repeat(2_000) })), error(400, "invalid_connector_request"))
  assert.equal(calls(), before)
})

test("a member cannot use another member's connector credential or execute against a changed credential", async () => {
  const created = check(await api("POST", "/v1/mcp-connections", { name: "Personal ledger fixture", url: fixtureUrl, authType: "apikey", credentialMode: "per_member",
    access: { orgWide: false, memberIds: [member.memberId, other.memberId], teamIds: [] } }))
  const personalId = text(field(created, "id"), "personal connection ID")
  const personal = den.as(member, orgId)
  const name = `mcp:${personalId}:create_entry`
  const find = async (actor = member) => list(field((await search("personal ledger create entry", true, actor)).data, "matches")).find((entry) => entry.name === name)
  const setKey = async (apiKey: string) => check(await personal("PUT", `/v1/mcp-connections/${personalId}/my-credential`, { apiKey }))
  await setKey("fixture-first-personal-key")
  const write = await find()
  assert.ok(write)
  const before = calls()
  assert.equal(await find(other), undefined)
  assert.deepEqual(await cloud(action(write), other), error(403, "not_allowed"))
  await setKey("fixture-second-personal-key")
  assert.deepEqual(await cloud(action(write)), error(403, "policy_blocked"))
  assert.equal(calls(), before)
  const refreshed = await find()
  assert.ok(refreshed)
  assert.equal((await cloud(action(refreshed))).status, 200)
  assert.equal(provider.wire.findLast((entry) => entry.rpcMethod === "tools/call")?.authorization, "Bearer fixture-second-personal-key")
})

test("a concurrent replay or a timed-out provider action cannot redispatch", async () => {
  const input = action(await match())
  const before = calls()
  const gate = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>(), timeout: true }
  responseGate = gate
  const first = cloud(input)
  try {
    await Promise.race([gate.started.promise, first.then((result) => assert.fail(`The provider was not called: ${JSON.stringify(result)}`))])
    assert.deepEqual(await cloud(input), error(409, "outcome_unknown"))
    assert.equal(calls(), before + 1)
  } finally {
    gate.release.resolve()
    responseGate = null
  }
  assert.deepEqual(await first, error(409, "outcome_unknown"))
  assert.deepEqual(await cloud(input), error(409, "outcome_unknown"))
  assert.equal(calls(), before + 1)
})

test("a redirected action is never sent to the new path", async () => {
  const input = action(await match())
  const before = calls()
  redirectWrite = true
  try {
    assert.deepEqual(await cloud(input), error(409, "outcome_unknown"))
  } finally {
    redirectWrite = false
  }
  assert.equal(redirects, 0)
  assert.equal(calls(), before + 1)
})

test("tenant audit records actor, capability, argument digest and confirmed or uncertain outcome without payloads", async () => {
  const rows = await db.select().from(AuditEventTable).where(and(eq(AuditEventTable.org_id, normalizeDenTypeId("organization", orgId)),
    sql`${AuditEventTable.action} LIKE 'cloud_chat.connector.write.%'`))
  const serialized = JSON.stringify(rows)
  assert.ok(rows.length >= 20)
  assert.ok(serialized.includes(`mcp:${connectionId}:create_entry`))
  assert.ok(serialized.includes(member.memberId) && serialized.includes(member.userId))
  assert.ok(serialized.includes("argument_digest"))
  assert.ok(serialized.includes("idempotency_conflict"))
  assert.ok(rows.some((entry) => entry.envelope?.outcome === "unknown" && entry.envelope.reasonCode === "outcome_unknown"))
  assert.ok(rows.some((entry) => entry.envelope?.outcome === "succeeded"))
  assert.ok(!serialized.includes("unpublished ledger entry") && !serialized.includes("Entry created"))
})
