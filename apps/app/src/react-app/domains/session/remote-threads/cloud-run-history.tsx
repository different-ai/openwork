import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight } from "lucide-react"
import type { CloudChatModel, CloudRun } from "@openwork/types/den/remote-sessions"

import { readDenSettings } from "@/app/lib/den"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { cloudRunsQuery } from "./cloud-runs-query"
import { useRemoteHelperScope } from "./use-remote-helper-scope"
import type { RemoteThreadEntry } from "./remote-thread-store"
import { currentLocale } from "@/i18n"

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
const emptyRuns: readonly CloudRun[] = []
const runTime = (at: Date) => new Intl.DateTimeFormat(currentLocale(), { dateStyle: "medium", timeStyle: "short" }).format(at)

export { cloudRunHistoryKey } from "./cloud-runs-query"

export function CloudRunHistory({ entry }: { entry: RemoteThreadEntry }) {
  const scope = useRemoteHelperScope()
  const sessionId = entry.start.cloudChat ? entry.start.sessionId : null
  const access = useCloudChatAccess(sessionId ? scope : null)
  const [open, setOpen] = useState(false)
  const settings = readDenSettings()
  const org = entry.organizationId
  const client = access.enabled && access.organizationId === org ? access.client : null
  const { available, options } = cloudRunsQuery({ client, org, scope, sessionId, settings })
  const history = useQuery({
    ...options,
    enabled: open && available,
    refetchInterval: open ? 10_000 : false,
    notifyOnChangeProps: open ? undefined : [],
  })
  const runs = history.data ?? emptyRuns
  const catalog = useQuery({
    queryKey: ["den", "cloud-chat-composer", settings.baseUrl, available ? org : null, scope],
    queryFn: ({ signal }) => {
      if (!client) throw new Error("Cloud chat is not available.")
      return client.getCloudChatComposer(org, signal)
    },
    enabled: open && available && runs.some((run) => Boolean(run.modelId)),
    staleTime: 30_000,
    retry: false,
    notifyOnChangeProps: open ? undefined : [],
  })
  if (!available) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="xs" className="shrink-0 text-muted-foreground titlebar-no-drag pointer-coarse:h-9" />}>
        Run history
        <ChevronRight aria-hidden="true" className={open ? "rotate-90" : undefined} />
      </PopoverTrigger>
      <PopoverContent align="end" className="gap-2 rounded-xl" data-remote-run-history="">
        <PopoverTitle className="text-sm">Run history</PopoverTitle>
        {history.isError || history.data === null ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span role="status">{runs.length ? "Couldn’t refresh run history." : "Couldn’t load run history."}</span>
            <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => void history.refetch({ cancelRefetch: false })}>Retry</Button>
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
                <time dateTime={run.createdAt}>{runTime(new Date(run.createdAt))}</time>
              </div>
            </div>
            <span className={`max-w-1/2 text-right ${run.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{runStatus[run.status]}</span>
          </li>
        )
      })}
    </ol>
  )
}
