import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
const teams = ["team-a", "team-b", "team-c"]
const users = new Map<string, string>()
const proxy = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://fixture")
  const body: unknown = raw ? JSON.parse(raw) : null
  const email = url.searchParams.get("user_email") ?? ""
  const team = users.get(email)
  const result = url.pathname === "/v1/models" ? { data: [{ id: "shared-alias" }] }
    : url.pathname === "/model_group/info" ? { data: [{ model_group: "shared-alias", supports_function_calling: true, max_input_tokens: 128000, max_output_tokens: 8192 }] }
    : url.pathname === "/team/list" ? teams.map(team_id => ({ team_id, team_alias: team_id, models: ["shared-alias"] }))
    : url.pathname === "/user/list" ? { users: team ? [{ user_id: team, user_email: email, teams: [team], models: [] }] : [] }
    : url.pathname === "/key/generate" ? { key: `fixture-key-${field(body, "team_id")}`, token_id: `fixture-token-${field(body, "team_id")}` }
    : url.pathname === "/key/delete" ? { deleted_keys: [] } : null
  response.writeHead(result === null ? 404 : 200, { "content-type": "application/json" }).end(JSON.stringify(result))
})
const den = await bootDen({ env: {
  GATEWAY_ENABLED: "true", GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:8791", GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:8791",
  GATEWAY_EGRESS_ALLOWED_ORIGINS: proxy.url, DEN_WORKBOT_URL: "http://localhost:3020",
} })
after(async () => { await den.close(); await proxy.close(); restoreCatalog() })

test("Workbot uses each authorized team route for one shared LiteLLM alias", async () => {
  const org = await den.createOrg(await den.signUp("Fixture Owner"), "Fixture workspace")
  const people = [org.owner, await den.newMember(org.owner, org.orgId, "Fixture Member B"), await den.newMember(org.owner, org.orgId, "Fixture Member C")]
  people.forEach((person, index) => users.set(person.email, teams[index]))
  const owner = den.as(org.owner, org.orgId)
  const created = await owner("POST", "/v1/inference-providers/litellm", { name: "Fixture LiteLLM", baseUrl: proxy.url, mode: "issued", apiKey: "fixture-admin-key", allMembers: true })
  assert.equal(created.status, 201, summary(created))
  const providerId = text(field(created.body, "inferenceProvider", "id"), "provider id")
  const groups = list(field(created.body, "inferenceProvider", "modelGroups"))
  assert.equal(groups.filter(group => list(group.models).length || Array.isArray(group.modelIds) && group.modelIds.length).length, 1, "identical model sets share one group")
  assert.equal(field(created.body, "sync", "issued", "keys"), 3)

  const aliases: string[] = []
  for (const person of people) {
    const catalog = await den.as(person, org.orgId)("GET", "/v1/inference-providers")
    assert.equal(catalog.status, 200, summary(catalog))
    const provider = list(field(catalog.body, "inferenceProviders")).find(entry => entry.id === providerId)
    aliases.push(text(list(provider?.models)[0]?.id, "member model alias"))
  }
  assert.equal(new Set(aliases).size, 3, "team keys have distinct credential-set wire IDs")
  const saved = await owner("PUT", "/v1/org/workbot-settings", { model: aliases[0] })
  assert.equal(saved.status, 200, summary(saved))
  const tokens = await Promise.all(people.map(person => den.mintMcpToken(person, org.orgId)))
  const run = (index: number) => den.request(tokens[index], "POST", "/v1/workbot/run-token", { body: { model: aliases[0] } })
  const before = await run(1)
  assert.equal(before.status, 403, summary(before))
  assert.equal(field(before.body, "reason"), "gateway_member_access_missing")
  assert.equal((await den.setFeature(org.orgId, "workbotLitellmMemberModel", true)).status, 200)
  for (const index of [0, 1, 2]) {
    const turn = await run(index)
    assert.equal(turn.status, 200, summary(turn))
    assert.equal(field(turn.body, "modelAccess", "model") ?? aliases[0], aliases[index])
    assert.equal(field(turn.body, "modelAccess", "protocol"), "openai")
  }
  const grants = await owner("GET", `/v1/inference-providers/${providerId}/access-grants`)
  assert.equal(grants.status, 200, summary(grants))
  const ownGrants = list(field(grants.body, "accessGrants")).filter(grant => field(grant, "audience", "memberId") === people[1].memberId)
  assert.ok(ownGrants.length)
  for (const grant of ownGrants) {
    const removed = await owner("DELETE", `/v1/inference-providers/${providerId}/access-grants/${grant.id}`)
    assert.equal(removed.status, 204, summary(removed))
  }
  assert.equal((await run(1)).status, 403, "revoked member cannot borrow another team's route")
  assert.equal((await run(2)).status, 200, "another member's grant is unchanged")
  assert.equal((await den.setFeature(org.orgId, "workbotLitellmMemberModel", false)).status, 200)
  assert.equal((await run(2)).status, 403, "kill switch restores exact-route checks")
})
