import assert from "node:assert/strict"
import { mock, test } from "node:test"
import type {
  Experience,
  PreferenceChoice,
  PreferenceMember,
  PreferenceRule,
  SpendCheck,
} from "@openwork/types/den/model-preferences"
import {
  decidePreference,
  PreferenceRefusal,
  resolveExperiencePreference,
  type PreferenceResolverDeps,
} from "../src/model-preferences/resolve.js"
import { createSlackRunner, slackTurnModel, type HeadlessDeps } from "../src/slack-assistant/headless.js"

const astra = { providerId: "provider_astra", modelId: "astra-6.3" }
const opus = { providerId: "provider_opus", modelId: "opus-5.5" }
const slackModel = { providerId: "provider_slack", modelId: "3.3" }
const models = [astra, opus, slackModel]
const rules: PreferenceRule[] = [
  { experience: "workbot", teamId: null, models },
  { experience: "slack", teamId: null, models: [slackModel] },
]
const engineering = { id: "team_engineering", name: "Engineering" }
const blue = { id: "team_blue", name: "Blue" }

const sam: PreferenceMember = {
  organizationId: "organization_fixture",
  userId: "user_sam",
  memberId: "member_sam",
  email: "sam@example.test",
  teams: [engineering],
}
const alex: PreferenceMember = {
  ...sam,
  userId: "user_alex",
  memberId: "member_alex",
  email: "alex@example.test",
  teams: [blue],
}
const actor = ({ organizationId, userId, memberId }: PreferenceMember) => ({ organizationId, userId, memberId })
const alias = (member: PreferenceMember, model: PreferenceChoice) => `gateway/${member.memberId}-${model.modelId}`

function runtime(options: {
  rules?: PreferenceRule[]
  enabled?: boolean
  members?: PreferenceMember[]
  preferenceCandidates?: PreferenceResolverDeps["preferenceCandidates"]
  preferenceSpend?: PreferenceResolverDeps["preferenceSpend"]
} = {}) {
  const deps = {
    markUsed: mock.fn(() => {}),
    preferencesEnabled: mock.fn(async (_actor: ReturnType<typeof actor>) => options.enabled ?? true),
    readRules: mock.fn(async (_organizationId: string) => options.rules ?? rules),
    preferenceMember: mock.fn(async (requested: Parameters<PreferenceResolverDeps["preferenceMember"]>[0]) => {
      const member = (options.members ?? [sam, alex]).find((entry) => entry.organizationId === requested.organizationId
        && entry.userId === requested.userId && entry.memberId === requested.memberId)
      if (!member) throw new Error("fixture_member_not_found")
      return member
    }),
    preferenceCandidates: mock.fn(options.preferenceCandidates ?? (async (member, _experience, choices) => choices.map((choice) => (
      choice.modelId === astra.modelId && member.memberId === alex.memberId
        ? { ...choice, alias: null, reason: "no_grant" }
        : { ...choice, alias: alias(member, choice) }
    )))),
    preferenceSpend: mock.fn(options.preferenceSpend ?? (async () => ({ state: "ok", buckets: [] }))),
  } satisfies PreferenceResolverDeps

  return {
    deps,
    resolve: (member: PreferenceMember, experience: Experience) => resolveExperiencePreference(actor(member), experience, deps),
    decide: (member: PreferenceMember, experience: Experience) => decidePreference(member, experience, options.rules ?? rules, deps),
  }
}

function refusal(reason: string, status: "blocked" | "unverified") {
  return (error: unknown) => error instanceof PreferenceRefusal && error.reason === reason && error.status === status
}

test("a member's Workbot and Slack turns resolve different policies and aliases", async () => {
  const { resolve, deps } = runtime()
  assert.deepEqual(await resolve(sam, "workbot"), { model: alias(sam, astra), choice: astra, source: "organization" })
  assert.deepEqual(await resolve(sam, "slack"), { model: alias(sam, slackModel), choice: slackModel, source: "organization" })
  assert.equal(deps.markUsed.mock.callCount(), 2)
  assert.deepEqual(deps.preferenceCandidates.mock.calls.map(({ arguments: args }) => args), [
    [sam, "workbot", models], [sam, "slack", [slackModel]],
  ])
  assert.deepEqual(deps.preferenceSpend.mock.calls.map(({ arguments: args }) => args), [
    [sam, astra.providerId], [sam, slackModel.providerId],
  ])
})

test("a denied Astra grant falls back to Opus using the actual turn member", async () => {
  const { decide, resolve, deps } = runtime()
  const decision = await decide(alex, "workbot")
  assert.equal(decision.status, "selected")
  assert.deepEqual(decision.selected, opus)
  assert.deepEqual(decision.skipped, [{ modelId: astra.modelId, reason: "no_grant" }])
  assert.deepEqual(await resolve(alex, "workbot"), { model: alias(alex, opus), choice: opus, source: "organization" })
  assert.deepEqual(deps.preferenceMember.mock.calls.map(({ arguments: args }) => args), [[actor(alex)]])
  assert.deepEqual(deps.preferenceSpend.mock.calls.map(({ arguments: args }) => args), [
    [alex, opus.providerId], [alex, opus.providerId],
  ])
})

test("an exhausted hard budget stops the selected model instead of trying another provider", async () => {
  const hardStop: SpendCheck = {
    state: "blocked",
    buckets: [{ name: "Gateway", timeframe: "month", usedMicroUsd: 50_000_000, allowanceMicroUsd: 50_000_000, hardLimit: true }],
  }
  const { decide, resolve, deps } = runtime({
    // Alex can't use Astra. The later Slack-provider model is granted and could pass spend on its own.
    preferenceSpend: async (_member, providerId) => providerId === opus.providerId ? hardStop : { state: "ok", buckets: [] },
  })
  const decision = await decide(alex, "workbot")
  assert.equal(decision.status, "blocked")
  assert.equal(decision.selected, null)
  assert.equal(decision.alias, undefined)
  assert.deepEqual(decision.spend, hardStop)
  assert.deepEqual(decision.skipped, [{ modelId: astra.modelId, reason: "no_grant" }])
  await assert.rejects(resolve(alex, "workbot"), refusal("budget_exhausted", "blocked"))
  assert.deepEqual(deps.preferenceSpend.mock.calls.map(({ arguments: args }) => args), [
    [alex, opus.providerId], [alex, opus.providerId],
  ])
})

test("a team override with no usable match refuses rather than appending the organization list", async () => {
  const { decide, resolve, deps } = runtime({ rules: [
    ...rules, { experience: "workbot", teamId: blue.id, models: [astra] },
  ] })
  const decision = await decide(alex, "workbot")
  assert.equal(decision.source, "team")
  assert.equal(decision.teamName, blue.name)
  assert.equal(decision.status, "blocked")
  assert.deepEqual(decision.skipped, [{ modelId: astra.modelId, reason: "no_grant" }])
  await assert.rejects(resolve(alex, "workbot"), refusal("no_usable_model", "blocked"))
  assert.deepEqual(deps.preferenceCandidates.mock.calls.map(({ arguments: args }) => args), [
    [alex, "workbot", [astra]], [alex, "workbot", [astra]],
  ])
  assert.equal(deps.preferenceSpend.mock.callCount(), 0)
})

test("no applicable list preserves the existing default, without catalog or budget checks", async () => {
  const { decide, resolve, deps } = runtime({ rules: [
    { experience: "workbot", teamId: engineering.id, models: [astra] },
    { experience: "slack", teamId: null, models: [slackModel] },
  ] })
  assert.equal((await decide(alex, "workbot")).status, "legacy")
  assert.equal(await resolve(alex, "workbot"), null)
  assert.equal(await resolve(alex, "desktop"), null)
  assert.equal(deps.preferenceCandidates.mock.callCount(), 0)
  assert.equal(deps.preferenceSpend.mock.callCount(), 0)
})

test("feature off returns legacy before reading rules or checking the member", async () => {
  const { resolve, deps } = runtime({ enabled: false })
  assert.equal(await resolve(sam, "workbot"), null)
  assert.deepEqual(deps.preferencesEnabled.mock.calls.map(({ arguments: args }) => args), [[actor(sam)]])
  assert.equal(deps.readRules.mock.callCount(), 0)
  assert.equal(deps.preferenceMember.mock.callCount(), 0)
  assert.equal(deps.preferenceCandidates.mock.callCount(), 0)
  assert.equal(deps.preferenceSpend.mock.callCount(), 0)
})

test("an unverified catalog refuses rather than skipping models or using legacy", async () => {
  const { decide, resolve, deps } = runtime({
    preferenceCandidates: async () => { throw new Error("fixture_catalog_timeout") },
  })
  const decision = await decide(sam, "workbot")
  assert.equal(decision.status, "unverified")
  assert.deepEqual(decision.skipped, [])
  await assert.rejects(resolve(sam, "workbot"), refusal("model_source_unavailable", "unverified"))
  assert.equal(deps.preferenceSpend.mock.callCount(), 0)
})

test("unverified spending refuses and checks only the chosen provider", async () => {
  const { resolve, deps } = runtime({
    preferenceSpend: async (_member, providerId) => ({ state: providerId === astra.providerId ? "unverified" : "ok", buckets: [] }),
  })
  await assert.rejects(resolve(sam, "workbot"), refusal("spend_unverified", "unverified"))
  assert.deepEqual(deps.preferenceSpend.mock.calls.map(({ arguments: args }) => args), [[sam, astra.providerId]])
})

test("conflicting team lists use the organization list regardless of rule order and report the conflict", async () => {
  const otherTeam = { id: "team_other", name: "Other" }
  const member = { ...sam, teams: [engineering, otherTeam] }
  const overrides: PreferenceRule[] = [
    { experience: "workbot", teamId: engineering.id, models: [astra, opus] },
    { experience: "workbot", teamId: otherTeam.id, models: [opus, astra] },
  ]
  for (const ordered of [overrides, [...overrides].reverse()]) {
    const { decide, resolve } = runtime({ members: [member], rules: [
      { experience: "workbot", teamId: null, models: [slackModel] }, ...ordered,
    ] })
    const decision = await decide(member, "workbot")
    assert.equal(decision.teamConflict, true)
    assert.equal(decision.teamName, undefined)
    assert.equal(decision.status, "selected")
    assert.equal(decision.source, "organization")
    assert.deepEqual(decision.selected, slackModel)
    assert.deepEqual(await resolve(member, "workbot"), {
      model: alias(member, slackModel), choice: slackModel, source: "organization",
    })
  }

  const { decide, deps, resolve } = runtime({ members: [member], rules: overrides })
  const decision = await decide(member, "workbot")
  assert.equal(decision.teamConflict, true)
  assert.equal(decision.status, "blocked")
  await assert.rejects(resolve(member, "workbot"), refusal("team_conflict", "blocked"))
  assert.equal(deps.preferenceCandidates.mock.callCount(), 0)
  assert.equal(deps.preferenceSpend.mock.callCount(), 0)
})

function slackRuntime(deps: PreferenceResolverDeps) {
  const legacyModel = "legacy/workbot-default"
  const speaker = actor(alex)
  const cloudModel = mock.fn(async (_actor: { organizationId: string; userId: string }, _fallback?: string | null) => legacyModel)
  const resolveModel = () => slackTurnModel(speaker, "legacy/slack-installation", {
    preference: (actor, experience) => resolveExperiencePreference(actor, experience, deps),
    cloudModel,
  })
  const dispatch = mock.fn(async (_body: unknown) => Response.json({ state: "accepted" }, { status: 202 }))
  const mintToken = mock.fn<HeadlessDeps["mintToken"]>(async () => ({ token: "fixture-token" }))
  const runner = createSlackRunner(speaker, {
    config: { url: "https://runner.test", token: "t".repeat(32) },
    fetch: async (input, init) => {
      const request = new Request(input, init)
      if (request.method === "GET") return Response.json({ turns: [], messages: [], finalAssistantText: "" })
      assert.equal(request.method, "POST")
      return dispatch(await request.json())
    },
    maxTokenTtlMs: 60_000,
    mintToken,
  })
  const send = () => runner.send({ sessionId: "session_1", messageId: "message_1", prompt: "Hello", resolveModel })
  return { cloudModel, dispatch, legacyModel, mintToken, resolveModel, send }
}

test("Slack dispatches the linked speaker's Slack model, not their Workbot or installation default", async () => {
  const { deps, resolve } = runtime()
  const slack = slackRuntime(deps)
  assert.equal((await resolve(alex, "workbot"))?.model, alias(alex, opus))
  assert.deepEqual(await slack.send(), { ok: true, accepted: true })
  assert.equal(slack.cloudModel.mock.callCount(), 0)
  assert.equal(slack.mintToken.mock.callCount(), 1)
  const mint = slack.mintToken.mock.calls[0]?.arguments[0]
  assert.equal(mint?.userId, alex.userId)
  assert.equal(mint?.model, alias(alex, slackModel))
  assert.equal(slack.dispatch.mock.callCount(), 1)
  assert.equal((slack.dispatch.mock.calls[0]?.arguments[0] as { model?: string })?.model, alias(alex, slackModel))
})

test("Slack uses its legacy lookup when preferences are disabled or no Slack policy applies", async () => {
  for (const options of [{ enabled: false }, { rules: rules.filter((rule) => rule.experience === "workbot") }]) {
    const slack = slackRuntime(runtime(options).deps)
    assert.equal(await slack.resolveModel(), slack.legacyModel)
    assert.deepEqual(slack.cloudModel.mock.calls.map(({ arguments: args }) => args), [[actor(alex), "legacy/slack-installation"]])
  }
})

test("Slack does not mint credentials, use legacy, or dispatch a turn after a budget refusal", async () => {
  const { deps } = runtime({
    rules: [{ experience: "slack", teamId: null, models: [slackModel, opus] }],
    preferenceSpend: async (_member, providerId) => ({ state: providerId === slackModel.providerId ? "blocked" : "ok", buckets: [] }),
  })
  const slack = slackRuntime(deps)
  assert.deepEqual(await slack.send(), { ok: false, error: "slack_model_budget_exhausted", retryable: false })
  assert.equal(slack.cloudModel.mock.callCount(), 0)
  assert.equal(slack.mintToken.mock.callCount(), 0)
  assert.equal(slack.dispatch.mock.callCount(), 0)
  assert.deepEqual(deps.preferenceSpend.mock.calls.map(({ arguments: args }) => args), [[alex, slackModel.providerId]])
})
