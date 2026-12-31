import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { withMoveLease } from "../../src/web-move/lease.js"
import { ownerFingerprint } from "../../src/web-move/move.js"
import { bootDen } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { selectedComputer, computerTransition } = await import("../../src/web-move/source.js")

test("reserves only the current Web member's one stopped computer and restores its original timestamp", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Web Owner"), "Web move")
  const other = await den.newMember(owner, orgId, "Other member")
  const fingerprint = ownerFingerprint({ organizationId: orgId, userId: owner.userId })
  const updated = new Date(Date.now() - 86_400_000)
  const id = createDenTypeId("worker")
  const computer = {
    id, org_id: normalizeDenTypeId("org", orgId), created_by_user_id: normalizeDenTypeId("user", owner.userId),
    name: "Cloud", destination: "cloud", sandbox_backend: "cloud-instance", status: "stopped", updated_at: updated,
  } as const
  await db.insert(WorkerTable).values(computer)
  await assert.rejects(selectedComputer(ownerFingerprint({ organizationId: orgId, userId: other.userId })), /ineligible_owner/)
  const found = await selectedComputer(fingerprint)
  assert.equal(found.id, id)
  const reserve = computerTransition(found)
  await withMoveLease(reserve, updated, async check => {
    await check()
    await assert.rejects(selectedComputer(fingerprint), /computer_not_stopped/)
    await assert.rejects(withMoveLease(reserve, updated, async () => assert.fail()), /computer_busy/)
    await check()
  })
  assert.deepEqual(await selectedComputer(fingerprint), found)
  await db.update(WorkerTable).set({ updated_at: new Date(Date.now() - 31 * 86_400_000) }).where(eq(WorkerTable.id, id))
  await assert.rejects(selectedComputer(fingerprint), /inactive_computer/)
  await db.update(WorkerTable).set({ updated_at: updated }).where(eq(WorkerTable.id, id))
  await db.insert(WorkerTable).values({ ...computer, id: createDenTypeId("worker") })
  await assert.rejects(selectedComputer(fingerprint), /ineligible_owner/)
  await db.delete(WorkerTable).where(eq(WorkerTable.id, id))
  await db.update(MemberTable).set({ openworkWeb: false }).where(eq(MemberTable.id, found.memberId))
  await assert.rejects(selectedComputer(fingerprint), /ineligible_owner/)
})
