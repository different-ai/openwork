import { skipToken, useQueries, useQuery } from "@tanstack/react-query"
import type { AutomationRun, AutomationRunReceipt } from "@openwork/types/automations"
import { AUTOMATION_SESSION_TITLE_PREFIX } from "@/react-app/kernel/session-extensions"
import { ACTIVE_RUN_STATUSES, AUTOMATIONS_FAST_POLL_MS, AUTOMATIONS_SLOW_POLL_MS, useAutomationsDenContext } from "./use-automations"

function automationTitle(name: string) {
  return `${AUTOMATION_SESSION_TITLE_PREFIX}${name}`.slice(0, 120)
}

function matchesSession(run: AutomationRun, workspaceId: string, sessionId: string) {
  const thread = run.executionThread
  return thread?.executionLocation === "desktop" && thread.workspaceId === workspaceId && thread.nativeThreadId === sessionId
}

export function useSessionAutomationRun({ workspaceId, sessionId, sessionTitle }: {
  workspaceId: string
  sessionId: string
  sessionTitle: string | null
}): AutomationRunReceipt | null {
  const { client, organizationId, ready, queryRoot } = useAutomationsDenContext()
  const eligible = ready && Boolean(workspaceId && sessionId && sessionTitle?.startsWith(AUTOMATION_SESSION_TITLE_PREFIX))
  const list = useQuery({
    queryKey: [...queryRoot, "list"],
    queryFn: client && organizationId ? () => client.listAutomations(organizationId, { limit: 100 }) : skipToken,
    enabled: eligible,
    staleTime: AUTOMATIONS_SLOW_POLL_MS,
    retry: false,
    refetchInterval: query => query.state.status !== "error" && query.state.data?.items.some(({ automation, latestRun }) =>
      automationTitle(automation.name) === sessionTitle && latestRun && ACTIVE_RUN_STATUSES.has(latestRun.status))
      ? AUTOMATIONS_FAST_POLL_MS : false,
  })
  const items = eligible && !list.isError ? list.data?.items ?? [] : []
  const candidates = items.filter(({ automation }) => automationTitle(automation.name) === sessionTitle)
  const histories = useQueries({
    queries: client && organizationId ? candidates.map(({ automation }) => ({
      queryKey: [...queryRoot, "runs", automation.id],
      queryFn: () => client.listAutomationRuns(organizationId, automation.id, { limit: 100 }),
      staleTime: AUTOMATIONS_SLOW_POLL_MS,
      retry: false,
    })) : [],
  })
  const run = items.find(({ latestRun }) => latestRun && matchesSession(latestRun, workspaceId, sessionId))?.latestRun
    ?? histories.flatMap(history => history.isError ? [] : history.data?.items ?? [])
      .find(candidate => matchesSession(candidate, workspaceId, sessionId))
  const receipt = useQuery({
    queryKey: [...queryRoot, "receipt", run?.id ?? null],
    queryFn: run && client && organizationId ? () => client.getAutomationRun(organizationId, run.id) : skipToken,
    staleTime: AUTOMATIONS_SLOW_POLL_MS,
    retry: false,
    refetchInterval: query => {
      const current = query.state.data?.run
      return query.state.status !== "error" && current && matchesSession(current, workspaceId, sessionId)
        && ACTIVE_RUN_STATUSES.has(current.status) ? AUTOMATIONS_FAST_POLL_MS : false
    },
  })
  return run && !receipt.isError && receipt.data?.run.id === run.id && matchesSession(receipt.data.run, workspaceId, sessionId)
    ? receipt.data : null
}
