import assert from "node:assert/strict"
import { test } from "node:test"
import { chatModelPolicy } from "../src/den/default-model.ts"

const personal = { providerId: "one", modelId: "personal" }
const everyone = { providerId: "one", modelId: "everyone" }
const first = { providerId: "one", modelId: "same" }
const second = { providerId: "two", modelId: "same" }
const a = { id: "a", name: "A", model: first }
const b = { id: "b", name: "B", model: second }
const input = { personal, everyone, locked: false, teams: [a, b], rules: [] }

test("conflicting team overrides skip the team scope even when the model names match", () => {
  for (const teams of [[a, b], [b, a]]) {
    assert.deepEqual(chatModelPolicy({ ...input, teams }).candidates, [
      { source: "personal", model: personal }, { source: "organization", model: everyone },
    ])
  }
})

test("only ordered desktop settings replace their own scope; other experiences stay independent", () => {
  const rules = [
    { experience: "desktop", teamId: b.id, models: [first, second] },
    ...["slack", "workbot", "automation", "routine"].map(experience => ({ experience, teamId: null, models: [second] })),
  ]
  assert.deepEqual(chatModelPolicy({ ...input, teams: [b], rules }).candidates, [
    { source: "personal", model: personal },
    { source: "team", teamName: "B", model: first, ordered: true },
    { source: "team", teamName: "B", model: second, ordered: true },
    { source: "organization", model: everyone },
  ])
  assert.deepEqual(chatModelPolicy({ ...input, teams: [a], personal: null,
    rules: [{ experience: "desktop", teamId: null, models: [second] }] }).candidates, [
    { source: "team", teamName: "A", model: first },
    { source: "organization", model: second, ordered: true },
  ])
})

test("matching single and ordered team choices preserve the spend check in either order", () => {
  const rules = [{ experience: "desktop", teamId: b.id, models: [first] }]
  for (const teams of [[a, b], [b, a]]) {
    assert.deepEqual(chatModelPolicy({ ...input, personal: null, teams, rules }).candidates[0],
      { source: "team", teamName: "A", model: first, ordered: true })
  }
})

test("locking Everyone’s starting model pauses all other choices and unlocking restores them", () => {
  const policy = { ...input, teams: [a], rules: [{ experience: "desktop", teamId: null, models: [second] }] }
  const unlocked = chatModelPolicy(policy)
  assert.deepEqual(unlocked.candidates.map(choice => choice.model), [personal, first, second])
  assert.deepEqual(chatModelPolicy({ ...policy, locked: true }), {
    locked: true, candidates: [{ source: "organization", model: everyone }],
  })
  assert.deepEqual(chatModelPolicy(policy), unlocked)
})
