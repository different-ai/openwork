/**
 * AI Gateway usage limits when organization members are removed or deleted.
 *
 * 1. Mixed-audience default & provider-specific limits remove only the departed
 *    person, rewrite auto-generated titles (including email titles) without
 *    bumping policy revision, preserve remaining members' extensions & pending
 *    increase requests, and keep historical buckets & reset history intact.
 * 2. Custom titles are preserved untouched.
 * 3. Mixed team + person limits stay active when the person leaves even if the
 *    team currently has no members.
 * 4. Removing the last assignee archives the policy (never widening it to
 *    Everyone) and unblocks provider deletion.
 * 5. A deleted user account (userId cleared, removedAt still null) is hidden on
 *    read and in Config Blobs export while a pending invitation on the same
 *    limit still appears; live global user deletion, self-leave, and platform
 *    admin user deletion all clean up direct assignments cleanly.
 * 6. The one-time backfill cleans pre-existing stale assignments idempotently.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, test } from "node:test"
import { gatewayUsagePeriod } from "@openwork/types/den/gateway-usage-limits"
import { gatewayFixtureEnv, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, isRecord, list, summary, text, type Call, type Member } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const den = await bootDen({ env: gatewayFixtureEnv })
after(async () => {
  restoreCatalog()
  await den.close()
})

const { db } = await import("../../src/db.js")
const { deleteGlobalAuthUser } = await import("../../src/user-deletion.js")
const { backfillGatewayUsageRemovedMembers } = await import("../../scripts/backfill-gateway-usage-removed-members.js")
const { and, eq } = await import("@openwork-ee/den-db/drizzle")
const {
  GatewayUsageAssignmentTable,
  GatewayUsageBucketTable,
  GatewayUsagePolicyTable,
  GatewayUsageResetTable,
  MemberTable,
} = await import("@openwork-ee/den-db/schema")
const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")

const POLICIES = "/v1/gateway/usage-limit-policies"
const RESETS = "/v1/gateway/usage-limit-reset-requests"

type Api = ReturnType<typeof den.as>

async function ok(call: Promise<Call>, label: string): Promise<Call> {
  const result = await call
  assert.ok(result.status < 300, `${label}: ${summary(result)}`)
  return result
}

async function createProvider(api: Api, name: string): Promise<string> {
  const created = await ok(
    api("POST", "/v1/inference-providers", { name, providerId: "openai", modelIds: ["gpt-6-luna"] }),
    `provider ${name}`,
  )
  return text(field(created.body, "inferenceProvider", "id"), "provider id")
}

async function createLimit(
  api: Api,
  input: { name: string; providerId?: string | null; costUsd?: string; hardLimit?: boolean; allowRequestReset?: boolean },
): Promise<{ id: string; revision: number }> {
  const created = await ok(
    api("POST", POLICIES, {
      name: input.name,
      providerId: input.providerId ?? null,
      hardLimit: input.hardLimit ?? true,
      allowRequestReset: input.allowRequestReset ?? true,
      limits: [{ timeframe: "day", costUsd: input.costUsd ?? "10" }],
    }),
    `limit ${input.name}`,
  )
  return {
    id: text(field(created.body, "id"), "limit id"),
    revision: Number(field(created.body, "revision")),
  }
}

async function getPolicy(api: Api, policyId: string) {
  const res = await ok(api("GET", POLICIES), "list limits")
  const found = list(field(res.body, "policies")).find((entry) => entry.id === policyId)
  assert.ok(found, `policy ${policyId} exists: ${summary(res)}`)
  return found
}

function assignedMemberIds(policy: Record<string, unknown>): string[] {
  return list(policy.assignments)
    .flatMap((entry) => (typeof entry.memberId === "string" ? [entry.memberId] : []))
    .sort()
}

async function invite(api: Api, email: string): Promise<{ memberId: string; invitationId: string }> {
  await ok(api("POST", "/v1/invitations", { email, role: "member" }), `invite ${email}`)
  const roster = await ok(api("GET", "/v1/org"), "roster")
  const member = list(field(roster.body, "members")).find((entry) => field(entry, "user", "email") === email)
  const invitation = list(field(roster.body, "invitations")).find((entry) => entry.email === email)
  return {
    memberId: text(member?.id, `member row of ${email}`),
    invitationId: text(invitation?.id, `invitation of ${email}`),
  }
}

async function seedExhaustedBucket(input: {
  orgId: string
  memberId: string
  policyId: string
  policyName: string
  policyRevision: number
  providerScope?: string
  baseAllowanceMicroUsd: number
  usedMicroUsd?: number
}) {
  const now = new Date()
  const period = gatewayUsagePeriod("day", now)
  const status = await ok(
    den.as(ada, input.orgId)("GET", `/v1/gateway/usage-limits/members/${input.memberId}`),
    "read bucket id",
  )
  const buckets = input.providerScope
    ? list(list(field(status.body, "providers")).find((p) => p.providerId === input.providerScope)?.buckets)
    : list(field(status.body, "buckets"))
  const dayBucket = buckets.find((entry) => entry.timeframe === "day")
  assert.ok(dayBucket, `day bucket found: ${summary(status)}`)
  const bucketId = text(dayBucket.id, "bucket id")
  await db.insert(GatewayUsageBucketTable).values({
    id: bucketId,
    organizationId: normalizeDenTypeId("organization", input.orgId),
    memberId: normalizeDenTypeId("member", input.memberId),
    providerScope: input.providerScope ?? "",
    timeframe: "day",
    startAt: period.start,
    resetAt: period.end,
    policyId: input.policyId,
    policyName: input.policyName,
    policyRevision: input.policyRevision,
    baseAllowanceMicroUsd: input.baseAllowanceMicroUsd,
    extensionMicroUsd: 0,
    usedMicroUsd: input.usedMicroUsd ?? input.baseAllowanceMicroUsd,
    unpricedRequests: 0,
    incompleteRequests: 0,
    historyUnknown: false,
    extensionUsed: false,
    hardLimit: true,
    allowRequestReset: true,
  })
  return bucketId
}

const ada = await den.signUp("Ada Owner")
const org = await den.createOrg(ada, "Gateway limits offboarding")
const api = den.as(ada, org.orgId)

test("mixed-audience default and provider limits drop removed member, clean auto-generated titles without bumping revision, and keep remaining member extensions/requests and history intact", async () => {
  const alice = await den.newMember(ada, org.orgId, "Alice Departing")
  const bob = await den.newMember(ada, org.orgId, "Bob Staying")
  const providerId = await createProvider(api, "Anthropic Primary")

  // Default limit auto-titled with both members (order reversed from assignment order)
  const defaultLimit = await createLimit(api, { name: `${bob.name}, ${alice.email}`, costUsd: "10" })
  await ok(api("POST", `${POLICIES}/${defaultLimit.id}/assignments`, { memberId: alice.memberId }), "assign alice default")
  await ok(api("POST", `${POLICIES}/${defaultLimit.id}/assignments`, { memberId: bob.memberId }), "assign bob default")

  // Provider-specific limit auto-titled with only the departing member's email (as when Bob was added later in UI)
  const providerLimit = await createLimit(api, { name: alice.email, providerId, costUsd: "20" })
  await ok(api("POST", `${POLICIES}/${providerLimit.id}/assignments`, { memberId: alice.memberId }), "assign alice provider")
  await ok(api("POST", `${POLICIES}/${providerLimit.id}/assignments`, { memberId: bob.memberId }), "assign bob provider")

  // Exhaust Bob's default bucket & approve a 25% extension; exhaust Bob's provider bucket & submit a pending request
  const bobDefaultBucketId = await seedExhaustedBucket({
    orgId: org.orgId,
    memberId: bob.memberId,
    policyId: defaultLimit.id,
    policyName: `${bob.name}, ${alice.email}`,
    policyRevision: defaultLimit.revision,
    baseAllowanceMicroUsd: 10_000_000,
  })
  const bobDefaultReset = await ok(
    den.as(bob, org.orgId)("POST", RESETS, { bucketId: bobDefaultBucketId, reason: "Need more default spend" }),
    "bob default reset request",
  )
  await ok(api("POST", `${RESETS}/${text(field(bobDefaultReset.body, "id"), "reset id")}/approve`, {}), "approve bob default reset")

  const bobProviderBucketId = await seedExhaustedBucket({
    orgId: org.orgId,
    memberId: bob.memberId,
    policyId: providerLimit.id,
    policyName: alice.email,
    policyRevision: providerLimit.revision,
    providerScope: providerId,
    baseAllowanceMicroUsd: 20_000_000,
  })
  const bobProviderReset = await ok(
    den.as(bob, org.orgId)("POST", RESETS, { bucketId: bobProviderBucketId, reason: "Need more provider spend" }),
    "bob provider reset request",
  )
  const bobProviderResetId = text(field(bobProviderReset.body, "id"), "bob provider reset id")

  // Exhaust Alice's default bucket & submit a pending request
  const aliceDefaultBucketId = await seedExhaustedBucket({
    orgId: org.orgId,
    memberId: alice.memberId,
    policyId: defaultLimit.id,
    policyName: `${bob.name}, ${alice.email}`,
    policyRevision: defaultLimit.revision,
    baseAllowanceMicroUsd: 10_000_000,
  })
  const aliceReset = await ok(
    den.as(alice, org.orgId)("POST", RESETS, { bucketId: aliceDefaultBucketId, reason: "Alice pending request" }),
    "alice reset request",
  )
  const aliceResetId = text(field(aliceReset.body, "id"), "alice reset id")

  // Remove Alice from the org
  await ok(api("DELETE", `/v1/members/${alice.memberId}`), "remove alice")

  // 1. Both policies keep only Bob, rewrite auto-generated titles to Bob, and do NOT bump revision
  const afterDefault = await getPolicy(api, defaultLimit.id)
  assert.equal(afterDefault.archivedAt, null)
  assert.deepEqual(assignedMemberIds(afterDefault), [bob.memberId])
  assert.equal(afterDefault.name, bob.name)
  assert.equal(afterDefault.revision, defaultLimit.revision)

  const afterProvider = await getPolicy(api, providerLimit.id)
  assert.equal(afterProvider.archivedAt, null)
  assert.deepEqual(assignedMemberIds(afterProvider), [bob.memberId])
  assert.equal(afterProvider.name, bob.name)
  assert.equal(afterProvider.revision, providerLimit.revision)

  // 2. Bob's approved 25% extension and pending increase request remain completely intact
  const bobStatus = await ok(den.as(bob, org.orgId)("GET", "/v1/gateway/usage-limits/me"), "bob status")
  const bobDefaultView = list(field(bobStatus.body, "buckets")).find((b) => b.timeframe === "day")
  assert.equal(bobDefaultView?.extensionMicroUsd, 2_500_000, "Bob's approved extension must survive Alice's removal")

  const approvedBobProvider = await ok(api("POST", `${RESETS}/${bobProviderResetId}/approve`, {}), "approve bob provider reset after alice removal")
  assert.equal(field(approvedBobProvider.body, "status"), "approved", "Bob's pending increase request must remain approvable")

  // 3. Alice's pending request expired, and historical bucket + reset history remain intact
  const history = await ok(api("GET", `${RESETS}?view=history`), "reset history")
  const aliceHistoryRow = list(field(history.body, "requests")).find((entry) => entry.id === aliceResetId)
  assert.ok(aliceHistoryRow, "Alice's increase request stays visible in history")
  assert.equal(aliceHistoryRow.status, "expired")
  assert.equal(aliceHistoryRow.policyName, `${bob.name}, ${alice.email}`)

  const [aliceBucketRow] = await db
    .select()
    .from(GatewayUsageBucketTable)
    .where(eq(GatewayUsageBucketTable.id, aliceDefaultBucketId))
  assert.ok(aliceBucketRow, "Alice's historical usage bucket remains intact")
  assert.equal(aliceBucketRow.usedMicroUsd, 10_000_000)

  // Clean up provider limit so other tests start clean on Bob
  await ok(api("POST", `${POLICIES}/${defaultLimit.id}/archive`, { revision: afterDefault.revision }), "cleanup default")
  await ok(api("POST", `${POLICIES}/${providerLimit.id}/archive`, { revision: afterProvider.revision }), "cleanup provider")
})

test("custom titles are preserved when a member is removed from a mixed-audience limit", async () => {
  const cara = await den.newMember(ada, org.orgId, "Cara Custom")
  const dan = await den.newMember(ada, org.orgId, "Dan Custom")
  const custom = await createLimit(api, { name: "Engineering Spend Cap", costUsd: "15" })
  await ok(api("POST", `${POLICIES}/${custom.id}/assignments`, { memberId: cara.memberId }), "assign cara")
  await ok(api("POST", `${POLICIES}/${custom.id}/assignments`, { memberId: dan.memberId }), "assign dan")

  await ok(api("DELETE", `/v1/members/${cara.memberId}`), "remove cara")

  const after = await getPolicy(api, custom.id)
  assert.equal(after.archivedAt, null)
  assert.deepEqual(assignedMemberIds(after), [dan.memberId])
  assert.equal(after.name, "Engineering Spend Cap")
  assert.equal(after.revision, custom.revision)

  await ok(api("POST", `${POLICIES}/${custom.id}/archive`, { revision: after.revision }), "cleanup custom")
})

test("mixed team + person limit stays active when the person leaves even if the team is empty", async () => {
  const eli = await den.newMember(ada, org.orgId, "Eli TeamMixed")
  const emptyTeamId = await den.createTeam(ada, org.orgId, "Platform", [])
  const mixed = await createLimit(api, { name: `Platform, ${eli.name}`, costUsd: "25" })
  await ok(api("POST", `${POLICIES}/${mixed.id}/assignments`, { teamId: emptyTeamId }), "assign team")
  await ok(api("POST", `${POLICIES}/${mixed.id}/assignments`, { memberId: eli.memberId }), "assign eli")

  await ok(api("DELETE", `/v1/members/${eli.memberId}`), "remove eli")

  const after = await getPolicy(api, mixed.id)
  assert.equal(after.archivedAt, null, "team assignment keeps policy active")
  assert.deepEqual(assignedMemberIds(after), [])
  assert.deepEqual(
    list(after.assignments).flatMap((entry) => (typeof entry.teamId === "string" ? [entry.teamId] : [])),
    [emptyTeamId],
  )
  assert.equal(after.name, "Platform")
  assert.equal(after.revision, mixed.revision)

  await ok(api("POST", `${POLICIES}/${mixed.id}/archive`, { revision: after.revision }), "cleanup mixed")
})

test("removing the last assignee archives solo default and provider limits, never widens them to Everyone, and unblocks provider deletion", async () => {
  const fay = await den.newMember(ada, org.orgId, "Fay Solo")
  const bystander = await den.newMember(ada, org.orgId, "Gus Bystander")
  const providerId = await createProvider(api, "Solo Provider")

  const soloDefault = await createLimit(api, { name: fay.name, costUsd: "5" })
  await ok(api("POST", `${POLICIES}/${soloDefault.id}/assignments`, { memberId: fay.memberId }), "assign fay default")

  const soloProvider = await createLimit(api, { name: fay.email, providerId, costUsd: "7" })
  await ok(api("POST", `${POLICIES}/${soloProvider.id}/assignments`, { memberId: fay.memberId }), "assign fay provider")

  await ok(api("DELETE", `/v1/members/${fay.memberId}`), "remove fay")

  const afterDefault = await getPolicy(api, soloDefault.id)
  assert.ok(typeof afterDefault.archivedAt === "string", "solo default limit is archived")
  assert.deepEqual(list(afterDefault.assignments), [])
  assert.equal(afterDefault.name, fay.name, "archived policy keeps its original name")

  const afterProvider = await getPolicy(api, soloProvider.id)
  assert.ok(typeof afterProvider.archivedAt === "string", "solo provider limit is archived")
  assert.deepEqual(list(afterProvider.assignments), [])
  assert.equal(afterProvider.name, fay.email, "archived provider policy keeps its original name")

  // Critical invariant: bystander is NEVER governed by the archived solo limits
  const bystanderStatus = await ok(den.as(bystander, org.orgId)("GET", "/v1/gateway/usage-limits/me"), "bystander status")
  assert.equal(field(bystanderStatus.body, "state"), "unlimited")
  assert.deepEqual(list(field(bystanderStatus.body, "buckets")), [])
  assert.deepEqual(list(field(bystanderStatus.body, "providers")), [])

  // Provider deletion is no longer blocked by the archived solo provider limit
  const deletedProvider = await api("DELETE", `/v1/inference-providers/${providerId}`)
  assert.ok(deletedProvider.status < 300, `provider deletion should succeed: ${summary(deletedProvider)}`)
})

test("deleted account (userId cleared, removedAt null) is hidden on read and Config Blobs export while a pending invitation on the same limit still shows", async () => {
  const ghostUser = await den.newMember(ada, org.orgId, "Hal Ghost")
  const pendingEmail = `pending-${randomUUID().slice(0, 8)}@example.test`
  const pendingInvite = await invite(api, pendingEmail)
  const shared = await createLimit(api, { name: "Shared Pending And Deleted", costUsd: "12" })
  await ok(api("POST", `${POLICIES}/${shared.id}/assignments`, { memberId: ghostUser.memberId }), "assign ghost")
  await ok(api("POST", `${POLICIES}/${shared.id}/assignments`, { memberId: pendingInvite.memberId }), "assign pending")

  // Simulate pre-existing deleted account state (userId cleared without setting removedAt)
  await db
    .update(MemberTable)
    .set({ userId: null })
    .where(eq(MemberTable.id, normalizeDenTypeId("member", ghostUser.memberId)))

  // Read path must exclude the deleted account while keeping the pending invitation
  const readPolicy = await getPolicy(api, shared.id)
  assert.deepEqual(assignedMemberIds(readPolicy), [pendingInvite.memberId])

  // Config Blobs export must also exclude the deleted account and keep the pending invitation
  const exported = await ok(api("GET", "/v1/config-blobs/export?areas=ai-gateway.limits"), "export limits")
  const items = list(field(exported.body, "areas", "ai-gateway", "limits", "items"))
  const exportedItem = items.find((entry) => entry.name === "Shared Pending And Deleted")
  assert.ok(exportedItem, "exported limit found")
  const exportedMembers = list(field(exportedItem, "spec", "assignments", "members"))
  assert.equal(exportedMembers.length, 1, `only pending invitation should export: ${JSON.stringify(exportedMembers)}`)
  assert.ok(
    isRecord(exportedMembers[0]) && typeof exportedMembers[0].$ref === "string" && exportedMembers[0].$ref.includes(pendingEmail),
    `expected pending member ref for ${pendingEmail}, got ${JSON.stringify(exportedMembers)}`,
  )

  // Assigning a new limit to the deleted account must be refused
  const refused = await api("POST", `${POLICIES}/${shared.id}/assignments`, { memberId: ghostUser.memberId })
  assert.equal(refused.status, 404, summary(refused))

  await ok(api("POST", `${POLICIES}/${shared.id}/archive`, { revision: readPolicy.revision }), "cleanup shared")
})

test("global user deletion, self-leave, and platform admin user deletion all clean up usage limit assignments", async () => {
  const keeper = await den.newMember(ada, org.orgId, "Ivy Keeper")

  async function verifyRemovalPath(
    label: string,
    departing: Member,
    removeFn: () => Promise<void>,
  ) {
    const shared = await createLimit(api, { name: `${departing.email}, ${keeper.name}`, costUsd: "15" })
    const solo = await createLimit(api, { name: departing.name, costUsd: "8" })
    await ok(api("POST", `${POLICIES}/${shared.id}/assignments`, { memberId: departing.memberId }), `${label}: assign departing shared`)
    await ok(api("POST", `${POLICIES}/${shared.id}/assignments`, { memberId: keeper.memberId }), `${label}: assign keeper shared`)
    await ok(api("POST", `${POLICIES}/${solo.id}/assignments`, { memberId: departing.memberId }), `${label}: assign departing solo`)

    const bucketId = await seedExhaustedBucket({
      orgId: org.orgId,
      memberId: departing.memberId,
      policyId: shared.id,
      policyName: `${departing.email}, ${keeper.name}`,
      policyRevision: shared.revision,
      baseAllowanceMicroUsd: 15_000_000,
    })
    const reset = await ok(
      den.as(departing, org.orgId)("POST", RESETS, { bucketId, reason: `${label} request` }),
      `${label}: submit reset`,
    )
    const resetId = text(field(reset.body, "id"), "reset id")

    await removeFn()

    const leftoverRows = await db
      .select({ id: GatewayUsageAssignmentTable.id })
      .from(GatewayUsageAssignmentTable)
      .where(
        and(
          eq(GatewayUsageAssignmentTable.organizationId, normalizeDenTypeId("organization", org.orgId)),
          eq(GatewayUsageAssignmentTable.memberId, normalizeDenTypeId("member", departing.memberId)),
        ),
      )
    assert.deepEqual(leftoverRows, [], `${label}: assignment rows deleted from DB`)

    const afterShared = await getPolicy(api, shared.id)
    assert.equal(afterShared.archivedAt, null, `${label}: shared limit stays active`)
    assert.deepEqual(assignedMemberIds(afterShared), [keeper.memberId], `${label}: only keeper remains`)
    assert.equal(afterShared.name, keeper.name, `${label}: auto-generated title updated`)
    assert.equal(afterShared.revision, shared.revision, `${label}: revision unchanged`)

    const afterSolo = await getPolicy(api, solo.id)
    assert.ok(typeof afterSolo.archivedAt === "string", `${label}: solo limit archived`)
    assert.deepEqual(list(afterSolo.assignments), [], `${label}: solo assignments cleared`)

    const [resetRow] = await db.select().from(GatewayUsageResetTable).where(eq(GatewayUsageResetTable.id, resetId))
    assert.equal(resetRow?.status, "expired", `${label}: pending reset expired`)

    await ok(api("POST", `${POLICIES}/${shared.id}/archive`, { revision: afterShared.revision }), `${label}: cleanup shared`)
  }

  // 1. Self-leave via Better Auth /api/auth/organization/leave
  const leaver = await den.newMember(ada, org.orgId, "Jude Leaver")
  await verifyRemovalPath("self-leave", leaver, async () => {
    await ok(
      den.as(leaver, org.orgId)("POST", "/api/auth/organization/leave", { organizationId: org.orgId }),
      "self-leave",
    )
  })

  // 2. Global user deletion (SCIM path)
  const scimDeleted = await den.newMember(ada, org.orgId, "Kira GlobalDelete")
  await verifyRemovalPath("global-delete", scimDeleted, async () => {
    await deleteGlobalAuthUser(normalizeDenTypeId("user", scimDeleted.userId))
  })

  // 3. Platform admin user deletion
  const adminDeleted = await den.newMember(ada, org.orgId, "Liam AdminDelete")
  await verifyRemovalPath("admin-delete", adminDeleted, async () => {
    await ok(den.asPlatformAdmin("DELETE", `/v1/admin/users/${adminDeleted.userId}`), "admin delete user")
  })
})

test("one-time backfill cleans pre-existing stale assignments idempotently without touching active or pending assignments", async () => {
  const former = await den.newMember(ada, org.orgId, "Mina Former")
  const active = await den.newMember(ada, org.orgId, "Noah Active")
  const pending = await invite(api, `backfill-pending-${randomUUID().slice(0, 8)}@example.test`)

  const mixed = await createLimit(api, { name: `${former.email}, ${active.name}`, costUsd: "18" })
  const solo = await createLimit(api, { name: former.email, costUsd: "9" })
  await ok(api("POST", `${POLICIES}/${mixed.id}/assignments`, { memberId: active.memberId }), "assign active")
  await ok(api("POST", `${POLICIES}/${mixed.id}/assignments`, { memberId: pending.memberId }), "assign pending")

  // Remove former first, then insert legacy stale assignment rows directly to mimic pre-fix prod data
  await ok(api("DELETE", `/v1/members/${former.memberId}`), "remove former")
  const orgIdTyped = normalizeDenTypeId("organization", org.orgId)
  const formerIdTyped = normalizeDenTypeId("member", former.memberId)
  await db.insert(GatewayUsageAssignmentTable).values([
    {
      id: randomUUID(),
      policyId: mixed.id,
      organizationId: orgIdTyped,
      memberId: formerIdTyped,
      teamId: null,
      organization: null,
      createdAt: new Date(),
    },
    {
      id: randomUUID(),
      policyId: solo.id,
      organizationId: orgIdTyped,
      memberId: formerIdTyped,
      teamId: null,
      organization: null,
      createdAt: new Date(),
    },
  ])

  // Dry run reports stale rows without modifying DB
  const dry = await backfillGatewayUsageRemovedMembers({ dryRun: true })
  assert.ok(dry.staleAssignments >= 2, `dry run found stale assignments: ${JSON.stringify(dry)}`)
  assert.equal(dry.deletedAssignments, 0)

  // Real run cleans stale rows, archives solo, renames mixed without bumping revision
  const applied = await backfillGatewayUsageRemovedMembers()
  assert.ok(applied.deletedAssignments >= 2)
  assert.ok(applied.archivedPolicies >= 1)
  assert.ok(applied.renamedPolicies >= 1)

  const staleAfter = await db
    .select()
    .from(GatewayUsageAssignmentTable)
    .where(and(eq(GatewayUsageAssignmentTable.organizationId, orgIdTyped), eq(GatewayUsageAssignmentTable.memberId, formerIdTyped)))
  assert.deepEqual(staleAfter, [], "no stale assignment rows remain in DB")

  const [mixedRow] = await db.select().from(GatewayUsagePolicyTable).where(eq(GatewayUsagePolicyTable.id, mixed.id))
  assert.equal(mixedRow?.archivedAt, null)
  assert.equal(mixedRow?.revision, mixed.revision, "backfill rename must not bump revision")
  assert.ok(mixedRow?.name.includes(active.name) && !mixedRow?.name.includes(former.email))

  const [soloRow] = await db.select().from(GatewayUsagePolicyTable).where(eq(GatewayUsagePolicyTable.id, solo.id))
  assert.ok(soloRow?.archivedAt !== null, "solo stale limit archived by backfill")

  const mixedAfter = await getPolicy(api, mixed.id)
  assert.deepEqual(assignedMemberIds(mixedAfter), [active.memberId, pending.memberId].sort())

  // Second run is a complete no-op
  const second = await backfillGatewayUsageRemovedMembers()
  assert.equal(second.staleAssignments, 0)
  assert.equal(second.deletedAssignments, 0)
})
