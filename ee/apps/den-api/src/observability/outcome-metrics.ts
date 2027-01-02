import { getRuntimeState } from "./runtime.js"

export type OutcomeMetric = "openwork.den.workspace.sync" | "openwork.den.requests" | "openwork.den.connector.attempts" | "openwork.den.connector.outcomes" | "openwork.den.automation.outcomes"

export function countOutcome(name: OutcomeMetric, attributes: Record<string, string>) {
  getRuntimeState().countOutcome?.(name, attributes)
}

export function httpOutcome(status: number) {
  return {
    http_status_class: `${Math.floor(status / 100)}xx`,
    final_outcome: status < 400 ? "ok" : status < 500 ? "rejected" : "failed",
  }
}
