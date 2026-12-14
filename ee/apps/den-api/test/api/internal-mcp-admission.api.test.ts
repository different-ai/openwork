import assert from "node:assert/strict"
import { after, test } from "node:test"
import { z } from "zod"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { createInternalMcpPrincipalHeader, getRequestSession } = await import("../../src/session.js")
const { invokeMcpOperation } = await import("../../src/mcp/invoke.js")

test("internal MCP principal retains only its bound organization, including on install links", async () => {
  const person = await den.signUp("Fixture owner")
  const a = await den.createOrg(person, "Fixture workspace A")
  const b = await den.createOrg(person, "Fixture workspace B")
  const headers = { "x-den-internal-mcp-principal": createInternalMcpPrincipalHeader({ userId: person.userId, organizationId: a.orgId }) }
  const session = await getRequestSession(new Headers(headers))
  assert.equal(session?.session.organizationScopeId, a.orgId)

  const visibleIds = (body: unknown) => list(field(body, "orgs")).map((org) => org.id).sort()
  const human = await den.request(person.token, "GET", "/v1/me/orgs")
  assert.equal(human.status, 200, summary(human))
  assert.deepEqual(visibleIds(human.body), [a.orgId, b.orgId].sort())
  const scoped = await den.request(null, "GET", "/v1/me/orgs", { headers })
  assert.equal(scoped.status, 200, summary(scoped))
  assert.deepEqual(visibleIds(scoped.body), [a.orgId])

  const install = (orgId: string) => den.request(null, "POST", `/v1/orgs/${orgId}/install-links`, { headers, body: {} })
  const inScope = await install(a.orgId)
  assert.equal(inScope.status, 200, summary(inScope))
  const outOfScope = await install(b.orgId)
  assert.equal(outOfScope.status, 403, summary(outOfScope))
  assert.deepEqual(outOfScope.body, { error: "forbidden", message: "This sign-in works in one organization only." })
})

test("worker listing does not fall back to another organization after membership ends", async () => {
  const person = await den.signUp("Worker fixture owner")
  const a = await den.createOrg(person, "Worker fixture workspace A")
  const b = await den.createOrg(person, "Worker fixture workspace B")
  const { db } = await import("../../src/db.js")
  const workerId = createDenTypeId("worker")
  await db.insert(WorkerTable).values({ id: workerId, org_id: normalizeDenTypeId("organization", b.orgId), name: "Fixture worker", status: "failed", destination: "cloud" })
  await db.update(MemberTable).set({ removedAt: new Date() }).where(eq(MemberTable.id, normalizeDenTypeId("member", a.owner.memberId)))

  const workers = (orgId: string) => den.request(null, "GET", "/v1/workers", {
    headers: { "x-den-internal-mcp-principal": createInternalMcpPrincipalHeader({ userId: person.userId, organizationId: orgId }) },
  })
  const inScope = await workers(b.orgId)
  assert.equal(inScope.status, 200, summary(inScope))
  assert.deepEqual(list(field(inScope.body, "workers")).map((worker) => worker.id), [workerId])
  const removed = await workers(a.orgId)
  assert.equal(removed.status, 200, summary(removed))
  assert.deepEqual(field(removed.body, "workers"), [])
})

test("MCP dispatch accepts one path segment and rejects invalid input before dispatch", async () => {
  const paths: string[] = []
  const invoke = (id: string, path = "/v1/fixtures/{id}") => invokeMcpOperation({
    app: { fetch(request) {
      paths.push(new URL(request.url).pathname)
      return Response.json({ ok: true })
    } },
    env: undefined,
    operation: { name: "fixture", method: "GET", path, operation: {}, inputSchema: z.object({}) },
    principal: { userId: createDenTypeId("user"), organizationId: createDenTypeId("organization"), scopes: new Set(["mcp:read"]), payload: {} },
    toolInput: { path: { id } },
  })

  for (const segment of ["", ".", "..", "a/b", "a\\b"]) {
    const result = await invoke(segment)
    assert.equal(result.isError, true, JSON.stringify(segment))
    assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify({ error: "invalid_tool_input", message: "Invalid path parameter: id" }) }])
  }
  for (const path of ["/v1/fixture records/{id}", "https://fixture.invalid/v1/fixtures/{id}"]) {
    const result = await invoke("item", path)
    assert.equal(result.isError, true)
    assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify({ error: "invalid_tool_input", message: "Invalid internal operation path" }) }])
  }
  assert.deepEqual(paths, [])
  const id = createDenTypeId("worker")
  assert.equal((await invoke(id)).isError, false)
  assert.equal((await invoke("fixture_source-1@ref:2")).isError, false)
  assert.deepEqual(paths, [`/v1/fixtures/${id}`, "/v1/fixtures/fixture_source-1%40ref%3A2"])
})
