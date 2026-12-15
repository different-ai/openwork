import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight } from "lucide-react"
import type { CloudChatModel, CloudRun } from "@openwork/types/den/remote-sessions"

import { readDenSettings } from "@/app/lib/den"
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

const emptyModels: readonly CloudChatModel[] = []
const runTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

export function cloudRunHistoryKey(org: string, scope: string, sessionId: string) {
  return ["den", "cloud-chat-runs", org, scope, sessionId]
}

export function CloudRunHistory({ entry }: { entry: RemoteThreadEntry }) {
  const scope = useRemoteHelperScope()
  const principalId = useDenAuth().verifiedIdentity?.principalId
  const sessionId = entry.start.cloudChat ? entry.start.sessionId : null
  const access = useCloudChatAccess(sessionId ? scope : null)
  const [open, setOpen] = useState(false)
  const target = scope && principalId && sessionId && access.enabled && access.client && access.organizationId === entry.organizationId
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
    refetchInterval: open ? 10_000 : false,
    retry: false,
    networkMode: "always",
    gcTime: 0,
  })
  const runs = history.data?.runs ?? []
  const { baseUrl } = readDenSettings()
  const catalog = useQuery({
    queryKey: ["den", "cloud-chat-composer", baseUrl, target?.org, scope],
    queryFn: ({ signal }) => {
      if (!target) throw new Error("Cloud chat is not available.")
      return target.client.getCloudChatComposer(target.org, signal)
    },
    enabled: open && target !== null && runs.some((run) => Boolean(run.modelId)),
    staleTime: 30_000,
    retry: false,
  })
  if (!target) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="xs" className="shrink-0 text-muted-foreground titlebar-no-drag pointer-coarse:h-9" />}>
        Run history
        <ChevronRight aria-hidden="true" className={open ? "rotate-90" : undefined} />
      </PopoverTrigger>
      <PopoverContent align="end" className="gap-2 rounded-xl" data-remote-run-history="">
        <PopoverTitle className="text-sm">Run history</PopoverTitle>
        {history.isError ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span role="status">{runs.length ? "Couldn’t refresh run history." : "Couldn’t load run history."}</span>
            <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => void history.refetch()}>Retry</Button>
          </div>
        ) : history.isPending ? (
          <div className="flex min-h-11 items-center justify-between gap-2" role="status" aria-label="Loading run history">
            <div className="grid w-2/3 gap-1.5">
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-3 w-full" />
            </div>
            <Skeleton className="h-3 w-12" />
          </div>
        ) : runs.length === 0 ? <p className="text-xs text-muted-foreground">No runs recorded yet.</p> : null}
        {runs.length > 0 ? <CloudRunHistoryList runs={runs} models={catalog.data?.models} /> : null}
      </PopoverContent>
    </Popover>
  )
}

export function CloudRunHistoryList({ runs, models = emptyModels }: { runs: readonly CloudRun[]; models?: readonly CloudChatModel[] }) {
  const names = new Map(models.filter(({ id, name }) => name !== id).map(({ id, name }) => [id, name]))
  return (
    <ol className="divide-y divide-border">
      {runs.map((run) => {
        const computer = run.computerLabel || (run.computerId === null ? "No computer" : "Computer")
        const model = run.modelId ? names.get(run.modelId) : undefined
        return (
          <li key={run.id} className="flex min-h-11 items-start justify-between gap-3 py-2 text-xs">
            <div className="min-w-0">
              <div className="truncate font-medium" title={computer}>{computer}</div>
              <div className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
                {model ? <span className="min-w-0 truncate" title={model}>{model}</span> : null}
                <time dateTime={run.createdAt}>{runTime.format(new Date(run.createdAt))}</time>
              </div>
            </div>
            <span className={`max-w-1/2 text-right ${run.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{runStatus[run.status]}</span>
          </li>
        )
      })}
    </ol>
  )
}
