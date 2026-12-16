import assert from "node:assert/strict"
import { after, test } from "node:test"
import { describeRoute } from "hono-openapi"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

const { orgMemberRoute } = await import("../../src/middleware/index.js")
const { ensureFreshPrivilegedSession } = await import("../../src/privileged-session.js")
const { buildMcpCatalog, loadOpenApiDocument } = await import("../../src/mcp/catalog.js")
const capabilityPath = "/v1/test/fresh-session"
const statuses: number[] = []
const description = { "x-mcp": true, operationId: "getFreshSessionFixture", summary: "Read a session fixture" }
den.app.get(capabilityPath, describeRoute(description), orgMemberRoute(), (c) => {
  const fresh = ensureFreshPrivilegedSession(c)
  const response = fresh.ok ? c.json({ ok: true }) : c.json(fresh.response, 403)
  statuses.push(response.status)
  return response
})

function toolBody(result: unknown) {
  const content = list(field(result, "content")).find((item) => item.type === "text")
  return JSON.parse(text(content?.text, "tool result")) as unknown
}

function assertReauth(result: unknown) {
  assert.equal(field(result, "isError"), true)
  assert.equal(field(toolBody(result), "error"), "reauth")
  assert.equal(field(toolBody(result), "reason"), "fresh_auth_required")
}

test("standing chat artifact calls preserve browser authentication time and fail closed without it", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Owner"), "Fixture workspace")
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await den.as(owner, orgId)("POST", "/v1/personal-agents", { name: "Fixture agent", brief: "Read fixture data." })
  assert.equal(created.status, 201, summary(created))
  const agentId = text(field(created.body, "agent", "id"), "agent ID")
  const operation = buildMcpCatalog(await loadOpenApiDocument(den.app, undefined)).find((tool) => tool.path === capabilityPath)
  assert.ok(operation)
  const name = "read_fixture"
  const built = await den.callMcpTool(await den.mintMcpToken(owner, orgId), "create_app", {
    title: "Session fixture", reactSource: "export default function View() { return <main>Session fixture</main> }",
    textFallback: "Session fixture", tools: [{ name, description: "Read the session fixture", capability: operation.name }],
  })
  assert.equal(built.isError, false, built.raw)
  const appId = text(field(built.structured, "app", "appId"), "artifact ID")
  const path = `/v1/personal-agents/${agentId}/standing-chat/apps/${appId}/call`
  const key = await den.as(owner, orgId)("POST", "/v1/api-keys", { name: "Fixture key" })
  assert.equal(key.status, 201, summary(key))
  const apiKey = text(field(key.body, "key"), "API key")
  const call = async (headers?: Record<string, string>) => {
    const response = await den.request(headers ? null : owner.token, "POST", path, { headers, orgId, body: { name, arguments: {} } })
    // The host carries downstream status failures as MCP tool errors.
    assert.equal(response.status, 200, summary(response))
    return field(response.body, "result")
  }

  const now = Date.now()
  t.mock.timers.enable({ apis: ["Date"], now })
  const fresh = await call()
  assert.notEqual(field(fresh, "isError"), true)
  assert.deepEqual(toolBody(fresh), { ok: true })

  t.mock.timers.setTime(now + 3 * 60 * 60 * 1000)
  assertReauth(await call())

  assertReauth(await call({ "x-api-key": apiKey }))
  assert.deepEqual(statuses, [200, 403, 403])
})
