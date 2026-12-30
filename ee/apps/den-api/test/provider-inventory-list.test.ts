import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { queryValidator } from "../src/middleware/validation.js"

const rows = [
  { id: "allowed-litellm", provider_id: "litellm", status: "active" },
  { id: "allowed-truefoundry", provider_id: "truefoundry", status: "active" },
  { id: "allowed-normal", provider_id: "openai", status: "active" },
  { id: "ungranted", provider_id: "litellm", status: "active" },
  { id: "disabled", provider_id: "truefoundry", status: "disabled" },
]
type Row = typeof rows[number]
const memberId = "fixture-member"
const reads = { memberId }
const readGatewaySummaries = mock.fn(async (_input: { primary: boolean; manage: boolean }) => reads)
const scheduleLiteLlmProvisioning = mock.fn((_row: Row, _member: string) => {})
const scheduleTrueFoundryProvisioning = mock.fn((_row: Row, _member: string) => {})
const effectiveGatewaySummaryGrants = mock.fn((row: Row, member: string, snapshot: unknown) => {
  assert.equal(member, memberId)
  assert.equal(snapshot, reads)
  return row.id === "ungranted" ? [] : ["grant"]
})
mock.module(new URL("../src/llm/gateway-matrix.ts", import.meta.url), { exports: {
  readGatewaySummaries, effectiveGatewaySummaryGrants, gatewaySummary: async (row: Row) => row.id,
} })
mock.module(new URL("../src/llm/litellm-issued.ts", import.meta.url), { exports: { scheduleLiteLlmProvisioning } })
mock.module(new URL("../src/llm/truefoundry-sync.ts", import.meta.url), { exports: { scheduleTrueFoundryProvisioning } })

const { inventoryQuery, listInventory } = await import("../src/llm/provider-inventory-list.js")
const app = new Hono()
app.get("/providers", queryValidator(inventoryQuery), async c => {
  const input = {
    query: c.req.valid("query"), providers: rows, memberId, organizationId: "fixture-org",
    managerDetails: false, baseUrl: "https://den.example.test",
  }
  return c.json(await listInventory(input as Parameters<typeof listInventory>[0]))
})

beforeEach(() => {
  for (const fn of [readGatewaySummaries, effectiveGatewaySummaryGrants, scheduleLiteLlmProvisioning, scheduleTrueFoundryProvisioning]) fn.mock.resetCalls()
})

const granted = rows.slice(0, 3).map(row => row.id)
test("OpenAPI keeps the usable scope default and exposes provisioning as optional", async () => {
  const document = await generateSpecs(app)
  const parameters = document.paths["/providers"]?.get?.parameters
  const scope = parameters?.find(item => "name" in item && item.name === "scope")
  const provision = parameters?.find(item => "name" in item && item.name === "provision")
  assert.ok(scope && "schema" in scope && scope.schema && "default" in scope.schema)
  assert.equal(scope.schema.default, "usable")
  assert.ok(provision && "schema" in provision && provision.schema && "enum" in provision.schema)
  assert.deepEqual(provision.schema.enum, ["true", "false"])
  assert.equal(provision.in, "query")
  assert.equal(Boolean(provision.required), false)
})

test("passive inventory reads current grants and never schedules member provisioning", async () => {
  const response = await app.request("/providers?scope=usable&provision=false")
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), granted)
  assert.equal(readGatewaySummaries.mock.calls[0]?.arguments[0].primary, true)
  assert.equal(effectiveGatewaySummaryGrants.mock.callCount(), 4)
  assert.equal(scheduleLiteLlmProvisioning.mock.callCount(), 0)
  assert.equal(scheduleTrueFoundryProvisioning.mock.callCount(), 0)
})

for (const query of ["", "?scope=usable", "?scope=usable&provision=true"]) {
  test(`normal inventory${query} retains provisioning only for active, granted providers`, async () => {
    const response = await app.request("/providers" + query)
    assert.deepEqual(await response.json(), granted)
    assert.equal(readGatewaySummaries.mock.calls[0]?.arguments[0].primary, false)
    assert.deepEqual(scheduleLiteLlmProvisioning.mock.calls.map(call => call.arguments), [[rows[0], memberId]])
    assert.deepEqual(scheduleTrueFoundryProvisioning.mock.calls.map(call => call.arguments), [[rows[1], memberId]])
  })
}

test("the management view still includes inactive providers without scheduling provisioning", async () => {
  const response = await app.request("/providers?scope=manageable&provision=true")
  assert.deepEqual(await response.json(), rows.map(row => row.id))
  assert.equal(readGatewaySummaries.mock.calls[0]?.arguments[0].manage, true)
  assert.equal(scheduleLiteLlmProvisioning.mock.callCount(), 0)
  assert.equal(scheduleTrueFoundryProvisioning.mock.callCount(), 0)
})

test("invalid or ambiguous options are rejected before any reads or side effects", async () => {
  for (const query of ["provision=yes", "provision=false&provision=true", "scope=unknown"]) {
    assert.equal((await app.request("/providers?" + query)).status, 400)
  }
  assert.equal(readGatewaySummaries.mock.callCount(), 0)
  assert.equal(scheduleLiteLlmProvisioning.mock.callCount(), 0)
  assert.equal(scheduleTrueFoundryProvisioning.mock.callCount(), 0)
})
