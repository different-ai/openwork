import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, isRecord, startFakeHttpServer, startFakeMcpServer, summary, text } from "./harness.js"

type Captured = { path: string; event: string; distinctId: string; properties: Record<string, unknown>; raw: string }

const captured: Captured[] = []
const posthog = await startFakeHttpServer((request, body, response) => {
  const parsed: unknown = JSON.parse(body)
  const properties = field(parsed, "properties")
  captured.push({
    path: request.url ?? "",
    event: text(field(parsed, "event"), "event name"),
    distinctId: text(field(parsed, "distinct_id"), "distinct id"),
    properties: isRecord(properties) ? properties : {},
    raw: body,
  })
  response.statusCode = 200
  response.end("{}")
})
const den = await bootDen({ env: { POSTHOG_KEY: "phc_api_test_key", POSTHOG_HOST: posthog.url } })
const service = await startFakeMcpServer({ tools: [{ name: "team_status", description: "Status", text: "ok" }] })
after(async () => {
  await service.close()
  await den.close()
  await posthog.close()
})

async function eventsNamed(event: string, organizationId: string, count = 1): Promise<Captured[]> {
  const matching = () => captured.filter((entry) => entry.event === event && entry.properties.organization_id === organizationId)
  const deadline = Date.now() + 5_000
  while (matching().length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  const found = matching()
  assert.equal(found.length, count, `expected ${count} ${event}, saw ${captured.map((entry) => entry.event).join(", ")}`)
  return found
}

const ownerName = "Priya Productowner"
const orgName = "Quietly Named Workspace"
const owner = await den.signUp(ownerName)
const org = await den.createOrg(owner, orgName)
const invitedEmail = `joining-teammate+${den.stamp}@example.test`

test("creating an organization is reported under the creator's user id", async () => {
  const [created] = await eventsNamed("den_organization_created", org.orgId)
  assert.equal(created.path, "/i/v0/e/")
  assert.equal(created.distinctId, owner.userId)
  assert.deepEqual(created.properties, {
    kind: "created",
    organization_id: org.orgId,
    source_app: "den-api",
    $geoip_disable: true,
  })
})

test("an invite is reported when sent and again when the person joins", async () => {
  const invited = await den.request(owner.token, "POST", "/v1/invitations", { orgId: org.orgId, body: { email: invitedEmail, role: "member" } })
  assert.ok(invited.status < 300, summary(invited))
  const [sent] = await eventsNamed("den_invite_sent", org.orgId)
  assert.equal(sent.distinctId, owner.userId)
  assert.equal(sent.properties.role, "member")
  assert.equal(sent.properties.refreshed, false)

  const person = await den.signUp("Joining Teammate", invitedEmail)
  const accepted = await den.request(person.token, "POST", "/v1/orgs/invitations/accept", { body: { id: text(field(invited.body, "inviteToken"), "invite token") } })
  assert.ok(accepted.status < 300, summary(accepted))
  const [joined] = await eventsNamed("den_invite_accepted", org.orgId)
  assert.equal(joined.distinctId, person.userId)
  assert.equal(joined.properties.role, "member")
  assert.equal(typeof joined.properties.seconds_since_invite, "number")
})

test("a skill someone writes is reported with where it came from", async () => {
  const source = "---\nname: weekly-notes\ndescription: Help with weekly notes.\n---\n\nSummarize this week's notes."
  const created = await den.as(org.owner, org.orgId)("POST", "/v1/config-objects", { type: "skill", sourceMode: "cloud", input: { rawSourceText: source } })
  assert.equal(created.status, 201, summary(created))
  const [skill] = await eventsNamed("den_skill_created", org.orgId)
  assert.equal(skill.distinctId, owner.userId)
  assert.equal(skill.properties.source, "cloud")
})

test("a connector a person typed in is reported as custom, and its key as connected", async () => {
  const created = await den.as(org.owner, org.orgId)("POST", "/v1/mcp-connections", {
    name: "Secret Internal Tracker",
    url: `${service.url}/mcp`,
    authType: "apikey",
    credentialMode: "per_member",
    access: { orgWide: true },
  })
  assert.equal(created.status, 200, summary(created))
  const [added] = await eventsNamed("den_connector_added", org.orgId)
  assert.equal(added.distinctId, owner.userId)
  assert.deepEqual(added.properties, {
    connector: "custom",
    auth_type: "apikey",
    credential_mode: "per_member",
    source: "direct",
    organization_id: org.orgId,
    source_app: "den-api",
    $geoip_disable: true,
  })

  const connectionId = text(field(created.body, "id"), "connection id")
  const key = await den.as(org.owner, org.orgId)("PUT", `/v1/mcp-connections/${connectionId}/my-credential`, { apiKey: "member-key-not-for-analytics" })
  assert.ok(key.status < 300, summary(key))
  const [connected] = await eventsNamed("den_connector_account_connected", org.orgId)
  assert.equal(connected.distinctId, owner.userId)
  assert.equal(connected.properties.connector, "custom")
  assert.equal(connected.properties.method, "apikey")
})

test("no event carries an email, a name, a URL or a key", async () => {
  await eventsNamed("den_connector_account_connected", org.orgId)
  assert.ok(captured.length >= 6, `only ${captured.length} events captured`)
  const forbidden = [
    "@",
    den.stamp,
    ownerName,
    "Joining Teammate",
    orgName,
    "weekly-notes",
    "Secret Internal Tracker",
    service.url,
    "member-key-not-for-analytics",
    "http://",
    "https://",
  ]
  for (const entry of captured) {
    for (const value of forbidden) {
      assert.equal(entry.raw.includes(value), false, `${entry.event} carries ${JSON.stringify(value)}`)
    }
  }
})
