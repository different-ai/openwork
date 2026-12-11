import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_AUTOMATIONS_ENABLED: "true" } })
after(() => den.close())
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("An isolated MySQL test database is required")
const mysql = client
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const area = "members.automations"
const fixturePrompt = "Synthetic automation instructions."

function status(call: Call, expected: number) {
  assert.equal(call.status, expected, `request error: ${field(call.body, "error") ?? "none"}`)
  return call.body
}

type Api = ReturnType<typeof den.as>
async function settle(api: Api, route: string) {
  for (let i = 0; i < 30; i++) {
    await runConfigBlobWorkerOnce()
    const result = status(await api("GET", route), 200)
    if (!["uploaded", "analyzing", "queued", "applying"].includes(String(field(result, "changeRequest", "status")))) return result
  }
  throw new Error("Config change did not settle")
}

async function review(api: Api, blob: unknown) {
  const queued = status(await api("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" }), 202)
  const route = `/v1/config-blobs/change-requests/${text(field(queued, "changeRequest", "id"), "request ID")}`
  assert.equal(field(await settle(api, route), "changeRequest", "status"), "needs_review")
  const { body } = await api("GET", `${route}/plan`)
  const plan = field(body, "plan")
  assert.equal(field(plan, "summary", "blocking"), 0)
  assert.ok(!JSON.stringify(plan).includes(fixturePrompt))
  return { route, plan, hash: text(field(plan, "planHash"), "plan hash") }
}

async function apply(api: Api, pending: Awaited<ReturnType<typeof review>>) {
  status(await api("POST", `${pending.route}/apply`, { planHash: pending.hash }), 200)
  assert.equal(field(await settle(api, pending.route), "changeRequest", "status"), "applied")
}

async function provider(orgId: string, memberId: string, key: string) {
  const id = createDenTypeId("llmProvider")
  await mysql.execute("INSERT INTO llm_provider (id, organization_id, created_by_org_membership_id, external_key, provider_id, source, name, provider_config) VALUES (?,?,?,?,?,'custom',?,'{}')", [id, orgId, memberId, key, "fixture-type", key])
  await mysql.execute("INSERT INTO llm_provider_model (id, llm_provider_id, model_id, name, model_config) VALUES (?,?, 'fixture-model', 'Fixture', '{}')", [createDenTypeId("llmProviderModel"), id])
  await mysql.execute("INSERT INTO llm_provider_access (id, llm_provider_id) VALUES (?,?)", [createDenTypeId("llmProviderAccess"), id])
  return id
}

async function team(orgId: string, memberId: string) {
  const id = createDenTypeId("team")
  await mysql.execute("INSERT INTO team (id, organization_id, name) VALUES (?,?,?)", [id, orgId, "Provisioned team"])
  await mysql.execute("INSERT INTO team_member (id, team_id, org_membership_id) VALUES (?,?,?)", [createDenTypeId("teamMember"), id, memberId])
  return id
}

async function create(api: Api, name: string, providerId: string) {
  return text(field(status(await api("POST", "/v1/automations", {
    name, instructions: fixturePrompt, model: { providerId, modelId: "fixture-model" }, schedule: { kind: "daily", timezone: "UTC", hour: 10, minute: 30 },
  }), 201), "automation", "id"), "Automation ID")
}

async function rows(api: Api) { return list(field(status(await api("GET", "/v1/automations"), 200), "items")) }

test("Desktop Config migration skips missing audiences and imports once, paused, with the exact audience", async () => {
  const source = await den.createOrg(await den.signUp("Automation source"), "Automation source")
  const target = await den.createOrg(await den.signUp("Automation target"), "Automation target")
  const creator = await den.newMember(source.owner, source.orgId, "Automation creator")
  const recipient = await den.newMember(source.owner, source.orgId, "Automation recipient")
  const destOwner = await den.join(target.owner, target.orgId, creator)
  const src = den.as(source.owner, source.orgId), dest = den.as(target.owner, target.orgId)
  const a = den.as(creator, source.orgId), b = den.as(destOwner, target.orgId)
  const sourceProvider = await provider(source.orgId, source.owner.memberId, "intended")
  await provider(source.orgId, source.owner.memberId, "other")
  await provider(target.orgId, target.owner.memberId, "other")
  const destProvider = await provider(target.orgId, target.owner.memberId, "intended")
  const sourceTeam = await team(source.orgId, creator.memberId)
  const destTeam = await team(target.orgId, destOwner.memberId)
  assert.notEqual(sourceTeam, destTeam)
  const shared = await create(a, "Team-bound", sourceProvider)
  status(await a("PUT", `/v1/automations/${shared}/sharing`, { orgWide: false, memberIds: [recipient.memberId], teamIds: [sourceTeam] }), 200)
  const expired = await create(a, "Expired", sourceProvider)
  const schedule = { kind: "once", timezone: "UTC", at: Date.now() - 86_400_000 }
  await mysql.execute("UPDATE automation_revision SET schedule_kind='once', schedule_config=? WHERE automation_id=?", [JSON.stringify(schedule), expired])
  const everyone = await create(src, "Explicit everyone", sourceProvider)
  status(await src("PUT", `/v1/automations/${everyone}/sharing`, { orgWide: true, memberIds: [], teamIds: [] }), 200)
  assert.ok(!JSON.stringify(status(await dest("GET", "/v1/config-blobs/export"), 200)).includes(area))
  const blob = status(await src("GET", `/v1/config-blobs/export?areas=${area}`), 200)
  const first = await review(dest, blob)
  assert.match(JSON.stringify(first.plan), /A shared member.*Import again after they join/)
  assert.match(JSON.stringify(first.plan), /owner is not an active member/)
  await apply(dest, first)
  const [initial] = await rows(b)
  const imported = text(field(initial, "automation", "id"), "imported Automation")
  assert.equal(field(initial, "automation", "ownerMemberId"), destOwner.memberId)
  assert.equal(field(initial, "automation", "state"), "inactive")
  assert.equal(field(initial, "automation", "nextDueAt"), null)
  assert.equal(field(initial, "revision", "schedule", "at"), schedule.at)
  assert.equal(field(initial, "revision", "action", "model", "providerId"), destProvider)
  status(await dest("GET", `/v1/automations/${imported}`), 404)
  status(await a("GET", `/v1/automations/${imported}`), 404)
  status(await b("PATCH", `/v1/automations/${imported}`, { name: "Edited at destination", schedule: { kind: "daily", timezone: "UTC", hour: 12, minute: 0 } }), 200)
  const edited = status(await b("GET", `/v1/automations/${imported}`), 200)
  assert.equal(field(edited, "automation", "state"), "active")
  const destRecipient = await den.join(target.owner, target.orgId, recipient)
  const destEveryone = await den.join(target.owner, target.orgId, source.owner)
  await apply(dest, await review(dest, blob))
  assert.deepEqual(status(await b("GET", `/v1/automations/${imported}`), 200), edited)
  const restored = (await rows(b)).find((item) => field(item, "automation", "name") === "Team-bound")
  const restoredId = text(field(restored, "automation", "id"), "shared Automation")
  assert.deepEqual(status(await b("GET", `/v1/automations/${restoredId}/sharing`), 200), { orgWide: false, memberIds: [destRecipient.memberId], teamIds: [destTeam] })
  const c = den.as(destEveryone, target.orgId)
  const everyoneId = text(field((await rows(c))[0], "automation", "id"), "org-wide Automation")
  assert.deepEqual(status(await c("GET", `/v1/automations/${everyoneId}/sharing`), 200), { orgWide: true, memberIds: [], teamIds: [] })
  const replay = await review(dest, blob)
  assert.equal(field(replay.plan, "summary", "create"), 0)
  await apply(dest, replay)
  assert.equal((await rows(b)).length, 2)
})

test("an alias write failure rolls back the whole item and leaves the request applied with a skip", async () => {
  const source = await den.createOrg(await den.signUp("Rollback source"), "Rollback source")
  const target = await den.createOrg(await den.signUp("Rollback target"), "Rollback target")
  const creator = await den.newMember(source.owner, source.orgId, "Rollback creator")
  const targetCreator = await den.join(target.owner, target.orgId, creator)
  const src = den.as(source.owner, source.orgId), dest = den.as(target.owner, target.orgId)
  const sourceProvider = await provider(source.orgId, source.owner.memberId, "rollback")
  await provider(target.orgId, target.owner.memberId, "rollback")
  const creatorApi = den.as(creator, source.orgId)
  const item = await create(creatorApi, "Rollback fixture", sourceProvider)
  status(await creatorApi("PUT", `/v1/automations/${item}/sharing`, { orgWide: false, memberIds: [source.owner.memberId], teamIds: [] }), 200)
  await den.join(target.owner, target.orgId, source.owner)
  const blob = status(await src("GET", `/v1/config-blobs/export?areas=${area}`), 200)
  const pending = await review(dest, blob)
  const counts = async () => Promise.all(["automation", "automation_revision", "automation_share", "config_blob_alias"].map(async (table) => {
    const [count] = await mysql.execute(`SELECT COUNT(*) AS n FROM ${table}`)
    return list(count)[0]?.n
  }))
  const before = await counts()
  await mysql.query("CREATE TRIGGER reject_test_automation_alias BEFORE INSERT ON config_blob_alias FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic alias failure'")
  try {
    await apply(dest, pending)
    assert.deepEqual(await counts(), before)
  } finally { await mysql.query("DROP TRIGGER reject_test_automation_alias") }
  await apply(dest, await review(dest, blob))
  assert.equal((await rows(den.as(targetCreator, target.orgId))).length, 1)
})
