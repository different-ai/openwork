import { gunzipSync, gzipSync } from "node:zlib"
import { eq, inArray, lte } from "@openwork-ee/den-db/drizzle"
import { CloudCodingStagedChangeTable as StagedChanges } from "@openwork-ee/den-db/schema"
import type { AuditTx } from "@openwork-ee/den-db/audit-log"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CODING_MAX_TOTAL_BYTES, cloudCodingChangeSetSchema, type CloudCodingChangeSet } from "@openwork/types/den/cloud-coding"
import { db } from "../../db.js"

const MAX_STAGED_JSON_BYTES = Math.ceil((CLOUD_CODING_MAX_TOTAL_BYTES * 4) / 3) + 2_000_000
const MAX_COMPRESSED_BYTES = 15_500_000

export async function stageCloudCodingChange(
  database: Pick<AuditTx, "insert">,
  input: {
    approvalId: DenTypeId<"cloudCodingPushApproval">
    organizationId: DenTypeId<"organization">
    changeSet: CloudCodingChangeSet
    expiresAt: Date
  },
): Promise<boolean> {
  const json = Buffer.from(JSON.stringify(input.changeSet), "utf8")
  const compressed = new Uint8Array(gzipSync(json, { level: 6 }))
  if (compressed.byteLength > MAX_COMPRESSED_BYTES) return false
  await database
    .insert(StagedChanges)
    .values({
      approvalId: input.approvalId,
      organizationId: input.organizationId,
      payload: compressed,
      expiresAt: input.expiresAt,
    })
    .onDuplicateKeyUpdate({
      set: {
        payload: compressed,
        expiresAt: input.expiresAt,
      },
    })
  return true
}

export async function readStagedCloudCodingChange(
  approvalId: DenTypeId<"cloudCodingPushApproval">,
): Promise<CloudCodingChangeSet | null> {
  const [row] = await db.$primary
    .select({ payload: StagedChanges.payload, expiresAt: StagedChanges.expiresAt })
    .from(StagedChanges)
    .where(eq(StagedChanges.approvalId, approvalId))
    .limit(1)
  if (!row) return null
  if (row.expiresAt.getTime() <= Date.now()) {
    await deleteStagedCloudCodingChanges(db, [approvalId])
    return null
  }
  const json = gunzipSync(row.payload, { maxOutputLength: MAX_STAGED_JSON_BYTES }).toString("utf8")
  const parsed = cloudCodingChangeSetSchema.safeParse(JSON.parse(json))
  return parsed.success ? parsed.data : null
}

export async function deleteStagedCloudCodingChanges(
  database: Pick<AuditTx, "delete">,
  approvalIds: readonly DenTypeId<"cloudCodingPushApproval">[],
): Promise<void> {
  if (approvalIds.length === 0) return
  await database.delete(StagedChanges).where(inArray(StagedChanges.approvalId, [...approvalIds]))
}

export async function deleteExpiredStagedCloudCodingChanges(
  database: Pick<AuditTx, "delete"> = db,
  now = new Date(),
): Promise<void> {
  await database.delete(StagedChanges).where(lte(StagedChanges.expiresAt, now))
}
