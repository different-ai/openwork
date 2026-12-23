import type { SandboxDecision } from "@openwork/types/den/sandbox-link"
import type { AppLogger } from "../observability/logger.js"
import { provisionWorker } from "../workers/provisioner.js"
import { resolveSandboxLink } from "./resolver.js"

export async function cloudComputerPlacement(organizationId: string, builtin: typeof provisionWorker = provisionWorker) {
  const decision = await resolveSandboxLink(organizationId, "cloud_computer")
  return { provision: builtin, decision }
}

export function logCloudComputerPlacement(logger: Pick<AppLogger, "debug">, workerId: string, decision: SandboxDecision) {
  if (decision.source === "none") return
  logger.debug("worker provisioning sandbox placement", {
    worker_id: workerId,
    sandbox_backend: decision.backend,
    sandbox_reason: decision.reason,
    sandbox_missing: decision.missing,
  })
}
