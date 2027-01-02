import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { OrgDefaultModelTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { DEFAULT_MODEL_EVERYONE_SCOPE } from "@openwork/types/den/default-model"
import { bootDen, field, summary, text } from "./harness.js"

const den = await bootDen({ productionLike: true })
after(() => den.close())
const settings = "/v1/org/default-model"
const everyone = `${settings}/everyone`
const personal = "/v1/me/chat-model"

async function addModel(call: ReturnType<typeof den.as>) {
  const created = await call("POST", "/v1/llm-providers", {
    name: "Example provider", source: "custom", allMembers: true, memberIds: [], teamIds: [],
    apiKey: "fixture-key",
    customConfig: {
      id: "example-provider", name: "Example provider", npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:9/v1" }, env: ["EXAMPLE_MODEL_KEY"],
      models: [{ id: "example-model", name: "Example model", tool_call: true }],
    },
  })
  assert.equal(created.status, 201, summary(created))
  return { providerId: text(field(created.body, "llmProvider", "id"), "provider id"), modelId: "example-model" }
}

test("everyone defaults stay separate by organization and are visible immediately on repeated saves", async () => {
  const first = await den.createOrg(await den.signUp("First owner"), "First organization")
  const second = await den.createOrg(await den.signUp("Second owner"), "Second organization")
  const firstOwner = den.as(first.owner, first.orgId)
  const secondOwner = den.as(second.owner, second.orgId)
  const firstModel = await addModel(firstOwner)
  const secondModel = await addModel(secondOwner)
  const otherSave = await secondOwner("PUT", everyone, { model: secondModel })
  assert.equal(otherSave.status, 200, summary(otherSave))
  assert.deepEqual(field(otherSave.body, "everyone"), secondModel)

  const { db } = await import("../../src/db.js")
  const scope = and(
    eq(OrgDefaultModelTable.organizationId, normalizeDenTypeId("organization", first.orgId)),
    eq(OrgDefaultModelTable.scopeKey, DEFAULT_MODEL_EVERYONE_SCOPE),
  )
  const ids = { id: OrgDefaultModelTable.id }
  assert.ok(den.production)
  await den.production.freeze()
  try {
    const save = await firstOwner("PUT", everyone, { model: firstModel })
    assert.equal(save.status, 200, summary(save))
    assert.deepEqual(field(save.body, "everyone"), firstModel)
    const read = await firstOwner("GET", settings)
    assert.equal(read.status, 200, summary(read))
    assert.deepEqual(field(read.body, "everyone"), firstModel)
    assert.deepEqual(await db.select(ids).from(OrgDefaultModelTable).where(scope), [], "replica still predates the save")
    const rows = await db.$primary.select(ids).from(OrgDefaultModelTable).where(scope)
    assert.equal(rows.length, 1)

    const repeat = await firstOwner("PUT", everyone, { model: firstModel })
    assert.equal(repeat.status, 200, summary(repeat))
    assert.deepEqual(field(repeat.body, "everyone"), firstModel)
    assert.deepEqual(await db.$primary.select(ids).from(OrgDefaultModelTable).where(scope), rows)

    const otherRead = await secondOwner("GET", settings)
    assert.equal(otherRead.status, 200, summary(otherRead))
    assert.deepEqual(field(otherRead.body, "everyone"), secondModel)
    const outside = den.as(second.owner, first.orgId)
    for (const denied of [await outside("GET", settings), await outside("PUT", everyone, { model: null })]) {
      assert.equal(denied.status, 404, summary(denied))
      assert.equal(field(denied.body, "error"), "organization_not_found")
    }
    const retained = await firstOwner("GET", settings)
    assert.equal(retained.status, 200, summary(retained))
    assert.deepEqual(field(retained.body, "everyone"), firstModel)
  } finally {
    await den.production.thaw()
  }
})

test("personal choices are scoped, checked, paused under a lock and restored on unlock", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Defaults owner"), "Chat defaults")
  const member = await den.newMember(owner, orgId, "Chat member")
  const team = await den.createTeam(owner, orgId, "Support", [member.memberId])
  const admin = den.as(owner, orgId)
  const me = den.as(member, orgId)
  const model = await addModel(admin)
  const foreign = await den.createOrg(await den.signUp("Other owner"), "Other defaults")
  const other = await addModel(den.as(foreign.owner, foreign.orgId))
  const config = async (call: typeof me) => {
    const result = await call("GET", "/v1/me/desktop-config")
    assert.equal(result.status, 200, summary(result))
    return result.body
  }
  assert.equal((await me("PUT", personal, { model })).status, 404)
  assert.equal((await admin("PUT", everyone, { model, locked: true })).status, 404)
  assert.equal(field(await config(me), "chatModelDefaults"), undefined)
  const enabled = await den.setFeature(orgId, "chatModelDefaults", true)
  assert.equal(enabled.status, 200, summary(enabled))
  assert.equal((await me("PUT", personal, { model: other })).status, 400)
  assert.equal((await me("PUT", personal, { model, memberId: owner.memberId })).status, 400)
  assert.equal((await me("PUT", personal, { model, locked: true })).status, 400)
  assert.equal((await me("PUT", everyone, { model, locked: true })).status, 403)
  assert.equal((await admin("PUT", `${settings}/teams/${team}`, { model, locked: true })).status, 400)
  assert.equal((await admin("PUT", everyone, { model: null, locked: true })).status, 400)
  const save = await me("PUT", personal, { model })
  assert.equal(save.status, 200, summary(save))
  assert.equal(field(await config(me), "defaultModel", "source"), "personal")
  assert.equal(field(await config(admin), "chatModelDefaults", "personal"), null)
  const lock = await admin("PUT", everyone, { model, locked: true })
  assert.equal(lock.status, 200, summary(lock))
  assert.equal(field(lock.body, "locked"), true)
  const paused = await config(me)
  assert.equal(field(paused, "defaultModel", "source"), "organization")
  assert.deepEqual(field(paused, "chatModelDefaults"), { locked: true, personal: model })
  assert.equal((await me("PUT", personal, { model: null })).status, 403)
  assert.equal((await admin("PUT", everyone, { model, locked: false })).status, 200)
  assert.equal(field(await config(me), "defaultModel", "source"), "personal")
  assert.equal((await me("PUT", personal, { model: null })).status, 200)
  assert.equal(field(await config(me), "defaultModel", "source"), "organization")
})
