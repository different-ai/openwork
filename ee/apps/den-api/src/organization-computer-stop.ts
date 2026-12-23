import { and, eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, WorkerTable } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "./db.js"
import { appLogger } from "./observability/logger.js"
import { captureException } from "./observability/runtime.js"
import { CLOUD_INSTANCE_BACKEND } from "./workers/cloud-constants.js"
import { stopCloudWorker, type StopCloudWorkerOptions } from "./workers/cloud-lifecycle.js"
import { cloudRuntimeConfigured } from "./workers/cloud-runtime.js"

type OrganizationId = DenTypeId<"organization">
type WorkerId = DenTypeId<"worker">
type MemberId = DenTypeId<"member">
type Computer = { id: WorkerId; name: string; status: "stopped"; ownerMemberId: MemberId | null }

export type ComputerStopOutcome =
  | { ok: true; result: "stopped" | "already_stopped"; computer: Computer }
  | { ok: false; reason: "not_found" | "cloud_unavailable" | "provisioning" | "failed" | "busy" | "not_stopped" }

const logger = appLogger.child({ component: "computer_stop" })

let stopOverride: StopCloudWorkerOptions | null = null

export function setCloudComputerStopForTest(options: StopCloudWorkerOptions | null) {
  stopOverride = options
}

async function readCloudComputer(organizationId: OrganizationId, instanceId: WorkerId) {
  const [row] = await db.$primary
    .select({ id: WorkerTable.id, name: WorkerTable.name, status: WorkerTable.status, ownerMemberId: MemberTable.id })
    .from(WorkerTable)
    .leftJoin(MemberTable, and(eq(MemberTable.organizationId, WorkerTable.org_id), eq(MemberTable.userId, WorkerTable.created_by_user_id)))
    .where(and(
      eq(WorkerTable.org_id, organizationId),
      eq(WorkerTable.id, instanceId),
      eq(WorkerTable.destination, "cloud"),
      eq(WorkerTable.sandbox_backend, CLOUD_INSTANCE_BACKEND),
    ))
    .limit(1)
  return row ?? null
}

export async function stopOrganizationCloudComputer(input: { organizationId: OrganizationId; instanceId: WorkerId }): Promise<ComputerStopOutcome> {
  const found = await readCloudComputer(input.organizationId, input.instanceId)
  if (!found) return { ok: false, reason: "not_found" }
  const computer: Computer = { id: found.id, name: found.name, status: "stopped", ownerMemberId: found.ownerMemberId }
  if (found.status === "stopped") return { ok: true, result: "already_stopped", computer }
  if (found.status === "provisioning" || found.status === "failed") return { ok: false, reason: found.status }
  if (!stopOverride && !cloudRuntimeConfigured()) return { ok: false, reason: "cloud_unavailable" }

  const result = await stopCloudWorker(found.id, stopOverride ?? {}).catch((error: unknown) => {
    logger.error("cloud computer stop failed", { worker_id: found.id, error })
    captureException(error, { component: "computer_stop", worker_id: found.id })
    return "not_stopped" as const
  })
  if (result === "stopped") return { ok: true, result: "stopped", computer }
  if (result === "busy" || result === "not_stopped") return { ok: false, reason: result }

  const current = await readCloudComputer(input.organizationId, input.instanceId)
  if (!current) return { ok: false, reason: "not_found" }
  if (current.status === "stopped") return { ok: true, result: "already_stopped", computer }
  return { ok: false, reason: current.status === "failed" ? "failed" : "provisioning" }
}
