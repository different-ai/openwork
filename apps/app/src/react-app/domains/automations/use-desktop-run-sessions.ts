import { useMemo } from "react"
import { useQueries, useQuery, skipToken } from "@tanstack/react-query"
import type { AutomationRun } from "@openwork/types/automations"
import type { WorkspaceSessionGroup } from "@/app/types"
import { useAutomationsDenContext, AUTOMATIONS_SLOW_POLL_MS } from "./use-automations"
import { desktopRunIds } from "./desktop-run-sessions"

function collectRuns(queries: { data?: { items: AutomationRun[] } }[]) {
  return queries.flatMap(query => query.data?.items ?? [])
}

export function useDesktopRunSessions(groups: WorkspaceSessionGroup[], enabled: boolean) {
  const { client, ready, organizationId, queryRoot } = useAutomationsDenContext()
  const titles = useMemo(() => {
    const result = new Set<string>()
    if (enabled && ready) for (const group of groups) {
      for (const session of group.sessions) if (session.title?.startsWith("Automation: ")) result.add(session.title)
    }
    return result
  }, [enabled, groups, ready])
  const list = useQuery({
    queryKey: [...queryRoot, "list"],
    queryFn: client && organizationId ? () => client.listAutomations(organizationId, { limit: 100 }) : skipToken,
    enabled: titles.size > 0,
    staleTime: AUTOMATIONS_SLOW_POLL_MS,
  })
  const candidates = list.data?.items.filter(({ automation }) => titles.has(`Automation: ${automation.name}`.slice(0, 120))) ?? []
  const runs = useQueries({
    queries: client && organizationId ? candidates.map(({ automation }) => ({
      queryKey: [...queryRoot, "runs", automation.id],
      queryFn: () => client.listAutomationRuns(organizationId, automation.id, { limit: 100 }),
      staleTime: AUTOMATIONS_SLOW_POLL_MS,
      retry: false,
    })) : [],
    combine: collectRuns,
  })
  return useMemo(() => desktopRunIds(enabled && ready
    ? [...runs, ...(list.data?.items.flatMap(item => item.latestRun ? [item.latestRun] : []) ?? [])]
    : []), [enabled, ready, list.data, runs])
}
