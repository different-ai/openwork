import assert from "node:assert/strict"
import { test } from "node:test"
import { featureRollout, resolveFeature, type FeatureContext } from "@openwork/features"

const base: FeatureContext = { deployment: "self_hosted", locks: {}, rollouts: {}, overrides: {} }
const key = "privateValues"

test("private values ship on Cloud and remain opt-in for self-hosted organizations", () => {
  assert.equal(resolveFeature(key, { ...base, deployment: "cloud" }).enabled, true)
  const off = resolveFeature(key, base)
  assert.deepEqual([off.enabled, off.source, off.everyone], [false, "everyone", false])
  const overridden = resolveFeature(key, { ...base, overrides: { [key]: true } })
  assert.deepEqual([overridden.enabled, overridden.source, overridden.everyone], [true, "override", false])
  assert.deepEqual(featureRollout(key, {}), { enabled: false, killed: false })
})

test("each stronger setting decides over the weaker ones: kill switch, deployment lock, member, organization, everyone", () => {
  const everyoneOn = { [key]: { enabled: true, killed: false } }
  const cases: Array<[string, Partial<FeatureContext>, boolean, string]> = [
    ["on for everyone", { rollouts: everyoneOn }, true, "everyone"],
    ["on for everyone, off for this organization", { rollouts: everyoneOn, overrides: { [key]: false } }, false, "override"],
    ["off for everyone, on for this organization", { overrides: { [key]: true } }, true, "override"],
    ["on for the organization, off for this member", { overrides: { [key]: true }, memberOverrides: { [key]: false } }, false, "member"],
    ["off for the organization, on for this member", { overrides: { [key]: false }, memberOverrides: { [key]: true } }, true, "member"],
    ["locked off by the deployment, whatever the organization set", { locks: { [key]: false }, rollouts: everyoneOn, overrides: { [key]: true }, memberOverrides: { [key]: true } }, false, "lock"],
    ["locked on by the deployment", { locks: { [key]: true }, overrides: { [key]: false } }, true, "lock"],
    ["killed, whatever anyone set", { rollouts: { [key]: { enabled: true, killed: true } }, locks: { [key]: true }, overrides: { [key]: true }, memberOverrides: { [key]: true } }, false, "killed"],
  ]
  for (const [name, context, enabled, source] of cases) {
    const resolved = resolveFeature(key, { ...base, ...context })
    assert.deepEqual([resolved.enabled, resolved.source], [enabled, source], name)
  }
})
