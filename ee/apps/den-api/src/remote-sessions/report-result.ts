export type RemoteSessionReportResult = "reported" | "not_found" | "conflict" | "retired" | { lastObservedAt: number }

/** Classify a failed update using only the primary read scoped to the command's org and member. */
export function classifyUnchangedSessionReport(
  row: { status: string; claimed_by_runner_id: string | null; session_observed_at: Date | null } | undefined,
  input: { runnerId: string; observedAt: number },
): RemoteSessionReportResult {
  if (!row) return "not_found"
  if (row.claimed_by_runner_id !== input.runnerId) return "conflict"
  if (row.status === "failed") return "retired"
  if (row.status === "delivered") {
    const lastObservedAt = row.session_observed_at?.getTime()
    if (lastObservedAt === input.observedAt) return "reported"
    if (lastObservedAt !== undefined && lastObservedAt > input.observedAt) return { lastObservedAt }
  }
  return "conflict"
}
