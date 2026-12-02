import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { GATEWAY_DEFAULT_USAGE_SCOPE } from "@openwork/types/den/gateway-usage-limits"
import {
  withGatewayUsageEntitlementMutation,
} from "../src/gateway-usage-entitlements.ts"
import {
  effectiveUsagePolicyScopes,
  effectiveUsagePolicyScopesForMembers,
  type UsageTx,
} from "../src/gateway-usage-read.ts"
import {
  GatewayUsageAssignmentTable,
  GatewayUsageBucketTable,
  GatewayUsageLimitTable,
  GatewayUsagePolicyTable,
  GatewayUsageResetTable,
} from "../src/schema/gateway-usage-limits.ts"
import { MemberTable, OrganizationTable } from "../src/schema/org.ts"
import { TeamMemberTable } from "../src/schema/teams.ts"

const orgId = createDenTypeId("organization")
const memberA = createDenTypeId("member")
const memberB = createDenTypeId("member")
const memberC = createDenTypeId("member")
const userA = createDenTypeId("user")
const userB = createDenTypeId("user")
const userC = createDenTypeId("user")
const teamEng = createDenTypeId("team")
const teamOps = createDenTypeId("team")
const providerId = createDenTypeId("inferenceProvider")
const now = new Date("2026-11-30T12:00:00.000Z")

type PolicyFixture = typeof GatewayUsagePolicyTable.$inferSelect
type LimitFixture = typeof GatewayUsageLimitTable.$inferSelect
type AssignmentFixture = typeof GatewayUsageAssignmentTable.$inferSelect

function makePolicy(id: string, provider: string | null, revision = 1): PolicyFixture {
  return {
    id,
    organizationId: orgId,
    name: id,
    inferenceProviderId: provider,
    hardLimit: true,
    allowRequestReset: true,
    revision,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: memberA,
  }
}

function makeLimit(policyId: string, timeframe: LimitFixture["timeframe"], costLimitMicroUsd: number): LimitFixture {
  return { policyId, timeframe, costLimitMicroUsd }
}

function makeAssignment(
  id: string,
  policyId: string,
  target: { organization?: true; memberId?: typeof memberA; teamId?: typeof teamEng },
): AssignmentFixture {
  return {
    id,
    policyId,
    organizationId: orgId,
    memberId: target.memberId ?? null,
    teamId: target.teamId ?? null,
    organization: target.organization ?? null,
    createdAt: now,
  }
}

function createFakeTx(state: {
  members: Map<typeof memberA, { id: typeof memberA; userId: typeof userA | null; removedAt: Date | null }>
  teamMemberships: Array<{ memberId: typeof memberA; teamId: typeof teamEng; teamName: string }>
  policyRows: Array<{ assignment: AssignmentFixture; policy: PolicyFixture; limit: LimitFixture }>
}) {
  const selectCounts = new Map<unknown, number>()
  const updates: unknown[] = []

  function recordSelect(table: unknown) {
    selectCounts.set(table, (selectCounts.get(table) ?? 0) + 1)
  }

  function resolveSelect(table: unknown) {
    recordSelect(table)
    if (table === OrganizationTable) return [{ id: orgId }]
    if (table === MemberTable) return [...state.members.values()]
    if (table === TeamMemberTable) {
      return state.teamMemberships.map((row) => ({
        memberId: row.memberId,
        id: row.teamId,
        name: row.teamName,
      }))
    }
    if (table === GatewayUsageAssignmentTable) return state.policyRows
    throw new Error(`Unexpected table select in fake tx`)
  }

  const tx = {
    select() {
      let fromTable: unknown
      const builder = {
        from(table: unknown) {
          fromTable = table
          return builder
        },
        innerJoin() {
          return builder
        },
        where() {
          return builder
        },
        orderBy() {
          return builder
        },
        for() {
          return Promise.resolve(resolveSelect(fromTable))
        },
        then(onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
          return Promise.resolve(resolveSelect(fromTable)).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
    update(table: unknown) {
      return {
        set(values: unknown) {
          return {
            where() {
              updates.push({ table, values })
              return Promise.resolve([])
            },
          }
        },
      }
    },
  }

  return { tx: tx as unknown as UsageTx, selectCounts, updates }
}

test("effectiveUsagePolicyScopesForMembers matches single-member resolution in two queries", async () => {
  const orgPolicy = makePolicy("pol-org", null)
  const teamPolicy = makePolicy("pol-team", null)
  const directProviderPolicy = makePolicy("pol-provider", providerId)

  const teamMemberships = [
    { memberId: memberA, teamId: teamEng, teamName: "Engineering" },
    { memberId: memberB, teamId: teamOps, teamName: "Operations" },
  ]
  const policyRows = [
    { assignment: makeAssignment("a-org", orgPolicy.id, { organization: true }), policy: orgPolicy, limit: makeLimit(orgPolicy.id, "month", 10_000_000) },
    { assignment: makeAssignment("a-team", teamPolicy.id, { teamId: teamEng }), policy: teamPolicy, limit: makeLimit(teamPolicy.id, "month", 50_000_000) },
    { assignment: makeAssignment("a-prov", directProviderPolicy.id, { memberId: memberC }), policy: directProviderPolicy, limit: makeLimit(directProviderPolicy.id, "day", 5_000_000) },
  ]

  const { tx: batchTx, selectCounts } = createFakeTx({
    members: new Map(),
    teamMemberships,
    policyRows,
  })
  const batched = await effectiveUsagePolicyScopesForMembers(batchTx, orgId, [memberA, memberB, memberC, memberA], true)

  assert.equal(selectCounts.get(TeamMemberTable), 1)
  assert.equal(selectCounts.get(GatewayUsageAssignmentTable), 1)
  assert.equal(batched.size, 3)

  for (const memberId of [memberA, memberB, memberC]) {
    const memberTeams = teamMemberships.filter((entry) => entry.memberId === memberId)
    const memberTeamIds = new Set(memberTeams.map((entry) => entry.teamId))
    const memberPolicyRows = policyRows.filter(
      ({ assignment }) =>
        assignment.organization === true ||
        assignment.memberId === memberId ||
        (assignment.teamId !== null && memberTeamIds.has(assignment.teamId)),
    )
    const { tx: singleTx } = createFakeTx({
      members: new Map(),
      teamMemberships: memberTeams,
      policyRows: memberPolicyRows,
    })
    const single = await effectiveUsagePolicyScopes(singleTx, { organizationId: orgId, memberId }, true)
    assert.deepEqual(batched.get(memberId), single)
  }

  assert.equal(batched.get(memberA)?.get(GATEWAY_DEFAULT_USAGE_SCOPE)?.[0]?.policy.id, teamPolicy.id)
  assert.equal(batched.get(memberB)?.get(GATEWAY_DEFAULT_USAGE_SCOPE)?.[0]?.policy.id, orgPolicy.id)
  assert.equal(batched.get(memberC)?.get(providerId)?.[0]?.policy.id, directProviderPolicy.id)
})

test("withGatewayUsageEntitlementMutation batches locks and reads in O(1) queries while expiring changed entitlements", async () => {
  const orgPolicy = makePolicy("pol-org", null)
  const teamPolicy = makePolicy("pol-team", null)

  const state = {
    members: new Map([
      [memberA, { id: memberA, userId: userA, removedAt: null }],
      [memberB, { id: memberB, userId: userB, removedAt: null }],
      [memberC, { id: memberC, userId: userC, removedAt: null }],
    ]),
    teamMemberships: [
      { memberId: memberA, teamId: teamEng, teamName: "Engineering" },
    ],
    policyRows: [
      { assignment: makeAssignment("a-org", orgPolicy.id, { organization: true }), policy: orgPolicy, limit: makeLimit(orgPolicy.id, "month", 10_000_000) },
      { assignment: makeAssignment("a-team", teamPolicy.id, { teamId: teamEng }), policy: teamPolicy, limit: makeLimit(teamPolicy.id, "month", 50_000_000) },
    ],
  }
  const { tx, selectCounts, updates } = createFakeTx(state)

  const result = await withGatewayUsageEntitlementMutation(
    tx,
    orgId,
    async () => {
      // Remove memberA from teamEng so only memberA's winning policy changes.
      state.teamMemberships.length = 0
      return "updated"
    },
    [memberA, memberB, memberC],
    now,
  )

  assert.equal(result, "updated")
  // Constant query count: 1 org lock + 2 member batch locks/reads + 2 team batch reads + 2 policy batch reads.
  assert.equal(selectCounts.get(OrganizationTable), 1)
  assert.equal(selectCounts.get(MemberTable), 2)
  assert.equal(selectCounts.get(TeamMemberTable), 2)
  assert.equal(selectCounts.get(GatewayUsageAssignmentTable), 2)

  // Only memberA's winning policy changed -> 1 reset expiry update + 1 bucket extension reset.
  assert.equal(updates.length, 2)
  assert.deepEqual(
    updates.map((entry) => (entry as { table: unknown }).table),
    [GatewayUsageResetTable, GatewayUsageBucketTable],
  )
})

test("migration 0232 adds gateway_provider_credentials_provider_subject without destructive DDL", async () => {
  const sql = await readFile(
    new URL("../drizzle/0232_gateway_provider_credentials_provider_subject.sql", import.meta.url),
    "utf8",
  )
  assert.doesNotMatch(sql, /DROP TABLE|DROP COLUMN/i)
  assert.match(sql, /CREATE INDEX `gateway_provider_credentials_provider_subject` ON `gateway_provider_credentials` \(`gateway_provider_id`,`subject`\)/)
})
