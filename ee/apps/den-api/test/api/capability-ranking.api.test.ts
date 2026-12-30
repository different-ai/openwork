import assert from "node:assert/strict"
import { after, test } from "node:test"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, field, list, startFakeMcpServer, summary, text } from "./harness.js"

const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { orgId, owner } = await den.createOrg(await den.signUp("Owner"), "Discovery fixture")
const member = await den.newMember(owner, orgId, "Member")
const token = await den.mintMcpToken(member, orgId)
const manage = den.as(owner, orgId)
const read = den.as(member, orgId)
const provider = await startFakeMcpServer({ tools: [
  { name: "list_meetings", description: "Browse recent calls", text: "" },
  { name: "search_meetings", description: "Find calls by keyword", text: "" },
  { name: "search_meeting_notes", description: "Search meeting notes", text: "" },
  ...["folders", "notes", "participants", "recordings", "templates"].map((item) => ({
    name: `list_meeting_${item}`, description: `List meeting ${item}`, text: "",
  })),
] })
after(() => provider.close())
const connected = await manage("POST", "/v1/mcp-connections", {
  name: "Notebook", url: provider.url, authType: "none", access: { orgWide: true, memberIds: [], teamIds: [] },
})
assert.equal(connected.status, 200, summary(connected))
const id = text(field(connected.body, "id"), "connection ID")
const capability = (name: string) => `mcp:${id}:${name}`

async function search(query: string, limit = 5) {
  const reply = await den.callMcpTool(token, "search_capabilities", { query, limit })
  assert.equal(reply.isError, false, reply.raw)
  assert.equal(reply.rpcError, null)
  const matches = field(reply.body, "matches")
  assert.ok(Array.isArray(matches))
  return list(matches).map((match) => text(match.name, "capability name"))
}

const beforeAgents = await search("rememberForPersonalAgent", 20)
assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)

test("member discovery excludes disabled features, admin events and direct agent tools", async () => {
  assert.equal((await read("GET", "/v1/inference-providers?scope=usable")).status, 200)
  assert.equal((await read("GET", "/v1/inference-providers?scope=manageable")).status, 403)
  assert.ok(!beforeAgents.includes("rememberForPersonalAgent"))
  assert.equal((await read("GET", "/v1/org/personal-agent-events")).status, 403)
  assert.ok(!(await search("listPersonalAgentEvents", 20)).includes("listPersonalAgentEvents"))
  assert.ok(!(await search("agent_remember", 20)).includes("agent_remember"))
})

for (const [query, expected] of [
  ["list_meetings", capability("list_meetings")],
  ["search_meetings", capability("search_meetings")],
  ["getInferenceProviders", "getInferenceProviders"],
  ["rememberForPersonalAgent", "rememberForPersonalAgent"],
] as const) {
  test(`exact tool name ranks first for ${query}`, async () => {
    const matches = await search(query)
    assert.equal(matches[0], expected, JSON.stringify(matches))
  })
}

for (const [query, expected] of [
  ["Notebook list meetings", capability("list_meetings")],
  ["Notebook search meetings", capability("search_meetings")],
  ["list member Gateway providers", "getInferenceProviders"],
  ["agent remember", "rememberForPersonalAgent"],
] as const) {
  test(`top five include the requested action for ${query}`, async () => {
    const matches = await search(query)
    assert.ok(matches.includes(expected), JSON.stringify(matches))
  })
}

test("a copied capability name finds the action only while listing is enabled", async () => {
  const name = capability("list_meetings")
  assert.equal((await search(name, 1))[0], name)
  const policy = await manage("PUT", `/v1/mcp-connections/${id}/tool-policy`, { allDisabled: false, disabledTools: ["list_meetings"] })
  assert.equal(policy.status, 200, summary(policy))
  assert.ok(!(await search(name, 20)).includes(name))
  assert.ok(!(await search("list_meetings", 20)).includes(name))
  assert.ok((await search("Notebook search meetings")).includes(capability("search_meetings")))
})
