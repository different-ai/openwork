import assert from "node:assert/strict"
import { test } from "node:test"
import { createRefResolver } from "../src/config-blobs/engine/refs.js"
import { buildPlan } from "../src/config-blobs/engine/plan.js"
import { itemRev } from "../src/config-blobs/engine/canonical.js"
import { ConfigCreateSkipped, type ConfigAreaContext, type ConfigItem } from "../src/config-blobs/area.js"
import { executePlan } from "../src/config-blobs/engine/execute.js"

process.env.DB_MODE ??= "mysql"
process.env.DATABASE_URL ??= "mysql://root:fixture@127.0.0.1:3306/openwork_den"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-fixture-key-for-unit-tests-only"
process.env.BETTER_AUTH_SECRET ??= "synthetic-auth-key-for-unit-tests-only"
process.env.BETTER_AUTH_URL ??= "http://localhost:8790"

const { membersAutomationsArea: area, automationAliasNamespace } = await import("../src/config-blobs/areas/members-automations.js")
const item = {
  id: "atm_00000000000000000000000001", name: "Same name",
  spec: {
    owner: { $ref: "people/owner@example.test" }, provider: "openwork", modelId: "fixture", modelVariant: null,
    schedule: { kind: "daily", timezone: "UTC", hour: 10, minute: 30 }, executionTarget: "desktop", workspaceId: "workspace-pin",
    instructions: "synthetic private prompt marker", orgWide: false, members: [], teams: [],
  },
}

function plan(targets: ConfigItem[] = [], spec = item.spec, mode: "merge" | "replace" = "merge") {
  return buildPlan({ areas: [area], blobAreas: { [area.key]: { specVersion: 1, items: [{ ...item, spec }] } },
    scope: [area.key], mode, targetItems: new Map([[area.key, targets]]),
    people: new Map([["owner@example.test", "mem_00000000000000000000000001"]]), deployment: "self_hosted" })
}

test("Automation instructions affect the approval hash but never appear in Review", () => {
  const result = plan()
  assert.equal(result.plan.summary.create, 1)
  assert.ok(!JSON.stringify(result.plan).includes(item.spec.instructions))
  assert.match(JSON.stringify(result.plan), /workspace-pin/)
  assert.equal(result.execution.ops[0]?.item?.spec.instructions, item.spec.instructions)
  const changed = { ...item.spec, instructions: "another private prompt" }
  assert.notEqual(result.plan.planHash, plan([], changed).plan.planHash)
  assert.notEqual(itemRev(area, item), itemRev(area, { ...item, spec: changed }))
})

test("Automations do not fuzzy-match across owners or overwrite existing identity matches", () => {
  const other = { ...item, id: "atm_00000000000000000000000002", spec: { ...item.spec, owner: { $ref: "people/other@example.test" } } }
  assert.equal(plan([other]).plan.summary.create, 1)
  const same = { ...item, name: "Owner edited it", spec: { ...item.spec, instructions: "Owner edited this" } }
  const rerun = plan([same], item.spec, "replace")
  assert.equal(rerun.plan.summary.unchanged, 1)
  assert.equal(rerun.execution.ops.length, 0)
})

test("a create-only item can skip a prerequisite lost after approval without aborting the batch", async () => {
  const { execution } = plan()
  const { ConfigCreateSkipped } = await import("../src/config-blobs/area.js")
  const result = await executePlan(execution, [{ ...area, async apply() { throw new ConfigCreateSkipped("Owner left") } }], {} as ConfigAreaContext, new Map())
  assert.equal(result.ok, true)
  assert.equal(result.items[0]?.status, "skipped")
  assert.deepEqual(result.items[0]?.warnings, ["Owner left"])
  assert.deepEqual(result.aliases, [])
})

test("atomic alias namespace scopes source instance and organization independently", () => {
  const source = { instanceId: "instance-a", organizationId: "org-a" }
  const original = automationAliasNamespace(source)
  assert.equal(original, automationAliasNamespace(source))
  assert.notEqual(original, automationAliasNamespace({ ...source, organizationId: "org-b" }))
  assert.notEqual(original, automationAliasNamespace({ ...source, instanceId: "instance-b" }))
  assert.ok(original.length < 100)
})

test("stable provider refs resolve only an unambiguous provider key", () => {
  const provider = { id: "lpr_destination", name: "Renamed provider", spec: { providerId: "litellm" } }
  const input = (targets: ConfigItem[]) => createRefResolver({ scope: new Set(), blobMatches: new Map(),
    areas: new Map([["ai-gateway.byok", { naturalKeys: [], referenceKey: () => "provider-key:litellm" }]]),
    targetItems: new Map([["ai-gateway.byok", targets]]) })(area.key, item.id, { path: "provider", ref: "ai-gateway.byok/provider-key:litellm" })
  assert.deepEqual(input([provider]).resolution, { kind: "target", id: provider.id, via: "target" })
  assert.equal(input([provider, { ...provider, id: "lpr_other" }]).resolution.kind, "unresolved")
  const resolve = (targets: ConfigItem[]) => createRefResolver({ scope: new Set(), blobMatches: new Map(),
    areas: new Map([["ai-gateway.byok", { naturalKeys: [], referenceKey: () => "provider-key:litellm" }]]),
    targetItems: new Map([["ai-gateway.byok", targets]]) })(area.key, item.id, {
    path: "provider", ref: "ai-gateway.byok/lpr_source", fallbackKeys: ["intended", "provider-key:litellm"],
  }).resolution
  assert.deepEqual(resolve([provider]), { kind: "target", id: provider.id, via: "target" })
  assert.deepEqual(resolve([provider, { ...provider, id: "lpr_source" }]), { kind: "target", id: "lpr_source", via: "target" })
  assert.deepEqual(resolve([provider, { ...provider, id: "lpr_other", key: "intended" }]), { kind: "target", id: "lpr_other", via: "target" })
  assert.equal(resolve([provider, { ...provider, id: "lpr_other" }]).kind, "unresolved")
})
