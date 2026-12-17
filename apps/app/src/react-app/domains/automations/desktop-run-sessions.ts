import type { AutomationRun } from "@openwork/types/automations"

export function desktopRunIds(runs: readonly Pick<AutomationRun, "executionThread">[]) {
  const result = new Map<string, Set<string>>()
  for (const { executionThread: thread } of runs) {
    if (thread?.executionLocation !== "desktop" || !thread.workspaceId || !thread.nativeThreadId) continue
    const sessions = result.get(thread.workspaceId) ?? new Set<string>()
    sessions.add(thread.nativeThreadId)
    result.set(thread.workspaceId, sessions)
  }
  return result
}
