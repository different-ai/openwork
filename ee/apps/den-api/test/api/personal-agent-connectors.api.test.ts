import assert from "node:assert/strict"
import { after, test } from "node:test"
import { personalAgentConnectorChangeSchema, personalAgentDetailSchema, personalAgentEventListSchema, personalAgentRequestListSchema, personalAgentToolCatalogSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, startFakeMcpServer, summary, text } from "./harness.js"

const server = await startFakeMcpServer({ tools: [
  { name: "list_issues", description: "List issues", text: "Listed issues", annotations: { readOnlyHint: true } },
  { name: "create_issue", description: "Create an issue", text: "Created issue" },
] })
const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(async () => { await server.close(); await den.close() })

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme Corp")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const kim = await den.newMember(dana, orgId, "Kim Park")
const lee = await den.newMember(dana, orgId, "Lee Chen")
const asDana = den.as(dana, orgId)
const asPriya = den.as(priya, orgId)
const asSam = den.as(sam, orgId)
const asKim = den.as(kim, orgId)
const asLee = den.as(lee, orgId)
assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)

const other = await den.createOrg(await den.signUp("Noor Haddad", "noor@northstar.test"), "Northstar")
const asNoor = den.as(other.owner, other.orgId)
assert.equal((await den.setFeature(other.orgId, "personalAgents", true)).status, 200)
assert.equal((await den.setFeature(other.orgId, "agentConnectorChanges", true)).status, 200)

async function connector(as: typeof asDana, name: string, access: { orgWide: boolean; memberIds: string[] } = { orgWide: true, memberIds: [] }) {
  const connected = await as("POST", "/v1/mcp-connections", { name, url: `${server.url}/mcp`, authType: "none", credentialMode: "shared", access: { ...access, teamIds: [] } })
  assert.equal(connected.status, 200, summary(connected))
  return text(field(connected.body, "id"), "connection id")
}

const tracker = await connector(asDana, "Acme Tracker")
const wiki = await connector(asDana, "Acme Wiki")
const ledger = await connector(asDana, "Acme Ledger")
const archive = await connector(asDana, "Acme Archive")
const payroll = await connector(asDana, "Acme Payroll", { orgWide: false, memberIds: [sam.memberId] })
const elsewhere = await connector(asNoor, "Northstar Tracker")

const created = await asPriya("POST", "/v1/personal-agents", { name: "Weekly digest", brief: "Summarise the week.", never: [{ app: "Acme Archive" }] })
assert.equal(created.status, 201, summary(created))
const agent = personalAgentDetailSchema.parse(created.body).agent
const path = `/v1/personal-agents/${agent.id}`
const theirs = await asNoor("POST", "/v1/personal-agents", { name: "Northstar digest", brief: "Summarise the week." })
assert.equal(theirs.status, 201, summary(theirs))
const theirPath = `/v1/personal-agents/${personalAgentDetailSchema.parse(theirs.body).agent.id}`
for (const [member, role] of [[sam, "manager"], [kim, "collaborator"]] as const) {
  const share = await asPriya("PUT", `${path}/shares/${member.memberId}`, { role })
  assert.equal(share.status, 200, summary(share))
}

async function policy(agentPath = path, as = asPriya) {
  const read = await as("GET", agentPath)
  assert.equal(read.status, 200, summary(read))
  return personalAgentDetailSchema.parse(read.body).revision.toolPolicy
}

async function connectorEvents() {
  const read = await asDana("GET", `/v1/org/personal-agent-events?agentId=${agent.id}`)
  assert.equal(read.status, 200, summary(read))
  return personalAgentEventListSchema.parse(read.body).items
    .filter(({ detail }) => typeof detail.connectorChange === "string")
    .map(({ actor, action, detail }) => `${actor.name} ${action} ${detail.connectorChange} ${detail.connector}`)
    .reverse()
}

async function pending() {
  const read = await asPriya("GET", `${path}/requests`)
  assert.equal(read.status, 200, summary(read))
  return personalAgentRequestListSchema.parse(read.body).items.filter((request) => request.status === "pending")
}

async function agentCanUse(connectionId: string) {
  const read = await asPriya("GET", `${path}/tools`)
  assert.equal(read.status, 200, summary(read))
  return personalAgentToolCatalogSchema.parse(read.body).connections.find((entry) => entry.connectionId === connectionId)?.blocked === false
}

function refusal(call: { status: number; body: unknown }) {
  return [call.status, field(call.body, "error")]
}

test("with the flag off both calls answer 404 feature_disabled and change nothing", async () => {
  const before = await policy()
  const add = await asPriya("POST", `${path}/connectors`, { connectionId: tracker })
  assert.deepEqual(refusal(add), [404, "feature_disabled"], summary(add))
  assert.equal(field(add.body, "feature"), "agentConnectorChanges")
  assert.equal(typeof field(add.body, "message"), "string")
  const remove = await asPriya("DELETE", `${path}/connectors/${tracker}`)
  assert.deepEqual(refusal(remove), [404, "feature_disabled"], summary(remove))
  assert.deepEqual(refusal(await asSam("POST", `${path}/connectors`, { name: "Acme Tracker" })), [404, "feature_disabled"])
  assert.deepEqual(await policy(), before)
  assert.deepEqual(await connectorEvents(), [])
  assert.deepEqual(await pending(), [])
  assert.equal((await den.setFeature(orgId, "agentConnectorChanges", true)).status, 200)
})

test("the owner adds and removes one connector, and a repeat changes nothing", async () => {
  assert.equal(await agentCanUse(tracker), false)
  const added = await asPriya("POST", `${path}/connectors`, { name: "  acme   TRACKER " })
  assert.equal(added.status, 200, summary(added))
  assert.deepEqual(personalAgentConnectorChangeSchema.parse(added.body), { changed: true, connectionId: tracker, name: "Acme Tracker", enabled: true })
  assert.equal((await policy()).connections[tracker], "allow")
  assert.equal(await agentCanUse(tracker), true)
  const again = await asPriya("POST", `${path}/connectors`, { connectionId: tracker })
  assert.equal(again.status, 200, summary(again))
  assert.deepEqual(personalAgentConnectorChangeSchema.parse(again.body), { changed: false, connectionId: tracker, name: "Acme Tracker", enabled: true })

  const tools = { [tracker]: { create_issue: "block" } }
  const narrowed = await asPriya("PATCH", path, { toolPolicy: { connections: (await policy()).connections, tools } })
  assert.equal(narrowed.status, 200, summary(narrowed))

  const removed = await asPriya("DELETE", `${path}/connectors/${tracker}`)
  assert.equal(removed.status, 200, summary(removed))
  assert.deepEqual(personalAgentConnectorChangeSchema.parse(removed.body), { changed: true, connectionId: tracker, name: "Acme Tracker", enabled: false })
  assert.equal(await agentCanUse(tracker), false)
  const after = await policy()
  assert.equal(after.connections[tracker], "block")
  assert.deepEqual(after.tools, tools)
  const repeat = await asPriya("DELETE", `${path}/connectors/${tracker}`)
  assert.equal(repeat.status, 200, summary(repeat))
  assert.equal(personalAgentConnectorChangeSchema.parse(repeat.body).changed, false)
  const never = await asPriya("DELETE", `${path}/connectors/${wiki}`)
  assert.equal(never.status, 200, summary(never))
  assert.equal(personalAgentConnectorChangeSchema.parse(never.body).changed, false)
  assert.equal(Object.hasOwn((await policy()).connections, wiki), false)

  assert.deepEqual(await connectorEvents(), ["Priya Nair agent.updated added Acme Tracker", "Priya Nair agent.updated removed Acme Tracker"])
})

test("a request has to name the connector one way", async () => {
  const before = await policy()
  assert.equal((await asPriya("POST", `${path}/connectors`, {})).status, 400)
  assert.equal((await asPriya("POST", `${path}/connectors`, { connectionId: tracker, name: "Acme Tracker" })).status, 400)
  assert.equal((await asPriya("POST", `${path}/connectors`, { connectionId: tracker, rule: "allow" })).status, 400)
  assert.deepEqual(await policy(), before)
})

test("a collaborator is refused and someone the agent is not shared with cannot see it", async () => {
  const before = await policy()
  for (const call of [await asKim("POST", `${path}/connectors`, { connectionId: wiki }), await asKim("DELETE", `${path}/connectors/${tracker}`)]) {
    assert.deepEqual(refusal(call), [403, "personal_agent_forbidden"], summary(call))
  }
  for (const call of [await asLee("POST", `${path}/connectors`, { connectionId: wiki }), await asLee("DELETE", `${path}/connectors/${tracker}`)]) {
    assert.deepEqual(refusal(call), [404, "personal_agent_not_found"], summary(call))
  }
  for (const call of [await asDana("POST", `${path}/connectors`, { connectionId: wiki }), await asDana("DELETE", `${path}/connectors/${tracker}`)]) {
    assert.deepEqual(refusal(call), [404, "personal_agent_not_found"], summary(call))
  }
  assert.deepEqual(await policy(), before)
  assert.deepEqual(await pending(), [])
})

test("ids from another organization answer 404 and change nothing", async () => {
  const before = await policy()
  const theirsBefore = await policy(theirPath, asNoor)
  const eventsBefore = await connectorEvents()
  const foreignConnector = await asPriya("POST", `${path}/connectors`, { connectionId: elsewhere })
  assert.deepEqual(refusal(foreignConnector), [404, "personal_agent_connector_not_found"], summary(foreignConnector))
  assert.deepEqual(refusal(await asPriya("POST", `${path}/connectors`, { name: "Northstar Tracker" })), [404, "personal_agent_connector_not_found"])
  assert.deepEqual(refusal(await asPriya("DELETE", `${path}/connectors/${elsewhere}`)), [404, "personal_agent_connector_not_found"])
  assert.deepEqual(refusal(await asSam("POST", `${path}/connectors`, { connectionId: elsewhere })), [404, "personal_agent_connector_not_found"])
  assert.deepEqual(refusal(await asPriya("POST", `${theirPath}/connectors`, { connectionId: tracker })), [404, "personal_agent_not_found"])
  assert.deepEqual(refusal(await asPriya("DELETE", `${theirPath}/connectors/${elsewhere}`)), [404, "personal_agent_not_found"])
  assert.deepEqual(refusal(await asNoor("POST", `${path}/connectors`, { connectionId: elsewhere })), [404, "personal_agent_not_found"])
  assert.deepEqual(refusal(await asNoor("DELETE", `${path}/connectors/${tracker}`)), [404, "personal_agent_not_found"])
  assert.deepEqual(refusal(await asNoor("POST", `${theirPath}/connectors`, { connectionId: tracker })), [404, "personal_agent_connector_not_found"])
  assert.deepEqual(await policy(), before)
  assert.deepEqual(await policy(theirPath, asNoor), theirsBefore)
  assert.deepEqual(await connectorEvents(), eventsBefore)
})

test("a connector the owner cannot use, the organization blocks, or the agent must never use is refused", async () => {
  const before = await policy()
  const hidden = await asPriya("POST", `${path}/connectors`, { connectionId: payroll })
  assert.deepEqual(refusal(hidden), [404, "personal_agent_connector_not_found"], summary(hidden))
  const ownerCannot = await asSam("POST", `${path}/connectors`, { connectionId: payroll })
  assert.deepEqual(refusal(ownerCannot), [409, "personal_agent_connector_owner_unavailable"], summary(ownerCannot))
  const never = await asPriya("POST", `${path}/connectors`, { connectionId: archive })
  assert.deepEqual(refusal(never), [403, "personal_agent_connector_never"], summary(never))
  assert.deepEqual(refusal(await asSam("POST", `${path}/connectors`, { name: "Acme Archive" })), [403, "personal_agent_connector_never"])
  const blockedByOrg = await asDana("PUT", "/v1/org/personal-agent-policy", { toolPolicy: { connections: { [ledger]: "block" }, tools: {} } })
  assert.equal(blockedByOrg.status, 200, summary(blockedByOrg))
  const blocked = await asPriya("POST", `${path}/connectors`, { connectionId: ledger })
  assert.deepEqual(refusal(blocked), [403, "personal_agent_connector_blocked"], summary(blocked))
  assert.deepEqual(refusal(await asSam("POST", `${path}/connectors`, { connectionId: ledger })), [403, "personal_agent_connector_blocked"])
  assert.equal(typeof field(blocked.body, "message"), "string")
  assert.deepEqual(await policy(), before)
  assert.deepEqual(await pending(), [])
  assert.equal((await asDana("PUT", "/v1/org/personal-agent-policy", { toolPolicy: { connections: {}, tools: {} } })).status, 200)
})

test("a manager's change waits for the owner, and one that changes nothing asks for nothing", async () => {
  const before = await policy()
  const nothing = await asSam("DELETE", `${path}/connectors/${tracker}`)
  assert.equal(nothing.status, 200, summary(nothing))
  assert.equal(personalAgentConnectorChangeSchema.parse(nothing.body).changed, false)
  assert.deepEqual(await pending(), [])

  const asked = await asSam("POST", `${path}/connectors`, { connectionId: wiki })
  assert.equal(asked.status, 202, summary(asked))
  const requestId = text(field(asked.body, "request", "id"), "request id")
  assert.deepEqual(await policy(), before)
  assert.equal(await agentCanUse(wiki), false)
  const waiting = await pending()
  assert.deepEqual(waiting.map((request) => request.id), [requestId])
  assert.equal((await asSam("POST", `${path}/requests/${requestId}/decision`, { decision: "approve" })).status, 403)
  assert.deepEqual(await policy(), before)

  const approved = await asPriya("POST", `${path}/requests/${requestId}/decision`, { decision: "approve" })
  assert.equal(approved.status, 200, summary(approved))
  const after = await policy()
  assert.equal(after.connections[wiki], "allow")
  assert.equal(after.connections[tracker], "block")
  assert.deepEqual(after.tools, before.tools)
  assert.equal(await agentCanUse(wiki), true)

  const removal = await asSam("DELETE", `${path}/connectors/${wiki}`)
  assert.equal(removal.status, 202, summary(removal))
  const denied = await asPriya("POST", `${path}/requests/${text(field(removal.body, "request", "id"), "request id")}/decision`, { decision: "deny" })
  assert.equal(denied.status, 200, summary(denied))
  assert.equal((await policy()).connections[wiki], "allow")
})

test("two changes made at the same moment both land", async () => {
  const cleared = await asPriya("PATCH", path, { toolPolicy: { connections: {}, tools: {} } })
  assert.equal(cleared.status, 200, summary(cleared))
  const answers = await Promise.all([
    asPriya("POST", `${path}/connectors`, { connectionId: tracker }),
    asPriya("POST", `${path}/connectors`, { connectionId: wiki }),
    asPriya("POST", `${path}/connectors`, { connectionId: ledger }),
    asPriya("POST", `${path}/connectors`, { connectionId: tracker }),
  ])
  assert.deepEqual(answers.map((answer) => answer.status), [200, 200, 200, 200], answers.map(summary).join("\n"))
  assert.equal(answers.filter((answer) => field(answer.body, "changed") === true).length, 3)
  assert.deepEqual((await policy()).connections, { [tracker]: "allow", [wiki]: "allow", [ledger]: "allow" })
  const removed = await Promise.all([asPriya("DELETE", `${path}/connectors/${tracker}`), asPriya("POST", `${path}/connectors`, { connectionId: wiki }), asPriya("DELETE", `${path}/connectors/${ledger}`)])
  assert.deepEqual(removed.map((answer) => answer.status), [200, 200, 200], removed.map(summary).join("\n"))
  assert.deepEqual((await policy()).connections, { [tracker]: "block", [wiki]: "allow", [ledger]: "block" })
})

test("an archived agent answers 404", async () => {
  assert.equal((await asPriya("DELETE", path)).status, 200)
  assert.equal((await asPriya("POST", `${path}/connectors`, { connectionId: tracker })).status, 404)
  assert.equal((await asSam("DELETE", `${path}/connectors/${wiki}`)).status, 404)
})
