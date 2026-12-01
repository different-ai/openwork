import assert from "node:assert/strict"
import { after, test } from "node:test"
import { automationDetailSchema, automationRunReceiptSchema } from "@openwork/types/automations"
import { gatewayUsagePeriod } from "@openwork/types/den/gateway-usage-limits"
import {
  personalAgentAdminItemSchema,
  personalAgentAdminListSchema,
  personalAgentDetailSchema,
  personalAgentEventListSchema,
  personalAgentOrgPolicySchema,
  personalAgentRunResponseSchema,
} from "@openwork/types/den/personal-agents"
import { bootDen, field, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const MONTHLY_REFUSAL = "This agent reached its budget for the month, so it did not run."
const WEEKLY_REFUSAL = "This agent reached its budget for the week, so it did not run."
const FEATURE_OFF = {
  error: "feature_disabled",
  feature: "agentWeeklyBudgets",
  message: "Weekly spending limits for agents are not turned on for this organization.",
}

const restoreCatalog = stubPublicModelCatalog()
const turns: { sessionId: string; messageId: string; model: string }[] = []
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    response.writeHead(201).end(JSON.stringify({ id: `fixture-session-${turns.length + 1}` })); return
  }
  const sessionId = decodeURIComponent(url.pathname.split("/")[3] ?? "")
  if (request.method === "POST" && url.pathname.endsWith("/turns")) {
    const body: unknown = JSON.parse(raw)
    turns.push({ sessionId, messageId: text(field(body, "messageId"), "message id"), model: text(field(body, "model"), "model") })
    response.writeHead(202).end(JSON.stringify({ state: "queued" })); return
  }
  const turn = turns.find((entry) => entry.sessionId === sessionId)
  response.end(JSON.stringify({
    turns: turn ? [{ messageId: turn.messageId, status: "completed", model: turn.model, error: null, usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 30 } }] : [],
    messages: [], finalAssistantText: "Summarised the week.", status: "idle",
  }))
})
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url, DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters" } })
after(async () => { await runner.close(); await den.close(); restoreCatalog() })

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme Corp")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
await grantGatewayModels(den, dana, orgId, [dana, priya, sam])
const asDana = den.as(dana, orgId)
const asPriya = den.as(priya, orgId)
const asSam = den.as(sam, orgId)
assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)

const other = await den.createOrg(await den.signUp("Noor Haddad", "noor@northstar.test"), "Northstar")
const asNoor = den.as(other.owner, other.orgId)
assert.equal((await den.setFeature(other.orgId, "personalAgents", true)).status, 200)
assert.equal((await den.setFeature(other.orgId, "agentWeeklyBudgets", true)).status, 200)

const created = await asPriya("POST", "/v1/personal-agents", { name: "Weekly digest", brief: "Summarise the week." })
assert.equal(created.status, 201, summary(created))
const agentId = personalAgentDetailSchema.parse(created.body).agent.id
const path = `/v1/personal-agents/${agentId}`
const budgetPath = `/v1/org/personal-agents/${agentId}/budget`
const policyPath = "/v1/org/personal-agent-policy"
const routine = await asPriya("POST", `${path}/routines`, { name: "Friday", instructions: "Write the digest.", schedule: { kind: "daily", hour: 8, minute: 0, timezone: "UTC" } })
assert.equal(routine.status, 201, summary(routine))
const routineId = automationDetailSchema.parse(routine.body).automation.id
const share = await asPriya("PUT", `${path}/shares/${sam.memberId}`, { role: "manager" })
assert.equal(share.status, 200, summary(share))

const theirs = await asNoor("POST", "/v1/personal-agents", { name: "Northstar digest", brief: "Summarise the week." })
assert.equal(theirs.status, 201, summary(theirs))
const theirAgentId = personalAgentDetailSchema.parse(theirs.body).agent.id

async function weeklyFlag(on: boolean) {
  const set = await den.setFeature(orgId, "agentWeeklyBudgets", on)
  assert.equal(set.status, 200, summary(set))
}

async function spend(as = asPriya, agentPath = path) {
  const read = await as("GET", agentPath)
  assert.equal(read.status, 200, summary(read))
  return personalAgentDetailSchema.parse(read.body).spend
}

async function adminSpend(as = asDana, id = agentId) {
  const read = await as("GET", "/v1/org/personal-agents")
  assert.equal(read.status, 200, summary(read))
  const item = personalAgentAdminListSchema.parse(read.body).items.find((entry) => entry.agent.id === id)
  assert.ok(item)
  return item.spend
}

async function orgPolicy(as = asDana) {
  const read = await as("GET", policyPath)
  assert.equal(read.status, 200, summary(read))
  return personalAgentOrgPolicySchema.parse(read.body)
}

async function storedCaps(id = agentId, organizationId = orgId) {
  const { PersonalAgentOrgPolicyTable, PersonalAgentTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const { db } = await import("../../src/db.js")
  const [agent] = await db.$primary.select({ weekly: PersonalAgentTable.admin_weekly_budget_micros, monthly: PersonalAgentTable.admin_monthly_budget_micros })
    .from(PersonalAgentTable).where(eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", id)))
  const [policy] = await db.$primary.select({ weekly: PersonalAgentOrgPolicyTable.weekly_budget_micros, monthly: PersonalAgentOrgPolicyTable.monthly_budget_micros })
    .from(PersonalAgentOrgPolicyTable).where(eq(PersonalAgentOrgPolicyTable.organization_id, normalizeDenTypeId("organization", organizationId)))
  assert.ok(agent)
  return { agentWeekly: agent.weekly, agentMonthly: agent.monthly, orgWeekly: policy?.weekly ?? null, orgMonthly: policy?.monthly ?? null }
}

async function events(action: string) {
  const read = await asDana("GET", "/v1/org/personal-agent-events")
  assert.equal(read.status, 200, summary(read))
  return personalAgentEventListSchema.parse(read.body).items
    .filter((entry) => entry.action === action)
    .map((entry) => [entry.actor.name, entry.agentId, entry.detail.weeklyBudgetMicros])
    .reverse()
}

async function run() {
  const before = turns.length
  const started = await asPriya("POST", `${path}/run`, {})
  assert.equal(started.status, 202, summary(started))
  const { run: startedRun } = personalAgentRunResponseSchema.parse(started.body)
  assert.equal(startedRun.automationId, routineId)
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const read = await asPriya("GET", `${path}/runs/${startedRun.id}`)
    assert.equal(read.status, 200, summary(read))
    const receipt = automationRunReceiptSchema.parse(read.body)
    if (receipt.run.finishedAt !== null) return { id: startedRun.id, run: receipt.run, turns: turns.length - before }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("Run did not finish")
}

async function cost(runId: string, costMicros: number, createdAt?: Date) {
  const { AutomationRunTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
  const { db } = await import("../../src/db.js")
  await db.update(AutomationRunTable)
    .set({ usage: { inputTokens: 120, outputTokens: 30, costMicros }, ...(createdAt ? { created_at: createdAt } : {}) })
    .where(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", runId)))
}

function monthStart(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

test("with weekly budgets off, a weekly limit cannot be written, is not shown, and a stored one is ignored", async () => {
  const before = await storedCaps()
  for (const body of [{ weeklyBudgetMicros: 1_000_000 }, { weeklyBudgetMicros: null }, { monthlyBudgetMicros: 7_000_000, weeklyBudgetMicros: 1_000_000 }]) {
    const perAgent = await asDana("PUT", budgetPath, body)
    assert.equal(perAgent.status, 404, summary(perAgent))
    assert.deepEqual(perAgent.body, FEATURE_OFF)
    const everyAgent = await asDana("PUT", policyPath, body)
    assert.equal(everyAgent.status, 404, summary(everyAgent))
    assert.deepEqual(everyAgent.body, FEATURE_OFF)
  }
  assert.deepEqual(await storedCaps(), before)
  assert.deepEqual(await events("agent.weekly_budget_set"), [])
  assert.deepEqual(await events("organization.weekly_budget_set"), [])

  const monthlyOnly = await asDana("PUT", budgetPath, { monthlyBudgetMicros: 9_000_000 })
  assert.equal(monthlyOnly.status, 200, summary(monthlyOnly))
  const item = personalAgentAdminItemSchema.parse(monthlyOnly.body)
  assert.deepEqual(item.spend, { monthMicros: 0, unpricedTokens: 0, budgetMicros: 9_000_000, ownerBudgetMicros: null, adminBudgetMicros: 9_000_000, overBudget: false })
  assert.equal(Object.hasOwn(await orgPolicy(), "weeklyBudgetMicros"), false)
  for (const read of [await spend(), await adminSpend()]) {
    for (const key of ["weekMicros", "weeklyBudgetMicros", "adminWeeklyBudgetMicros", "overWeeklyBudget"]) assert.equal(Object.hasOwn(read, key), false, key)
  }

  await weeklyFlag(true)
  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: 0 })).status, 200)
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: 0 })).status, 200)
  assert.equal((await run()).run.error?.message, WEEKLY_REFUSAL)
  await weeklyFlag(false)
  assert.equal((await storedCaps()).agentWeekly, 0)
  assert.equal((await storedCaps()).orgWeekly, 0)
  const ignored = await run()
  assert.equal(ignored.run.status, "succeeded", JSON.stringify(ignored.run.error))
  assert.equal(ignored.turns, 1)
  assert.equal(Object.hasOwn(await spend(), "weekMicros"), false)
  await cost(ignored.id, 0)

  await weeklyFlag(true)
  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: null })).status, 200)
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: null })).status, 200)
  await weeklyFlag(false)
})

test("only an organization admin can set a weekly limit, whether or not weekly budgets are on", async () => {
  for (const on of [false, true]) {
    await weeklyFlag(on)
    for (const as of [asPriya, asSam]) {
      for (const target of [budgetPath, policyPath]) {
        const refused = await as("PUT", target, { weeklyBudgetMicros: 1_000_000 })
        assert.equal(refused.status, 403, summary(refused))
      }
    }
    const owner = await asPriya("PATCH", path, { weeklyBudgetMicros: 1_000_000 })
    assert.notEqual(owner.status, 200, summary(owner))
  }
  const stored = await storedCaps()
  assert.equal(stored.agentWeekly, null)
  assert.equal(stored.orgWeekly, null)
})

test("another organization's admin cannot set or see a weekly limit on this organization's agent", async () => {
  await weeklyFlag(true)
  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: 3_000_000 })).status, 200)
  const before = await storedCaps()
  for (const body of [{ weeklyBudgetMicros: 1 }, { weeklyBudgetMicros: null }, { monthlyBudgetMicros: 1, weeklyBudgetMicros: 1 }]) {
    const refused = await asNoor("PUT", budgetPath, body)
    assert.equal(refused.status, 404, summary(refused))
    assert.equal(field(refused.body, "error"), "personal_agent_not_found")
  }
  assert.deepEqual(await storedCaps(), before)
  assert.equal((await asNoor("GET", path)).status, 404)

  const theirPolicy = await asNoor("PUT", policyPath, { weeklyBudgetMicros: 1_500_000 })
  assert.equal(theirPolicy.status, 200, summary(theirPolicy))
  assert.equal((await orgPolicy(asNoor)).weeklyBudgetMicros, 1_500_000)
  assert.equal((await orgPolicy()).weeklyBudgetMicros, null)
  assert.equal((await adminSpend(asNoor, theirAgentId)).weeklyBudgetMicros, 1_500_000)
  assert.equal((await spend()).weeklyBudgetMicros, 3_000_000)
  const mine = await asDana("PUT", `/v1/org/personal-agents/${theirAgentId}/budget`, { weeklyBudgetMicros: 1 })
  assert.equal(mine.status, 404, summary(mine))
  assert.deepEqual(await storedCaps(theirAgentId, other.orgId), { agentWeekly: null, agentMonthly: null, orgWeekly: 1_500_000, orgMonthly: null })
  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: null })).status, 200)
})

test("an admin sets and clears a weekly limit for one agent and for every agent, and the lower one applies", async () => {
  await weeklyFlag(true)
  for (const body of [{}, { weeklyBudgetMicros: -1 }, { weeklyBudgetMicros: 1.5 }, { weeklyBudgetMicros: "5" }, { weeklyBudgetMicros: 1_000_000_000_001 }]) {
    const invalid = await asDana("PUT", budgetPath, body)
    assert.equal(invalid.status, 400, summary(invalid))
  }
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: -1 })).status, 400)

  const set = await asDana("PUT", budgetPath, { weeklyBudgetMicros: 5_000_000 })
  assert.equal(set.status, 200, summary(set))
  const item = personalAgentAdminItemSchema.parse(set.body)
  assert.equal(item.spend.adminWeeklyBudgetMicros, 5_000_000)
  assert.equal(item.spend.weeklyBudgetMicros, 5_000_000)
  assert.equal(item.spend.overWeeklyBudget, false)
  assert.equal(item.spend.adminBudgetMicros, 9_000_000, "the monthly limit is untouched when only a weekly one is sent")
  assert.equal(item.spend.budgetMicros, 9_000_000)

  const everyAgent = await asDana("PUT", policyPath, { weeklyBudgetMicros: 2_000_000 })
  assert.equal(everyAgent.status, 200, summary(everyAgent))
  const policy = personalAgentOrgPolicySchema.parse(everyAgent.body)
  assert.equal(policy.weeklyBudgetMicros, 2_000_000)
  assert.equal(policy.monthlyBudgetMicros, null)
  assert.equal((await spend()).weeklyBudgetMicros, 2_000_000)
  assert.equal((await spend()).adminWeeklyBudgetMicros, 5_000_000)

  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: 1_000_000 })).status, 200)
  assert.equal((await adminSpend()).weeklyBudgetMicros, 1_000_000)
  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: null })).status, 200)
  assert.equal((await spend()).weeklyBudgetMicros, 2_000_000)
  assert.equal((await spend()).adminWeeklyBudgetMicros, null)

  const both = await asDana("PUT", budgetPath, { monthlyBudgetMicros: 8_000_000, weeklyBudgetMicros: 4_000_000 })
  assert.equal(both.status, 200, summary(both))
  assert.deepEqual(await storedCaps(), { agentWeekly: 4_000_000, agentMonthly: 8_000_000, orgWeekly: 2_000_000, orgMonthly: null })
  const unrelated = await asDana("PUT", policyPath, { sharedLogins: false })
  assert.equal(unrelated.status, 200, summary(unrelated))
  assert.equal(personalAgentOrgPolicySchema.parse(unrelated.body).weeklyBudgetMicros, 2_000_000, "a policy change that does not name the weekly limit leaves it")
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: null })).status, 200)
  assert.equal((await orgPolicy()).weeklyBudgetMicros, null)
  assert.equal((await spend()).weeklyBudgetMicros, 4_000_000)
  assert.equal((await asDana("PUT", budgetPath, { monthlyBudgetMicros: 9_000_000, weeklyBudgetMicros: null })).status, 200)

  assert.deepEqual((await events("agent.weekly_budget_set")).slice(-5), [
    [dana.name, agentId, 5_000_000], [dana.name, agentId, 1_000_000], [dana.name, agentId, null], [dana.name, agentId, 4_000_000], [dana.name, agentId, null],
  ])
  assert.deepEqual((await events("organization.weekly_budget_set")).slice(-2), [[dana.name, null, 2_000_000], [dana.name, null, null]])
})

test("an agent at its weekly limit starts no new runs, and the month's numbers stay what they were", async () => {
  await weeklyFlag(true)
  const first = await run()
  assert.equal(first.run.status, "succeeded", JSON.stringify(first.run.error))
  const second = await run()
  const third = await run()
  assert.equal(third.run.status, "succeeded", JSON.stringify(third.run.error))

  const now = new Date()
  const week = gatewayUsagePeriod("week", now)
  const month = monthStart(now)
  const lastWeek = new Date(week.start.getTime() - 1000)
  await cost(first.id, 400)
  await cost(second.id, 250, lastWeek)
  await cost(third.id, 30, week.start)
  const monthMicros = 400 + (lastWeek >= month ? 250 : 0) + (week.start >= month ? 30 : 0)

  const open = await spend()
  assert.equal(open.weekMicros, 430, "a run before Monday 05:00 UTC is last week's; one at that instant is this week's")
  assert.equal(open.monthMicros, monthMicros)
  assert.equal(open.overWeeklyBudget, false)
  assert.equal(open.weeklyBudgetMicros, null)

  await weeklyFlag(false)
  const monthly = await spend()
  assert.deepEqual(monthly, { monthMicros, unpricedTokens: 0, budgetMicros: 9_000_000, ownerBudgetMicros: null, adminBudgetMicros: 9_000_000, overBudget: false })
  await weeklyFlag(true)
  const { weekMicros, weeklyBudgetMicros, adminWeeklyBudgetMicros, overWeeklyBudget, ...sameMonthly } = await spend()
  assert.deepEqual(sameMonthly, monthly)
  assert.deepEqual({ weekMicros, weeklyBudgetMicros, adminWeeklyBudgetMicros, overWeeklyBudget }, { weekMicros: 430, weeklyBudgetMicros: null, adminWeeklyBudgetMicros: null, overWeeklyBudget: false })

  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: 430 })).status, 200)
  const reached = await spend()
  assert.equal(reached.overWeeklyBudget, true)
  assert.equal(reached.overBudget, false)
  const refused = await run()
  assert.equal(refused.run.status, "failed")
  assert.equal(refused.run.error?.code, "execution_failed")
  assert.equal(refused.run.error?.message, WEEKLY_REFUSAL)
  assert.equal(refused.run.error?.retryable, false)
  assert.equal(refused.run.resultSummary, WEEKLY_REFUSAL)
  assert.equal(refused.turns, 0, "the runner was never asked")

  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: 431 })).status, 200)
  const under = await run()
  assert.equal(under.run.status, "succeeded", JSON.stringify(under.run.error))
  await cost(under.id, 0)

  assert.equal((await asDana("PUT", budgetPath, { weeklyBudgetMicros: null })).status, 200)
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: 430 })).status, 200)
  assert.equal((await run()).run.error?.message, WEEKLY_REFUSAL, "the limit for every agent refuses the run the same way")
  assert.equal((await asDana("PUT", policyPath, { weeklyBudgetMicros: null })).status, 200)

  assert.equal((await asDana("PUT", budgetPath, { monthlyBudgetMicros: monthMicros, weeklyBudgetMicros: 430 })).status, 200)
  assert.equal((await run()).run.error?.message, MONTHLY_REFUSAL, "over both, the month's refusal is the one reported")
  assert.equal((await asDana("PUT", budgetPath, { monthlyBudgetMicros: null, weeklyBudgetMicros: null })).status, 200)
  const free = await run()
  assert.equal(free.run.status, "succeeded", JSON.stringify(free.run.error))
})
