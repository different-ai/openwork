import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight } from "lucide-react"
import type { CloudRun } from "@openwork/types/den/remote-sessions"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { useRemoteHelperScope } from "./use-remote-helper-scope"
import type { RemoteThreadEntry } from "./remote-thread-store"

const runStatus: Record<CloudRun["status"], string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Stopped",
  unknown: "Outcome unconfirmed",
}

export function cloudRunHistoryKey(org: string, scope: string, sessionId: string) {
  return ["den", "cloud-chat-runs", org, scope, sessionId]
}

export function CloudRunHistory({ entry }: { entry: RemoteThreadEntry }) {
  const scope = useRemoteHelperScope()
  const principalId = useDenAuth().verifiedIdentity?.principalId
  const sessionId = entry.start.cloudChat ? entry.start.sessionId : null
  const access = useCloudChatAccess(sessionId ? scope : null)
  const [open, setOpen] = useState(false)
  const target = scope && sessionId && access.enabled && access.client && access.organizationId === entry.organizationId
    ? { client: access.client, key: cloudRunHistoryKey(entry.organizationId, scope, sessionId), org: entry.organizationId, sessionId }
    : null
  const history = useQuery({
    queryKey: target?.key ?? ["den", "cloud-chat-runs", null],
    queryFn: async ({ signal }) => {
      if (!target || !principalId) throw new Error("Cloud chat is not available.")
      const result = await target.client.getCloudChatRuns(target.org, target.sessionId, signal)
      if (result.conversation.createdBy !== principalId || result.conversation.organizationId !== target.org
        || result.conversation.nativeSessionId !== target.sessionId) throw new Error("Cloud chat is not available.")
      return result
    },
    enabled: open && target !== null,
    refetchInterval: 10_000,
    retry: false,
    networkMode: "always",
    gcTime: 0,
  })
  if (!target) return null
  const runs = history.data?.runs ?? []
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="xs" className="shrink-0 text-muted-foreground titlebar-no-drag" />}>
        Run history
        <ChevronRight aria-hidden="true" className={open ? "rotate-90" : undefined} />
      </PopoverTrigger>
      <PopoverContent align="end" className="gap-2 rounded-xl" data-remote-run-history="">
        <PopoverTitle className="text-sm">Run history</PopoverTitle>
        {history.isError ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground" role="status">
            Couldn’t refresh run history.
            <Button variant="ghost" size="xs" onClick={() => void history.refetch()}>Retry</Button>
          </div>
        ) : history.isPending ? <Skeleton className="h-4 w-2/3" aria-label="Loading run history" />
          : runs.length === 0 ? <p className="text-xs text-muted-foreground">No runs recorded yet.</p> : null}
        {runs.length > 0 ? <CloudRunHistoryList runs={runs} /> : null}
      </PopoverContent>
    </Popover>
  )
}

export function CloudRunHistoryList({ runs }: { runs: readonly CloudRun[] }) {
  return (
    <ol className="divide-y divide-border">
      {runs.map((run) => (
        <li key={run.id} className="flex items-center justify-between gap-2 py-2 text-xs">
          <span className="min-w-0">
            <span className="block truncate" title={run.computerLabel ?? undefined}>
              {run.computerLabel ?? (run.computerId === null ? "No computer" : "Computer")}
            </span>
            <span className="block text-muted-foreground">{new Date(run.createdAt).toLocaleString()}</span>
          </span>
          <span className="shrink-0 text-muted-foreground">{runStatus[run.status]}</span>
        </li>
      ))}
    </ol>
  )
}
