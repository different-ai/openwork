/** @jsxImportSource react */
import { useState, type ReactNode } from "react"
import { Archive, ArrowLeft, CalendarClock, ChevronRight, Clock3, Cloud, Ellipsis, Monitor, Pause, Pencil, Play, SlidersHorizontal } from "lucide-react"
import type { AutomationDetail, AutomationRun } from "@openwork/types/automations"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { nextRunLabel, runDate, runPreview, scheduleZone, shortSchedule } from "./automation-display"
import { formatAutomationSchedule, formatAutomationTime } from "./automation-format"
import { AutomationMark, RunOutcome } from "./automation-list"
import { runTextPreview, runUsageLabel } from "./automation-run-summary"
import { ACTIVE_RUN_STATUSES } from "./use-automations"
import { t } from "@/i18n"

const stateNames = { get active() { return t("settings.active"); }, get inactive() { return t("automations.state_paused"); }, get needs_attention() { return t("automations.needs_attention"); }, get archived() { return t("automations.state_archived"); } }
const triggerNames = { get scheduled() { return t("automations.scheduled"); }, get recovery() { return t("settings.tab_recovery"); }, get manual() { return t("automations.manual"); } }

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
    <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" aria-label={t("automations.back_to_automations")} onClick={actions.back}>
      <ArrowLeft />{t("common.automations")}
    </Button>
    <div className="flex flex-wrap items-center gap-2">
      {state === "archived" ? actions.restore && <Button variant="outline" disabled={actions.busy} onClick={actions.restore}>{t("automations.restore")}</Button> : <>
        {actions.share}
        {actions.edit && <Button variant="outline" onClick={actions.edit}><Pencil />{t("common.edit")}</Button>}
        <Button disabled={blocked} onClick={actions.run}><Play />{t("agents.panel_run_now")}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={t("automations.more_automation_actions")} />}><Ellipsis /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {state === "active" || state === "inactive" ? <DropdownMenuItem disabled={actions.busy} onClick={actions.toggle}>
              {state === "active" ? <><Pause />{t("automations.pause_schedule")}</> : <><Play />{t("automations.resume_schedule")}</>}
            </DropdownMenuItem> : null}
            {actions.runInCloud && <DropdownMenuItem data-automation-run-in-cloud disabled={blocked} onClick={actions.runInCloud}><Cloud />{t("automations.run_in_cloud")}</DropdownMenuItem>}
            {state !== "needs_attention" || actions.runInCloud ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem disabled={actions.busy} variant="destructive" onClick={actions.archive}><Archive />{t("automations.archive_automation")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    </div>
  </div>
}

function Instructions({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const preview = runTextPreview(text, 340, expanded)
  return <section aria-label={t("extensions.add_instructions_label")} className="mt-2 max-w-[78ch]">
    <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-muted-foreground">{preview.text}</p>
    {preview.long && <Button variant="link" size="xs" className="px-0" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? t("text_activity.show_less") : t("automations.show_full_instructions")}</Button>}
  </section>
}

function Setting({ label, icon: Icon, children }: { label: string; icon?: typeof Clock3; children: ReactNode }) {
  return <div className="grid min-h-11 grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 py-2 text-sm @md:grid-cols-[9rem_minmax(0,1fr)]">
    <dt className="flex items-center gap-2.5 text-muted-foreground">{Icon ? <Icon className="size-4" strokeWidth={1.6} aria-hidden="true" /> : null}{label}</dt>
    <dd className="wrap-anywhere">{children}</dd>
  </div>
}

function TaskSettings({ detail, model }: { detail: AutomationDetail; model: string }) {
  const { automation: task, revision } = detail
  const schedule = revision.schedule
  const cloud = revision.executionTarget === "cloud"
  const duration = revision.maximumRuntimeMs / 1000
  const next = task.state === "needs_attention" ? t("automations.paused_until_the_issue_is_resolved") : nextRunLabel(task, schedule)
  const zone = schedule.kind === "event" ? undefined : schedule.timezone
  return <section aria-label={t("automations.schedule_and_settings")} className="border-y border-border">
    <dl className="divide-y divide-border/70">
      <Setting icon={CalendarClock} label={t("automations.schedule")}><span title={formatAutomationSchedule(schedule)}>{shortSchedule(schedule, zone)}</span>{zone && (schedule.kind === "weekly" || schedule.kind === "daily") ? <span className="ml-2 text-xs text-muted-foreground" title={zone}>{scheduleZone(zone)}</span> : null}</Setting>
      <Setting icon={Clock3} label={t("automations.next_run")}>{next}</Setting>
      <Setting icon={cloud ? Cloud : Monitor} label={t("common.runs_on")}>{cloud ? t("composer.computer_type_cloud") : t("automations.desktop_computer")}<span className="ml-2 text-xs text-muted-foreground">{cloud ? t("automations.works_while_your_computer_is_off") : t("automations.keep_openwork_open_and_connected")}</span></Setting>
    </dl>
    <Collapsible className="border-t border-border/70">
      <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2.5 text-sm text-muted-foreground hover:text-foreground">
        <SlidersHorizontal className="size-4" strokeWidth={1.6} />{t("automations.more_settings")}<ChevronRight className="ml-auto size-4 group-aria-expanded:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-150 ease-out data-starting-style:h-0 data-ending-style:h-0 data-ending-style:duration-120 motion-reduce:transition-none">
        <dl className="divide-y divide-border/70 border-t border-border/70">
          <Setting label={t("extensions.badge_model")}>{model === "openwork-cloud/default" ? t("automations.cloud_default") : model}</Setting>
          <Setting label={t("automations.time_limit")}>{duration < 60 ? t("automations.seconds", { duration }) : t("automations.min", { round: Math.round(duration / 60) })}</Setting>
          <Setting label={t("automations.integrations")}>{t("automations.your_available_openwork_connect_tools")}</Setting>
          <Setting label={t("automations.revision")}>{revision.version}</Setting>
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

function RunHistory({ history }: { history: HistoryProps }) {
  const { runs, activeId } = history
  return <section aria-labelledby="automation-history-heading">
    <h3 id="automation-history-heading" className="mb-3 text-sm font-semibold text-foreground">{t("common.run_history")}</h3>
    {history.approvals}
    {history.loading && <Skeleton className="h-14 rounded-lg" />}
    {history.failed && <div className="flex items-center gap-3 text-sm"><span role="alert">{t("common.couldnt_load_run_history")}</span><Button variant="outline" size="sm" onClick={history.retry}>{t("common.try_again")}</Button></div>}
    {!history.failed && !history.loading && !runs.length && !activeId && <p className="py-3 text-sm text-muted-foreground">{t("automations.no_runs_yet")}</p>}
    {activeId && !runs.some(run => run.id === activeId) && <div className="space-y-3 pb-4">
      <Button variant="ghost" size="sm" onClick={history.onClose}>{t("automations.close_run")}</Button>{history.receipt}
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
          <div className="flex items-center gap-2">
            <button className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring" type="button" aria-expanded={open} onClick={() => open ? history.onClose() : history.onOpen(run)}>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <time className="font-medium tabular-nums" title={formatAutomationTime(at)} dateTime={new Date(at).toISOString()}>{runDate(at)}</time>
                  <span className="text-xs text-muted-foreground">{triggerNames[run.trigger]}</span>
                  {needsYes && <span data-run-needs-yes className="text-xs font-medium text-warning">{t("automations.needs_your_yes")}</span>}
                </span>
                {!open && summary && <span className="truncate text-xs text-muted-foreground">{summary}</span>}
              </span>
              {!open && <span className="inline-flex max-w-[36%] text-muted-foreground"><RunOutcome run={run} /></span>}
            </button>
            {running && <Button variant="outline" size="sm" disabled={history.busy} onClick={() => history.onCancel(run.id)}>{t("common.cancel")}</Button>}
          </div>
          {open && <div className="min-w-0 space-y-3 pb-4 pl-8 pr-2 pt-2" data-open-automation-run={run.id}>
            {history.receipt}
            {usage && <p className="text-xs text-muted-foreground">{t("automations.tokens", { usage })}</p>}
          </div>}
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
    <DetailToolbar state={task.state} actions={actions} />
    <header>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <AutomationMark item={detail} />
        <h2 className="min-w-0 wrap-anywhere text-xl font-semibold tracking-tight">{task.name}</h2>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={`size-1.5 rounded-full ${task.state === "needs_attention" ? "bg-warning" : task.state === "active" ? "bg-green-9" : "bg-muted-foreground/60"}`} />{stateNames[task.state]}
        </span>
      </div>
      <Instructions key={revision.id} text={revision.instructions} />
    </header>
    {alerts}
    <TaskSettings detail={detail} model={model} />
    <RunHistory history={history} />
  </div>
}
