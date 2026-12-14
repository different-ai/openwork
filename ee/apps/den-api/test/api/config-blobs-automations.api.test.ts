import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectVersionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { CONFIG_BLOB_MAX_BYTES } from "@openwork/types/den/config-blobs"
import { bootDen, field, list, text, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_AUTOMATIONS_ENABLED: "true" } })
after(() => den.close())
const { client, db } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("An isolated MySQL test database is required")
const mysql = client
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const area = "members.automations"
const pausedNote = "Imported Desktop Automations arrive paused with no next run."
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

async function apply(api: Api, pending: Awaited<ReturnType<typeof review>>, expected = "applied") {
  status(await api("POST", `${pending.route}/apply`, { planHash: pending.hash }), 200)
  const result = await settle(api, pending.route)
  assert.equal(field(result, "changeRequest", "status"), expected)
  return field(result, "report")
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
  const automationPlan = list(field(first.plan, "areas")).find((section) => section.area === area)
  assert.equal(automationPlan?.reviewNote, pausedNote)
  const expiredItem = list(automationPlan?.items).find((item) => field(item, "blob", "name") === "Expired")
  assert.deepEqual(expiredItem?.reasons, ["warning: Past date. Reschedule to run."])
  const firstReport = await apply(dest, first)
  const closed = status(await dest("GET", `${first.route}/plan`), 200)
  assert.equal(list(field(closed, "plan", "areas")).find((section) => section.area === area)?.reviewNote, undefined)
  const firstSkips = list(field(firstReport, "automationReviewSkips"))
  assert.equal(firstSkips.reduce((total, item) => total + Number(item.count), 0), 2)
  assert.match(JSON.stringify(firstSkips), /A shared member.*Import again after they join/)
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
  assert.equal(field(edited, "automation", "state"), "inactive")
  assert.equal(field(edited, "automation", "nextDueAt"), null)
  const destRecipient = await den.join(target.owner, target.orgId, recipient)
  // A separately provisioned team is not ready when its roster includes a new
  // person, or when its entire original roster has yet to sync.
  const added = createDenTypeId("teamMember")
  await mysql.execute("INSERT INTO team_member (id, team_id, org_membership_id) VALUES (?,?,?)", [added, destTeam, destRecipient.memberId])
  const wider = await review(dest, blob)
  assert.match(JSON.stringify(wider.plan), /destination team has extra members/)
  await apply(dest, wider)
  assert.equal((await rows(b)).length, 1)
  await mysql.execute("DELETE FROM team_member WHERE team_id = ?", [destTeam])
  const empty = await review(dest, blob)
  assert.match(JSON.stringify(empty.plan), /an unverified roster/)
  await apply(dest, empty)
  assert.equal((await rows(b)).length, 1)
  await mysql.execute("INSERT INTO team_member (id, team_id, org_membership_id) VALUES (?,?,?)", [createDenTypeId("teamMember"), destTeam, destOwner.memberId])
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
  assert.equal(list(field(replay.plan, "areas")).find((section) => section.area === area)?.reviewNote, undefined)
  const replayReport = await apply(dest, replay)
  assert.deepEqual(list(field(replayReport, "automationReviewSkips")).map((item) => [item.count, item.alreadyImported]), [[3, true]])
  assert.equal((await rows(b)).length, 2)
})

test("an unexpected alias write failure rolls back the whole item and reports a failed run", async () => {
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
    const report = await apply(dest, pending, "failed")
    assert.equal(field(report, "counts", "failed"), 1)
    assert.equal(field(report, "counts", "skipped"), 0)
    assert.equal(field(report, "failure", "failure", "code"), "automation_import_failed")
    assert.deepEqual(await counts(), before)
  } finally { await mysql.query("DROP TRIGGER reject_test_automation_alias") }
  await apply(dest, await review(dest, blob))
  assert.equal((await rows(den.as(targetCreator, target.orgId))).length, 1)
})

test("an oversized Automation selection is never stored; a whole export retains its other areas", async () => {
  const source = await den.createOrg(await den.signUp("Export limit owner"), "Export size fixture")
  const api = den.as(source.owner, source.orgId)
  const baseline = status(await api("GET", "/v1/config-blobs/export"), 200)
  const originalScope = field(baseline, "scope")
  assert.ok(Array.isArray(originalScope) && originalScope.length > 0 && !originalScope.includes(area))
  const created = status(await api("POST", "/v1/api-keys", {
    name: "Other areas only", type: "config", scopes: ["config:export"], areas: ["settings.general"],
  }), 201)
  const key = text(field(created, "key"), "scoped Config token")
  const { getApiKeySessionById } = await import("../../src/api-keys.js")
  const configScope = await getApiKeySessionById(text(field(created, "apiKey", "id"), "config API key id"))
  assert.deepEqual(configScope?.configAreas, ["settings.general"], "database scope of test key")
  const restricted = await den.request(null, "GET", "/v1/config-blobs/export", { orgId: source.orgId, headers: { "x-api-key": key } })
  assert.equal(restricted.status, 200)
  assert.deepEqual(field(restricted.body, "scope"), ["settings.general"], "export scope with restricted key")
  assert.equal(restricted.headers.get("X-Config-Automations-Omitted"), "token-scope", "restricted export omission header")
  const modelProvider = await provider(source.orgId, source.owner.memberId, "export-limit-provider")
  const original = text(field(status(await api("POST", "/v1/automations", {
    name: "Large fixture template", instructions: "abcdefghij".repeat(9_900),
    model: { providerId: modelProvider, modelId: "fixture-model" },
    schedule: { kind: "daily", timezone: "UTC", hour: 10, minute: 30 },
  }), 201), "automation", "id"), "Automation ID")
  // Clone the encrypted fixture columns in MySQL without building a giant request.
  for (let i = 0; i < 54; i++) {
    const id = createDenTypeId("automation"), revision = createDenTypeId("automationRevision")
    await mysql.execute("INSERT INTO automation (id, organization_id, owner_member_id, name, state, current_revision_id) VALUES (?,?,?,?, 'inactive', ?)", [id, source.orgId, source.owner.memberId, `Large fixture ${i}`, revision])
    await mysql.execute(`INSERT INTO automation_revision (id, automation_id, version, instructions, schedule_kind, schedule_config, timezone, provider_id, model_id, action, execution_target, maximum_runtime_ms, digest)
      SELECT ?,?,1,instructions,schedule_kind,schedule_config,timezone,provider_id,model_id,action,execution_target,maximum_runtime_ms,digest FROM automation_revision WHERE automation_id=?`, [revision, id, original])
  }
  const records = async () => {
    const [exportRows] = await mysql.execute("SELECT id FROM config_blob_export WHERE organization_id = ? ORDER BY id", [source.orgId])
    return list(exportRows)
  }
  const before = await records()
  const tooLarge = status(await api("GET", `/v1/config-blobs/export?areas=${area}`), 413)
  assert.equal(field(tooLarge, "error"), "export_too_large")
  assert.equal(field(tooLarge, "message"), "Desktop Automations exceed the Config file limit and cannot be exported in one file.")
  const mixedTooLarge = status(await api("GET", `/v1/config-blobs/export?areas=settings.general,${area}`), 413)
  assert.equal(field(mixedTooLarge, "message"), field(tooLarge, "message"))
  assert.deepEqual(await records(), before)
  for (const format of ["auto", "zip"]) {
    const response = await api("GET", `/v1/config-blobs/export?format=${format}`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("X-Config-Automations-Omitted"), "size")
    if (format === "auto") {
      assert.deepEqual(field(response.body, "scope"), originalScope)
      assert.ok(list(field(response.body, "omitted")).some((item) => item.area === area))
    }
  }
})

test("whole export refuses to drop the size omission note at the exact byte limit", async () => {
  const source = await den.createOrg(await den.signUp("Boundary owner"), "Export boundary fixture")
  const api = den.as(source.owner, source.orgId)
  const path = "/v1/config-blobs/export"
  const reason = "Desktop Automations were left out because including them would exceed the file limit. Export Automations separately."
  const prettyBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2), "utf8")
  const withNotice = (value: object) => ({ ...value, omitted: [...list(field(value, "omitted")), { area, reason }] })
  const modelProvider = await provider(source.orgId, source.owner.memberId, "boundary-provider")
  for (const name of ["boundary-a", "boundary-b"]) {
    status(await api("POST", "/v1/plugins", {
      name, orgWide: true,
      components: [{ type: "skill", input: { rawSourceText: `---\nname: ${name}\ndescription: Synthetic boundary skill.\n---\n\nRead the fixture.` } }],
    }), 201)
  }
  const versions = await db.select({ id: ConfigObjectVersionTable.id, raw: ConfigObjectVersionTable.rawSourceText })
    .from(ConfigObjectVersionTable).where(eq(ConfigObjectVersionTable.organizationId, source.orgId))
  assert.equal(versions.length, 2)
  const [first, second] = versions
  assert.ok(first && second && typeof first.raw === "string" && typeof second.raw === "string")
  const setPadding = (id: typeof first.id, raw: string, bytes: number) => db.update(ConfigObjectVersionTable)
    .set({ rawSourceText: raw + "a".repeat(bytes) }).where(eq(ConfigObjectVersionTable.id, id))
  const baseline = status(await api("GET", path), 200)
  assert.ok(baseline && typeof baseline === "object")
  assert.equal(list(field(baseline, "areas", "plugins", "skills", "items")).length, 2)
  const noteBytes = prettyBytes(withNotice(baseline)) - prettyBytes(baseline)
  const totalPadding = CONFIG_BLOB_MAX_BYTES - prettyBytes(withNotice(baseline))
  const firstPadding = Math.floor(totalPadding / 2)
  const secondPadding = totalPadding - firstPadding
  await setPadding(first.id, first.raw, firstPadding)
  await setPadding(second.id, second.raw, secondPadding)
  const bare = status(await api("GET", path), 200)
  assert.ok(bare && typeof bare === "object")
  assert.equal(prettyBytes(bare), CONFIG_BLOB_MAX_BYTES - noteBytes)
  assert.equal(prettyBytes(withNotice(bare)), CONFIG_BLOB_MAX_BYTES)
  await create(api, "Boundary Automation", modelProvider)

  const fits = await api("GET", path)
  const blob = status(fits, 200)
  assert.equal(prettyBytes(blob), CONFIG_BLOB_MAX_BYTES)
  assert.deepEqual(list(field(blob, "omitted")).filter((entry) => entry.area === area), [{ area, reason }])
  assert.equal(fits.headers.get("X-Config-Automations-Omitted"), "size")

  for (const extra of [1, noteBytes + 1]) {
    await setPadding(second.id, second.raw, secondPadding + extra)
    const refused = await api("GET", path)
    const error = status(refused, 413)
    assert.equal(field(error, "error"), "export_too_large")
    assert.equal(field(error, "bytes"), CONFIG_BLOB_MAX_BYTES + extra)
    assert.equal(field(error, "message"), "This export exceeds the Config file limit. Export fewer areas at a time.")
    assert.equal(refused.headers.get("Content-Disposition"), null)
    assert.equal(refused.headers.get("X-Config-Automations-Omitted"), null)
  }
})

test("importing an Automation shared with everyone requires the applying member's share permission", async () => {
  const source = await den.createOrg(await den.signUp("Sharing source"), "Sharing source")
  const target = await den.createOrg(await den.signUp("Sharing target"), "Sharing target")
  const automationOwner = await den.join(target.owner, target.orgId, source.owner)
  const importer = await den.newMember(target.owner, target.orgId, "Config importer")
  const src = den.as(source.owner, source.orgId), dest = den.as(target.owner, target.orgId)
  const limited = den.as(importer, target.orgId), asOwner = den.as(automationOwner, target.orgId)
  const teamId = await den.createTeam(target.owner, target.orgId, "Config importers", [importer.memberId])
  const role = status(await dest("POST", "/v1/permissions/sets", {
    name: "Config without organization sharing", teamIds: [teamId],
    permissions: [
      { key: "sharing.manage_all", status: "allow" }, { key: "sharing.share_org_wide", status: "deny" },
      { key: "llm_providers.view", status: "allow" }, { key: "llm_providers.update", status: "allow" },
    ],
  }), 201)
  const setId = text(field(role, "set", "id"), "Config importer role ID")
  const changeSharePermission = async (permission: "allow" | "deny") => status(await dest("PUT", `/v1/permissions/sets/${setId}/permissions`, {
    changes: [{ key: "sharing.share_org_wide", status: permission }],
  }), 200)
  const srcProvider = await provider(source.orgId, source.owner.memberId, "sharing-check")
  await provider(target.orgId, target.owner.memberId, "sharing-check")
  const shared = await create(src, "Everyone", srcProvider)
  status(await src("PUT", `/v1/automations/${shared}/sharing`, { orgWide: true, memberIds: [], teamIds: [] }), 200)
  const blob = status(await src("GET", `/v1/config-blobs/export?areas=${area}`), 200)
  const skipMessage = "Shared with everyone. You need the Share with everyone permission to import this Automation."

  const denied = await review(limited, blob)
  assert.equal(field(denied.plan, "summary", "create"), 0)
  assert.equal(field(denied.plan, "summary", "skip"), 1)
  assert.equal(list(field(denied.plan, "areas")).find((section) => section.area === area)?.reviewNote, undefined)
  assert.ok(JSON.stringify(denied.plan).includes(skipMessage))
  await apply(limited, denied)
  assert.equal((await rows(asOwner)).length, 0)

  await changeSharePermission("allow")
  const allowed = await review(limited, blob)
  assert.equal(field(allowed.plan, "summary", "create"), 1, JSON.stringify(allowed.plan))
  assert.ok(JSON.stringify(allowed.plan).includes("Everyone in this organization will be able to read this prompt. Leave this item out of the change to skip importing it."))
  status(await limited("POST", `${allowed.route}/apply`, { planHash: allowed.hash }), 200)
  await changeSharePermission("deny")
  const applied = await settle(limited, allowed.route)
  assert.equal(field(applied, "changeRequest", "status"), "applied")
  assert.equal(field(applied, "report", "counts", "skipped"), 1)
  assert.ok(JSON.stringify(field(applied, "report", "items")).includes(skipMessage))
  assert.equal((await rows(asOwner)).length, 0)

  await apply(dest, await review(dest, blob))
  const [item] = await rows(asOwner)
  const id = text(field(item, "automation", "id"), "imported Automation")
  assert.equal(field(status(await asOwner("GET", `/v1/automations/${id}/sharing`), 200), "orgWide"), true)
})
