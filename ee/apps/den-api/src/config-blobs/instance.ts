import { eq } from "@openwork-ee/den-db/drizzle"
import { DenInstanceTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"

const SINGLETON = "den"
let cached: string | null = null

export async function readConfigInstanceId() {
  const [row] = await db.$primary.select({ instanceId: DenInstanceTable.instanceId }).from(DenInstanceTable).where(eq(DenInstanceTable.singleton, SINGLETON)).limit(1)
  return row?.instanceId ?? null
}

export async function getConfigInstanceId(): Promise<string> {
  if (cached) return cached
  await db.$primary
    .insert(DenInstanceTable)
    .values({ singleton: SINGLETON, instanceId: createDenTypeId("denInstance") })
    .onDuplicateKeyUpdate({ set: { singleton: SINGLETON } })
  cached = await readConfigInstanceId()
  if (!cached) throw new Error("den_instance_missing")
  return cached
}
