import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, sha256, verifyExtensionRelease } from "@openwork/types/extensions"
import { createDenDb } from "../src/client.ts"
import { nativePersistentApproval, persistentApproval, requestBehaviorApprovals } from "../src/persistent-approval.ts"

const actor = {
  organizationId: createDenTypeId("organization"),
  orgMembershipId: createDenTypeId("member"),
  userId: createDenTypeId("user"),
}
const manifest = await verifyExtensionRelease({
  format: 1, id: "persistent", name: "Persistent", version: "1.0.0", permissions: [], requiredPermissions: [],
  variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h" }],
})
const digest = await extensionDigest(manifest)
const pin = "persistent:3:" + digest
const audience = { mode: "members", members: [actor.orgMembershipId] }
const release = [manifest.id, 3, digest, manifest, audience, 0]

function fixture() {
  const { db, client, readClient } = createDenDb({
    mode: "planetscale",
    planetscale: { host: "db.example.invalid", username: "fixture", password: "fixture" },
    readReplica: { username: "reader", password: "fixture" },
  })
  assert.ok(readClient)
  const state: {
    member: boolean
    metadata: unknown
    native?: string
    organizationFlag?: boolean
    memberFlag?: boolean
    killed?: boolean
    unavailable?: boolean
    rows: unknown[][]
  } = { member: true, metadata: null, rows: [release] }
  const queries: string[] = []
  const overrides = (grant: boolean | undefined) => grant === undefined ? [] : [["openworkModules", grant]]
  const result = (query: string, args: unknown[]) => {
    if (query.includes("from `gateway_providers`")) {
      return state.native ? [["openai", {}, { persistentReasoning: state.native }, "gpt-6.3-astra", {}, null]] : []
    }
    if (query.includes("from `member`")) {
      return state.member && args.includes(actor.organizationId) && args.includes(actor.orgMembershipId) ? [[actor.userId, state.metadata]] : []
    }
    if (query.includes("from `feature_rollout`")) {
      if (state.unavailable) throw new Error("Flags unavailable")
      return state.killed ? [["openworkModules", true, true]] : []
    }
    if (query.includes("from `organization_feature`")) return overrides(state.organizationFlag)
    if (query.includes("from `member_feature`") && args.includes(actor.userId)) return overrides(state.memberFlag)
    if (query.includes("from `extension_installations`") && args.includes(actor.organizationId)) return state.rows
    throw new Error("Unexpected query")
  }
  Object.assign(client, {
    async execute(query: string, args: unknown[]) {
      queries.push(query)
      return { rows: result(query, args) }
    },
  })
  Object.assign(readClient, { async execute() { throw new Error("Replica read") } })
  return { db, state, queries }
}

test("the primary live member, flag and exact reviewed installation determine a scoped variant", async () => {
  for (const deployment of ["cloud", "self_hosted"] as const) {
    const { db, state, queries } = fixture()
    const features = { deployment, locks: {} }
    const read = () => persistentApproval(db, features, actor)
    assert.equal(await read(), undefined)
    assert.ok(!queries.some(query => query.includes("extension_installations")))
    state.memberFlag = true
    const expected = { pin, variant: "ow_persist_" + (await sha256([actor.organizationId, actor.orgMembershipId, pin].join(":"))).slice(0, 24) }
    assert.deepEqual(await read(), expected)
    assert.ok(queries.some(query => query.includes("removed_at") && query.includes("is_setup_agent")))
    assert.ok(queries.some(query => query.includes("extension_installations") && query.includes("JSON_EXTRACT")))
    assert.equal(await persistentApproval(db, features, { ...actor, userId: createDenTypeId("user") }), undefined)
    assert.equal(await persistentApproval(db, features, { ...actor, orgMembershipId: createDenTypeId("member") }), undefined)
    assert.equal(await persistentApproval(db, features, { ...actor, organizationId: createDenTypeId("organization") }), undefined)
    assert.equal(await persistentApproval(db, { deployment, locks: { openworkModules: false } }, actor), undefined)
    state.killed = true
    assert.equal(await read(), undefined)
    state.killed = false
    state.organizationFlag = true
    state.memberFlag = false
    assert.equal(await read(), undefined)
    state.memberFlag = undefined
    assert.deepEqual(await read(), expected)
    state.unavailable = true
    assert.equal(await read(), undefined)
    state.unavailable = false
    state.metadata = { deletionInProgress: true }
    assert.equal(await read(), undefined)
    state.metadata = {}
    state.member = false
    assert.equal(await read(), undefined)
  }
})

test("conflicts, removal, malformed releases, client code and digest drift withdraw the variant", async () => {
  const { db, state } = fixture()
  state.organizationFlag = true
  const read = () => persistentApproval(db, { deployment: "cloud", locks: {} }, actor)
  assert.equal((await read())?.pin, pin)
  for (const rows of [
    [], [release, release], [["other", 3, digest, manifest, audience, 0]], [[manifest.id, 0, digest, manifest, audience, 0]],
    [[manifest.id, 3, digest, manifest, audience, 1]], [[manifest.id, 3, "0".repeat(64), manifest, audience, 0]],
    [[manifest.id, 3, digest, { ...manifest, version: "2.0.0" }, audience, 0]],
    [[manifest.id, 3, digest, { ...manifest, permissions: ["models.generate"] }, audience, 0]],
    [[manifest.id, 3, digest, { ...manifest, variants: [] }, audience, 0]],
  ]) {
    state.rows = rows
    assert.equal(await read(), undefined)
  }
  state.rows = [[manifest.id, 4, digest, manifest, audience, 0]]
  assert.equal((await read())?.pin, "persistent:4:" + digest)
})

test("a pilot is visible only to assigned members, disjoint assignments coexist", async () => {
  const { db, state } = fixture()
  state.organizationFlag = true
  const read = () => persistentApproval(db, { deployment: "cloud", locks: {} }, actor)
  const scoped = (value: unknown) => [manifest.id, 3, digest, manifest, value, 0]
  const unassigned = scoped({ mode: "members", members: [createDenTypeId("member")] })
  state.rows = [scoped(null), unassigned, scoped({ mode: "members", members: [] })]
  assert.equal(await read(), undefined)
  state.rows = [unassigned, unassigned, release]
  assert.equal((await read())?.pin, pin)
  state.rows = [scoped({ mode: "everyone" }), release]
  assert.equal(await read(), undefined)
  state.rows = [scoped({ mode: "everyone" })]
  assert.equal((await read())?.pin, pin)
})

test("request behavior pins bind each approved plan to the active member, release, permission and revision", async () => {
  const { db, state, queries } = fixture()
  const features = { deployment: "cloud", locks: {} } as const
  const read = () => requestBehaviorApprovals(db, features, actor)
  const plans = [
    { id: "economical", label: "Economical", protocol: "openai.responses", effort: "low", maxOutputTokens: 1400 },
    { id: "edit", label: "Copy edit", description: "Check grammar", protocol: "openai.responses", appendInstructions: "Check grammar." },
  ]
  const approved = await verifyExtensionRelease({
    id: "review-tools", version: "2.0.0", name: "Review tools", format: 1,
    permissions: [], requiredPermissions: [], behaviorPermissions: ["models.request.modify"], behaviors: plans,
  })
  const hash = await extensionDigest(approved)
  const version = approved.id + ":2:" + hash
  const row = [approved.id, 2, hash, approved, audience]
  state.rows = [row]
  assert.deepEqual(await read(), [])
  state.memberFlag = true
  const grants = await read()
  assert.equal(grants.length, 2)
  for (const plan of plans) {
    const planHash = await sha256([actor.organizationId, actor.orgMembershipId, version, plan.id].join(":"))
    const grant = grants.find(item => item.behaviorId === plan.id)
    assert.equal(grant?.variant, "ow_behavior_" + planHash.slice(0, 24))
    assert.equal(grant?.pin, version)
    assert.deepEqual(grant?.plan, plan)
    assert.equal(grant?.label, plan.label)
    assert.equal(grant?.description, plan.description)
  }
  assert.ok(queries.some(q => q.includes("'$.behaviors'") && q.includes("'$.variants'") && q.includes("client")))
  assert.deepEqual(await requestBehaviorApprovals(db, features, { ...actor, userId: createDenTypeId("user") }), [])
  state.rows = [[approved.id, 3, hash, approved, audience]]
  assert.ok((await read()).every(next => !grants.some(prior => prior.variant === next.variant)))
  for (const changed of [
    [approved.id, 2, hash, approved, { mode: "members", members: [] }],
    [approved.id, 2, hash, { ...approved, behaviors: plans.slice(0, 1) }, audience],
    [approved.id, 2, hash, { ...approved, behaviorPermissions: [] }, audience],
    [approved.id, 2, digest, manifest, audience],
    [approved.id, 0, hash, approved, audience],
  ]) {
    state.rows = [changed]
    assert.deepEqual(await read(), [])
  }
  state.rows = [row]
  state.killed = true
  assert.deepEqual(await read(), [])
  state.killed = false
  state.unavailable = true
  assert.deepEqual(await read(), [])
})

test("native Persistent checks the live provider permission and organization key without a module", async () => {
  const { db, state, queries } = fixture()
  state.rows = []
  state.memberFlag = false
  const route = {
    gatewayProviderId: createDenTypeId("inferenceProvider"), modelGroupId: createDenTypeId("gatewayModelGroup"),
    credentialSetId: createDenTypeId("gatewayCredentialSet"), modelId: "gpt-6.3-astra", endpoint: "https://api.openai.com/v1/responses",
  }
  const read = () => nativePersistentApproval(db, actor, route)
  assert.equal(await read(), undefined)
  state.native = "enabled"
  const choice = await read()
  assert.match(choice?.pin ?? "", /^gateway-native:1:[0-9a-f]{64}$/)
  assert.notEqual((await nativePersistentApproval(db, { ...actor, orgMembershipId: createDenTypeId("member") }, route))?.pin, choice?.pin)
  assert.equal(await nativePersistentApproval(db, actor, { ...route, modelId: "other" }), undefined)
  assert.equal(await nativePersistentApproval(db, actor, { ...route, endpoint: "https://example.invalid/responses" }), undefined)
  state.native = "disabled"
  assert.equal(await read(), undefined)
  assert.ok(queries.every(q => q.includes("gateway_providers") && q.includes("credential_mode") && !q.includes("extension_installations")))
})
