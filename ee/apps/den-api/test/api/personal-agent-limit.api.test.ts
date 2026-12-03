import assert from "node:assert/strict"
import { after, test } from "node:test"
import {
  personalAgentDetailSchema,
  personalAgentEventListSchema,
  personalAgentListSchema,
  personalAgentOrgPolicySchema,
} from "@openwork/types/den/personal-agents"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-limit@acme.test"), "Agent limit fixture")
const lee = await den.newMember(dana, orgId, "Lee Park", "admin")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const asDana = den.as(dana, orgId)
const asLee = den.as(lee, orgId)
const asSam = den.as(sam, orgId)
const agents = "/v1/personal-agents"
const policyPath = "/v1/org/personal-agent-policy"
const limitReached = "personal_agent_limit_reached"

type Caller = ReturnType<typeof den.as>

async function create(caller: Caller, name: string, more: Record<string, unknown> = {}) {
  return caller("POST", agents, { name, brief: `What ${name} does.`, ...more })
}

async function createdId(caller: Caller, name: string, more: Record<string, unknown> = {}) {
  const created = await create(caller, name, more)
  assert.equal(created.status, 201, summary(created))
  return personalAgentDetailSchema.parse(created.body).agent.id
}

async function activeNames(caller: Caller) {
  const listed = await caller("GET", agents)
  assert.equal(listed.status, 200, summary(listed))
  return personalAgentListSchema.parse(listed.body).items.map((item) => item.agent.name).sort()
}

test("only an admin can set the limit, and only to a whole number of one or more", async () => {
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const before = await asLee("GET", policyPath)
  assert.equal(before.status, 200, summary(before))
  assert.equal(personalAgentOrgPolicySchema.parse(before.body).maxAgentsPerMember, null)

  const member = await asSam("PUT", policyPath, { maxAgentsPerMember: 50 })
  assert.equal(member.status, 403, summary(member))
  for (const value of [0, -1, 1.5, 1001, "2"]) {
    const refused = await asLee("PUT", policyPath, { maxAgentsPerMember: value })
    assert.equal(refused.status, 400, `${JSON.stringify(value)}: ${summary(refused)}`)
  }
  const unchanged = await asLee("GET", policyPath)
  assert.equal(personalAgentOrgPolicySchema.parse(unchanged.body).maxAgentsPerMember, null)
})

test("a member at the limit cannot create or duplicate another agent until they archive one", async () => {
  const first = await createdId(asSam, "Sam one", { idempotencyKey: "sam-one-first-create" })
  const set = await asLee("PUT", policyPath, { maxAgentsPerMember: 2 })
  assert.equal(set.status, 200, summary(set))
  assert.equal(personalAgentOrgPolicySchema.parse(set.body).maxAgentsPerMember, 2)
  const second = await createdId(asSam, "Sam two")

  const third = await create(asSam, "Sam three")
  assert.equal(third.status, 409, summary(third))
  assert.deepEqual(third.body, {
    error: limitReached,
    message: "Your organization allows each member 2 agents, and you have that many. Archive one to make room, or ask an admin to raise the limit.",
  })
  const copy = await asSam("POST", `${agents}/${first}/duplicate`)
  assert.equal(copy.status, 409, summary(copy))
  assert.equal(field(copy.body, "error"), limitReached)
  assert.deepEqual(await activeNames(asSam), ["Sam one", "Sam two"])

  const replayed = await create(asSam, "Sam one", { idempotencyKey: "sam-one-first-create" })
  assert.equal(replayed.status, 201, summary(replayed))
  assert.equal(personalAgentDetailSchema.parse(replayed.body).agent.id, first)

  const archived = await asSam("DELETE", `${agents}/${second}`)
  assert.equal(archived.status, 200, summary(archived))
  await createdId(asSam, "Sam three")
  assert.deepEqual(await activeNames(asSam), ["Sam one", "Sam three"])
})

test("each member is counted on their own, and admins are held to the same limit", async () => {
  await createdId(asDana, "Dana one")
  await createdId(asDana, "Dana two")
  const owner = await create(asDana, "Dana three")
  assert.equal(owner.status, 409, summary(owner))
  assert.equal(field(owner.body, "error"), limitReached)
  await createdId(asLee, "Lee one")
})

test("creates sent at the same moment cannot take a member past the limit", async () => {
  const kim = await den.newMember(dana, orgId, "Kim Vale")
  const asKim = den.as(kim, orgId)
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) => create(asKim, `Kim ${index}`)))
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 201, 409, 409, 409, 409], results.map(summary).join("\n"))
  assert.equal((await activeNames(asKim)).length, 2)
})

test("lowering the limit keeps the agents a member has, and removing it lets them create again", async () => {
  const lowered = await asLee("PUT", policyPath, { maxAgentsPerMember: 1 })
  assert.equal(lowered.status, 200, summary(lowered))
  assert.deepEqual(await activeNames(asSam), ["Sam one", "Sam three"])
  const refused = await create(asSam, "Sam four")
  assert.equal(refused.status, 409, summary(refused))
  assert.match(String(field(refused.body, "message")), /allows each member 1 agent, /)

  const budgetOnly = await asLee("PUT", policyPath, { monthlyBudgetMicros: 5_000_000 })
  assert.equal(budgetOnly.status, 200, summary(budgetOnly))
  assert.equal(personalAgentOrgPolicySchema.parse(budgetOnly.body).maxAgentsPerMember, 1)

  const removed = await asLee("PUT", policyPath, { maxAgentsPerMember: null })
  assert.equal(removed.status, 200, summary(removed))
  assert.equal(personalAgentOrgPolicySchema.parse(removed.body).maxAgentsPerMember, null)
  await createdId(asSam, "Sam four")

  const events = await asLee("GET", "/v1/org/personal-agent-events")
  assert.equal(events.status, 200, summary(events))
  const limitEvents = personalAgentEventListSchema.parse(events.body).items.filter((entry) => entry.action === "organization.agent_limit_set")
  assert.deepEqual(limitEvents.map((entry) => [entry.actor.name, entry.detail.maxAgentsPerMember]), [[lee.name, null], [lee.name, 1], [lee.name, 2]])
})

test("one organization's limit and agents never count in another", async () => {
  const { orgId: otherOrgId } = await den.createOrg(dana, "Agent limit other fixture")
  assert.equal((await den.setFeature(otherOrgId, "personalAgents", true)).status, 200)
  const asDanaElsewhere = den.as(dana, otherOrgId)

  const elsewhere = await asDanaElsewhere("PUT", policyPath, { maxAgentsPerMember: 1 })
  assert.equal(elsewhere.status, 200, summary(elsewhere))
  const here = await asLee("GET", policyPath)
  assert.equal(personalAgentOrgPolicySchema.parse(here.body).maxAgentsPerMember, null)

  await createdId(asDanaElsewhere, "Elsewhere one")
  const second = await create(asDanaElsewhere, "Elsewhere two")
  assert.equal(second.status, 409, summary(second))
  await createdId(asDana, "Dana three")
  assert.deepEqual(await activeNames(asDanaElsewhere), ["Elsewhere one"])

  const outsider = await den.as(lee, otherOrgId)("PUT", policyPath, { maxAgentsPerMember: 9 })
  assert.notEqual(outsider.status, 200, summary(outsider))
  const kept = await asDanaElsewhere("GET", policyPath)
  assert.equal(personalAgentOrgPolicySchema.parse(kept.body).maxAgentsPerMember, 1)
})
