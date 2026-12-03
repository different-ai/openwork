import { appLogger } from "../observability/logger.js"
import { countOutcome } from "../observability/outcome-metrics.js"

type Responsible = "openwork" | "provider" | "user_account" | "user_action" | "unknown"
const reasons: Readonly<Partial<Record<string, Responsible>>> = {
  none: "unknown",
  unknown: "unknown",
  overlap: "openwork",
  runner_unavailable: "user_action",
  lease_lost: "openwork",
  owner_membership_lost: "user_account",
  model_access_lost: "user_account",
  provider_unavailable: "provider",
  connect_access_unavailable: "openwork",
  openwork_web_access_required: "openwork",
  execution_runtime_unavailable: "openwork",
  connection_action_required: "user_account",
  execution_failed: "unknown",
  execution_timed_out: "unknown",
  internal_error: "openwork",
}

type Transition = {
  trigger: string
  executionTarget?: "desktop" | "cloud"
  result: string
  reason?: string | null
}

const log = appLogger.child({ component: "automation" })

export function emitScheduledOutcome(transition: Transition, write = publish) {
  if (transition.trigger !== "scheduled") return
  const { result } = transition
  if (result !== "succeeded" && result !== "failed" && result !== "skipped") return
  const code = transition.reason ?? (result === "succeeded" ? "none" : "unknown")
  const responsible = Object.hasOwn(reasons, code) ? reasons[code] : undefined
  write({ placement: transition.executionTarget ?? "desktop", result, reason: responsible ? code : "unknown", responsible: responsible ?? "unknown" })
}

function publish(fields: { placement: string; result: string; reason: string; responsible: string }) {
  countOutcome("openwork.den.automation.outcomes", fields)
  log.info("scheduled automation completed", fields)
}
