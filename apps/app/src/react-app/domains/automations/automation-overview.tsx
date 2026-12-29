/** @jsxImportSource react */
import { useState, type ReactNode } from "react"
import { Archive, ArrowLeft, CalendarClock, ChevronRight, Clock3, Cloud, Ellipsis, Monitor, Pause, Pencil, Play, SlidersHorizontal } from "lucide-react"
import type { PartProps } from "@openwork/ui/modules"
import type { AutomationDetail, AutomationRun } from "@openwork/types/automations"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { nextRunLabel, runDate, runPreview, scheduleZone, shortSchedule } from "./automation-display"
import { formatAutomationSchedule, formatAutomationTime } from "./automation-format"
import { AutomationMark, RunOutcome } from "./automation-list"
import { runTextPreview, runUsageLabel } from "./automation-run-summary"
import { ACTIVE_RUN_STATUSES } from "./use-automations"

const stateNames = { active: "Active", inactive: "Paused", needs_attention: "Needs attention", archived: "Archived" }
const triggerNames = { scheduled: "Scheduled", recovery: "Recovery", manual: "Manual" }

type TaskActions = {
  back: () => void
  edit?: () => void
  archive: () => void
  toggle: () => void
  restore?: () => void
  run: () => void
  runInCloud?: () => void
  busy: boolean
  share: ReactNode
}

function DetailToolbar({ state, actions }: { state: AutomationDetail["automation"]["state"]; actions: TaskActions }) {
  const blocked = actions.busy || state === "needs_attention"
  return <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    <PublicPart path="automations.detail.back" value={{ label: "Automations", title: "Back to Automations", Icon: ArrowLeft, invoke: actions.back }}>
      {({ label, title, Icon, invoke }) => <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" aria-label={title} onClick={invoke}>
        <Icon />{label}
      </Button>}
    </PublicPart>
    <div className="flex flex-wrap items-center gap-2">
      {state === "archived" ? actions.restore && (
        <PublicPart path="automations.detail.toolbar.restore" value={{ disabled: actions.busy }}>
          <Button variant="outline" disabled={actions.busy} onClick={actions.restore}>Restore</Button>
        </PublicPart>
      ) : <>
        {actions.share}
        {actions.edit && <PublicPart path="automations.detail.toolbar.edit" value={{ label: "Edit", Icon: Pencil, invoke: actions.edit }}>
          {({ label, Icon, invoke }) => <Button variant="outline" onClick={invoke}><Icon />{label}</Button>}
        </PublicPart>}
        <PublicPart path="automations.detail.toolbar.run" value={{ disabled: blocked }}>
          <Button disabled={blocked} onClick={actions.run}><Play />Run now</Button>
        </PublicPart>
        <DropdownMenu>
          <PublicPart path="automations.detail.toolbar.more" value={{ title: "More automation actions", Icon: Ellipsis }}>
            {({ title, Icon }) => <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={title} />}><Icon /></DropdownMenuTrigger>}
          </PublicPart>
          <DropdownMenuContent align="end" className="w-52">
            {state === "active" || state === "inactive" ? (
              <PublicPart path="automations.detail.toolbar.schedule" value={{ active: state === "active", disabled: actions.busy }}>
                <DropdownMenuItem disabled={actions.busy} onClick={actions.toggle}>
                  {state === "active" ? <><Pause />Pause schedule</> : <><Play />Resume schedule</>}
                </DropdownMenuItem>
              </PublicPart>
            ) : null}
            {actions.runInCloud && <PublicPart path="automations.detail.toolbar.runInCloud" value={{ disabled: blocked }}>
              <DropdownMenuItem data-automation-run-in-cloud disabled={blocked} onClick={actions.runInCloud}><Cloud />Run in cloud</DropdownMenuItem>
            </PublicPart>}
            {state !== "needs_attention" || actions.runInCloud ? <DropdownMenuSeparator /> : null}
            <PublicPart path="automations.detail.toolbar.archive" value={{ disabled: actions.busy }}>
              <DropdownMenuItem disabled={actions.busy} variant="destructive" onClick={actions.archive}><Archive />Archive automation</DropdownMenuItem>
            </PublicPart>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    </div>
  </div>
}

function Instructions({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const preview = runTextPreview(text, 340, expanded)
  return <PublicPart path="automations.detail.instructions" value={{}}>
    <section aria-label="Instructions" className="mt-2 max-w-[78ch]">
      <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-muted-foreground">{preview.text}</p>
      {preview.long && <PublicPart path="automations.detail.instructions.toggle" value={{
        label: expanded ? "Show less" : "Show full instructions", expanded, invoke: () => setExpanded(!expanded),
      }}>
        {({ label, invoke }) => <Button variant="link" size="xs" className="px-0" aria-expanded={expanded} onClick={invoke}>{label}</Button>}
      </PublicPart>}
    </section>
  </PublicPart>
}

function Setting({ field, label, children }: {
  field: PartProps<"automations.detail.settings.value">["field"]
  label: ReactNode
  children: ReactNode
}) {
  return <div className="grid min-h-11 grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 py-2 text-sm @md:grid-cols-[9rem_minmax(0,1fr)]">
    <dt className="flex items-center gap-2.5 text-muted-foreground">{label}</dt>
    <dd className="wrap-anywhere"><PublicPart path="automations.detail.settings.value" value={{ field }}>{children}</PublicPart></dd>
  </div>
}

function TaskSettings({ detail, model }: { detail: AutomationDetail; model: string }) {
  const { automation: task, revision } = detail
  const schedule = revision.schedule
  const cloud = revision.executionTarget === "cloud"
  const duration = revision.maximumRuntimeMs / 1000
  const next = task.state === "needs_attention" ? "Paused until the issue is resolved" : nextRunLabel(task, schedule)
  const zone = schedule.kind === "event" ? undefined : schedule.timezone
  return <section aria-label="Schedule and settings" className="border-y border-border">
    <dl className="divide-y divide-border/70">
      <Setting field="schedule" label={<PublicPart path="automations.detail.settings.schedule" value={{ label: "Schedule", Icon: CalendarClock, kind: schedule.kind }}>
        {({ label, Icon }) => <><Icon className="size-4" strokeWidth={1.6} aria-hidden="true" />{label}</>}
      </PublicPart>}>
        <span title={formatAutomationSchedule(schedule)}>{shortSchedule(schedule, zone)}</span>
        {zone && (schedule.kind === "weekly" || schedule.kind === "daily") ? <span className="ml-2 text-xs text-muted-foreground" title={zone}>{scheduleZone(zone)}</span> : null}
      </Setting>
      <Setting field="nextRun" label={<PublicPart path="automations.detail.settings.nextRun" value={{ label: "Next run", Icon: Clock3, state: task.state }}>
        {({ label, Icon }) => <><Icon className="size-4" strokeWidth={1.6} aria-hidden="true" />{label}</>}
      </PublicPart>}>{next}</Setting>
      <Setting field="target" label={<PublicPart path="automations.detail.settings.target" value={{ label: "Runs on", Icon: cloud ? Cloud : Monitor, target: cloud ? "cloud" : "desktop" }}>
        {({ label, Icon }) => <><Icon className="size-4" strokeWidth={1.6} aria-hidden="true" />{label}</>}
      </PublicPart>}>{cloud ? "Cloud computer" : "Desktop computer"}<span className="ml-2 text-xs text-muted-foreground">{cloud ? "Works while your computer is off" : "Keep OpenWork open and connected"}</span></Setting>
    </dl>
    <Collapsible className="border-t border-border/70">
      <PublicPart path="automations.detail.settings.more" value={{ label: "More settings", Icon: SlidersHorizontal }}>
        {({ label, Icon }) => <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2.5 text-sm text-muted-foreground hover:text-foreground">
          <Icon className="size-4" strokeWidth={1.6} />{label}<ChevronRight className="ml-auto size-4 group-aria-expanded:rotate-90" />
        </CollapsibleTrigger>}
      </PublicPart>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-150 ease-out data-starting-style:h-0 data-ending-style:h-0 data-ending-style:duration-120 motion-reduce:transition-none">
        <dl className="divide-y divide-border/70 border-t border-border/70">
          <Setting field="model" label={<PublicPart path="automations.detail.settings.model" value={{ label: "Model" }}>{({ label }) => label}</PublicPart>}>
            {model === "openwork-cloud/default" ? "Cloud default" : model}
          </Setting>
          <Setting field="timeLimit" label={<PublicPart path="automations.detail.settings.timeLimit" value={{ label: "Time limit" }}>{({ label }) => label}</PublicPart>}>
            {duration < 60 ? `${duration} seconds` : `${Math.round(duration / 60)} min`}
          </Setting>
          <Setting field="integrations" label={<PublicPart path="automations.detail.settings.integrations" value={{ label: "Integrations" }}>{({ label }) => label}</PublicPart>}>
            Your available OpenWork Connect tools
          </Setting>
          <Setting field="revision" label={<PublicPart path="automations.detail.settings.revision" value={{ label: "Revision" }}>{({ label }) => label}</PublicPart>}>
            {revision.version}
          </Setting>
        </dl>
      </CollapsibleContent>
    </Collapsible>
  </section>
}

type HistoryProps = {
  runs: readonly AutomationRun[]
  activeId: string | null
  busy: boolean
  loading: boolean
  failed: boolean
  retry: () => void
  onOpen: (run: AutomationRun) => void
  onClose: () => void
  onCancel: (id: string) => void
  pending?: readonly { runId: string | null }[]
  approvals: ReactNode
  receipt: ReactNode
}

export function AutomationHistoryHeading({ count }: { count: number }) {
  return <PublicPart path="automations.detail.history.heading" value={{ label: "Run history", count }}>
    {({ label }) => label}
  </PublicPart>
}

export function AutomationHistoryEmpty({ className }: { className: string }) {
  return <PublicPart path="automations.detail.history.empty" value={{ label: "No runs yet." }}>
    {({ label }) => <p className={className}>{label}</p>}
  </PublicPart>
}

export function AutomationHistoryItem({ run, selected, pendingApproval, children }: {
  run: AutomationRun; selected: boolean; pendingApproval: boolean; children: ReactNode
}) {
  return <PublicPart path="automations.detail.history.item" value={{ status: run.status, trigger: run.trigger, selected, pendingApproval }}>
    {children}
  </PublicPart>
}

function RunHistory({ history }: { history: HistoryProps }) {
  const { runs, activeId } = history
  return <section aria-labelledby="automation-history-heading">
    <h3 id="automation-history-heading" className="mb-3 text-sm font-semibold text-foreground"><AutomationHistoryHeading count={runs.length} /></h3>
    {history.approvals}
    {history.loading && <PublicPart path="automations.detail.history.loading" value={{}}><Skeleton className="h-14 rounded-lg" /></PublicPart>}
    {history.failed && <div className="flex items-center gap-3 text-sm">
      <PublicPart path="automations.detail.history.error" value={{}}><span role="alert">Couldn’t load run history.</span></PublicPart>
      <PublicPart path="automations.detail.history.retry" value={{ label: "Try again" }}>
        {({ label }) => <Button variant="outline" size="sm" onClick={history.retry}>{label}</Button>}
      </PublicPart>
    </div>}
    {!history.failed && !history.loading && !runs.length && !activeId && <AutomationHistoryEmpty className="py-3 text-sm text-muted-foreground" />}
    {activeId && !runs.some(run => run.id === activeId) && <div className="space-y-3 pb-4">
      <PublicPart path="automations.detail.history.close" value={{ label: "Close run", invoke: history.onClose }}>
        {({ label, invoke }) => <Button variant="ghost" size="sm" onClick={invoke}>{label}</Button>}
      </PublicPart>
      {history.receipt}
    </div>}
    <ul className={runs.length ? "divide-y divide-border border-y border-border" : undefined}>
      {runs.map(run => {
        const open = run.id === activeId
        const at = run.startedAt ?? run.scheduledFor ?? run.createdAt
        const running = ACTIVE_RUN_STATUSES.has(run.status)
        const needsYes = history.pending?.some(approval => approval.runId === run.id)
        const summary = runPreview(run)
        const usage = runUsageLabel(run.usage, true)
        return <li key={run.id} data-automation-history-row={run.id}>
          <AutomationHistoryItem run={run} selected={open} pendingApproval={Boolean(needsYes)}>
            <div className="flex items-center gap-2">
              <PublicPart path="automations.detail.history.item.open" value={{ selected: open, status: run.status }}>
                <button className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring" type="button" aria-expanded={open} onClick={() => open ? history.onClose() : history.onOpen(run)}>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <time className="font-medium tabular-nums" title={formatAutomationTime(at)} dateTime={new Date(at).toISOString()}>{runDate(at)}</time>
                      <span className="text-xs text-muted-foreground">{triggerNames[run.trigger]}</span>
                      {needsYes && <span data-run-needs-yes className="text-xs font-medium text-warning">Needs your yes</span>}
                    </span>
                    {!open && summary && <span className="truncate text-xs text-muted-foreground">{summary}</span>}
                  </span>
                  {!open && <span className="inline-flex max-w-[36%] text-muted-foreground"><RunOutcome run={run} /></span>}
                </button>
              </PublicPart>
              {running && <PublicPart path="automations.detail.history.item.cancel" value={{ disabled: history.busy }}>
                <Button variant="outline" size="sm" disabled={history.busy} onClick={() => history.onCancel(run.id)}>Cancel</Button>
              </PublicPart>}
            </div>
            {open && <div className="min-w-0 space-y-3 pb-4 pl-8 pr-2 pt-2" data-open-automation-run={run.id}>
              {history.receipt}
              {usage && <PublicPart path="automations.detail.history.item.usage" value={{}}>
                <p className="text-xs text-muted-foreground">Tokens: {usage}</p>
              </PublicPart>}
            </div>}
          </AutomationHistoryItem>
        </li>
      })}
    </ul>
  </section>
}

export function AutomationOverview({ detail, model, actions, alerts, history }: {
  detail: AutomationDetail
  model: string
  actions: TaskActions
  alerts: ReactNode
  history: HistoryProps
}) {
  const { automation: task, revision } = detail
  return <div className="@container mx-auto w-full max-w-[840px] space-y-6 px-5 pb-12 pt-4 sm:px-8" data-automation-overview>
    <PublicPart path="automations.detail.toolbar" value={{ state: task.state, busy: actions.busy, editable: Boolean(actions.edit) }}>
      <DetailToolbar state={task.state} actions={actions} />
    </PublicPart>
    <header>
      <PublicPart path="automations.detail.heading" value={{ state: task.state }}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <AutomationMark item={detail} />
          <h2 className="min-w-0 wrap-anywhere text-xl font-semibold tracking-tight">{task.name}</h2>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 rounded-full ${task.state === "needs_attention" ? "bg-warning" : task.state === "active" ? "bg-green-9" : "bg-muted-foreground/60"}`} />{stateNames[task.state]}
          </span>
        </div>
      </PublicPart>
      <Instructions key={revision.id} text={revision.instructions} />
    </header>
    {alerts}
    <TaskSettings detail={detail} model={model} />
    <RunHistory history={history} />
  </div>
}
