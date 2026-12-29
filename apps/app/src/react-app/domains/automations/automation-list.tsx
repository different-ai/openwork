/** @jsxImportSource react */
import { onboardingConnectorLogo } from "@/react-app/design-system/connector-logos"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { Archive, CalendarClock, CheckCircle2, ChevronRight, CircleDashed, CirclePause, CircleSlash, Clock3, Monitor, Plus, Repeat2, XCircle, Zap } from "lucide-react"
import type { AutomationDetail, AutomationRun } from "@openwork/types/automations"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { formatAutomationSchedule, formatAutomationTime } from "./automation-format"
import { compareNextRun, nextRunLabel, runTitle, shortSchedule } from "./automation-display"
import { groupByComputer } from "./automation-groups"

const columns = "grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-3 @2xl:grid-cols-[minmax(0,1fr)_11rem_9rem_1rem]"

export function renderAutomationDraftButton(placement: "header" | "empty", openEditor: () => void) {
  return <PublicPart path="automations.list.create" value={{ placement, label: "New Automation", Icon: Plus, invoke: openEditor }}>
    {({ label, Icon, invoke }) => <Button onClick={invoke}><Icon />{label}</Button>}
  </PublicPart>
}

export function AutomationListEmptyHeading({ reason, title }: { reason: "initial" | "search" | "archived"; title: string }) {
  return <PublicPart path="automations.list.empty" value={{ reason, title, Icon: CalendarClock }}>
    {({ title, Icon }) => <>
      <EmptyMedia variant="icon"><Icon /></EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
    </>}
  </PublicPart>
}

function AutomationColumns() {
  return <PublicPart path="automations.list.columns" value={{ slots: {
    name: <PublicPart path="automations.list.columns.name" value={{ label: "Automation" }}>
      {({ label }) => <span className="pl-11">{label}</span>}
    </PublicPart>,
    nextRun: <PublicPart path="automations.list.columns.nextRun" value={{ label: "Next run" }}>
      {({ label }) => <span>{label}</span>}
    </PublicPart>,
    lastRun: <PublicPart path="automations.list.columns.lastRun" value={{ label: "Last run" }}>
      {({ label }) => <span>{label}</span>}
    </PublicPart>,
  } }}>
    {({ slots }) => <div aria-hidden="true" className={`${columns} hidden border-b border-border px-2 pb-2 text-xs font-medium text-muted-foreground @2xl:grid`}>
      {slots.name}{slots.nextRun}{slots.lastRun}
    </div>}
  </PublicPart>
}

export function AutomationMark({ item }: { item: AutomationDetail }) {
  const { automation, revision } = item
  const device = revision.executionTarget ?? "desktop"
  const name = [automation.needsAttentionReason?.message, automation.name, revision.instructions.slice(0, 360)].filter(Boolean).join(" ")
  const logo = onboardingConnectorLogo(name)
  const Icon = device === "desktop" ? Monitor : revision.schedule.kind === "event" ? Zap
    : revision.schedule.kind === "calendar" || revision.schedule.kind === "weekly" ? CalendarClock : Repeat2
  const label = device === "cloud" ? "Cloud computer" : "Desktop computer"
  return <span data-automation-computer={device} title={label} className="grid size-8 shrink-0 place-items-center rounded-lg border border-border/70 bg-background text-muted-foreground">
    {logo ? <img src={logo} alt="" className="size-4 object-contain" /> : <Icon strokeWidth={1.5} className="size-4" aria-hidden="true" />}
    <span className="sr-only">{label}</span>
  </span>
}

export function RunOutcome({ run }: { run: AutomationRun }) {
  const Icon = run.status === "succeeded" ? CheckCircle2 : run.status === "failed" ? XCircle
    : run.status === "cancelled" || run.status === "skipped" ? CircleSlash : run.status === "queued" ? Clock3 : CircleDashed
  const color = run.status === "succeeded" ? "text-green-10" : run.status === "failed" ? "text-destructive" : "text-muted-foreground"
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs" title={`${runTitle(run)} · ${formatAutomationTime(run.startedAt ?? run.createdAt)}`}>
      <Icon className={`size-3.5 shrink-0 ${color}`} strokeWidth={1.75} aria-hidden="true" />
      <span className="truncate">{runTitle(run)}</span>
    </span>
  )
}

function NextRun({ item }: { item: AutomationDetail }) {
  const { automation, revision } = item
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs tabular-nums">
      {automation.state === "needs_attention" ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}
      {automation.state === "inactive" ? <CirclePause className="size-3.5" aria-hidden="true" /> : null}
      {automation.state === "archived" ? <Archive className="size-3.5" aria-hidden="true" /> : null}
      {nextRunLabel(automation, revision.schedule)}
    </span>
  )
}

type Props = {
  items: readonly AutomationDetail[]
  pending?: readonly { automationId: string }[]
  agentNames?: ReadonlyMap<string, string>
  onOpen: (id: string) => void
}

function AutomationRows({ items, pending, agentNames, onOpen }: Props) {
  return <div data-automation-list>
    <AutomationColumns />
    <ul className="divide-y divide-border">
      {items.map((item) => {
        const { automation: task, revision, latestRun } = item
        const agent = task.agentId && agentNames?.get(task.agentId)
        const blocked = task.state === "needs_attention"
        const approval = pending?.some(p => p.automationId === task.id)
        const reason = blocked ? task.needsAttentionReason?.message.trim() : undefined
        return <li key={task.id}>
          <PublicPart path="automations.list.item" value={{ state: task.state, pendingApproval: Boolean(approval), lastRun: latestRun?.status ?? null, compact: false }}>
            {({ compact }) => <button
              type="button" data-automation-id={task.id} data-automation-needs-attention={blocked || undefined}
              onClick={() => onOpen(task.id)}
              className={`${columns} group w-full rounded-lg px-2 ${compact ? "py-1.5" : "py-3"} text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring`}
            >
              <span className="flex min-w-0 items-center gap-3">
                <AutomationMark item={item} />
                <span className="grid min-w-0 gap-1">
                  <span className="truncate text-sm font-medium text-foreground" title={task.name}>{task.name}</span>
                  <span className="truncate text-xs text-muted-foreground" title={[formatAutomationSchedule(revision.schedule), reason].filter(Boolean).join(" · ")}>
                    {reason ? `${reason.split(/\.\s/)[0]} · ` : ""}{shortSchedule(revision.schedule)}{agent ? ` · ${agent}` : ""}
                  </span>
                </span>
              </span>
              <span className="min-w-0 text-right text-foreground @2xl:text-left">
                {approval ? <span data-run-needs-yes className="text-xs font-medium text-warning">Needs your yes</span> : <NextRun item={item} />}
              </span>
              <span className="hidden min-w-0 items-center text-muted-foreground @2xl:flex">
                {latestRun ? <RunOutcome run={latestRun} /> : <PublicPart path="automations.list.item.noRuns" value={{ label: "Not run yet" }}>
                  {({ label }) => <span className="text-xs">{label}</span>}
                </PublicPart>}
              </span>
              <ChevronRight className="size-4 text-muted-foreground/60 transition-[color,transform] duration-150 ease-out group-hover:text-foreground motion-safe:group-hover:translate-x-0.5 motion-reduce:transition-none" strokeWidth={1.5} aria-hidden="true" />
            </button>}
          </PublicPart>
        </li>
      })}
    </ul>
  </div>
}

export function AutomationListView({ items, grouped, expanded, onExpandedChange: setExpanded, ...props }: Props & {
  grouped: boolean
  expanded: boolean
  onExpandedChange: (open: boolean) => void
}) {
  const { main, desktop } = groupByComputer(items, grouped)
  const byNextRun = (a: AutomationDetail, b: AutomationDetail) => compareNextRun(a.automation, b.automation)
  main.sort(byNextRun)
  desktop.sort(byNextRun)
  const approval = desktop.some(item => props.pending?.some(p => p.automationId === item.automation.id))
  const attention = desktop.some(item => item.automation.state === "needs_attention")
  return <div className="@container space-y-4">
    {main.length ? <AutomationRows items={main} {...props} /> : null}
    {desktop.length ? <Collapsible data-desktop-automations open={expanded} onOpenChange={setExpanded} className="border-t border-border pt-2">
      <PublicPart path="automations.list.desktop" value={{ label: "Desktop automations", Icon: ChevronRight, expanded, count: desktop.length, pendingApproval: approval, attention }}>
        {({ label, Icon }) => <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm font-medium hover:bg-muted/60">
          <Icon className="size-4 text-muted-foreground transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
          {label} <span className="text-xs font-normal tabular-nums text-muted-foreground">{desktop.length}</span>
          {approval || attention ? <span className="ml-auto text-xs text-muted-foreground">{approval ? "Needs your yes" : "Needs attention"}</span> : null}
        </CollapsibleTrigger>}
      </PublicPart>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-150 ease-out data-starting-style:h-0 data-ending-style:h-0 data-ending-style:duration-120 motion-reduce:transition-none">
        <div className="pt-2"><AutomationRows items={desktop} {...props} /></div>
      </CollapsibleContent>
    </Collapsible> : null}
  </div>
}
