import type { PersonalAgentChatTurn, PersonalAgentDetail, PersonalAgentStandingChat } from "@openwork/types/den/personal-agents";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, CircleSlash, CircleX, Clock, Globe, ListChecks, Monitor, X } from "lucide-react";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useElapsedSeconds } from "@/components/chat/subagent-run-line";
import { Button } from "@/components/ui/button";
import { DotMatrixLoader } from "@/components/ui/dot-matrix-loader";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { agentActivity, agentHistory, elapsedInWords, hasWorkDetail, type AgentActivity, type AgentActivityStep, type AgentHistoryEntry } from "./agent-activity";
import { AgentConnectionLogo, agentConnectorIdentities } from "./agent-connection-logo";
import { whenInWords } from "./agent-words";
import type { AgentsRuntime } from "./agents-runtime";
import { useAgentToolsQuery } from "./use-agent-permissions";
import { standingThreadKey } from "./use-agents";

const ELAPSED_AFTER_MS = 5_000;
const NO_TURNS: readonly PersonalAgentChatTurn[] = [];

function useElapsed(activity: AgentActivity, timed = true): string | null {
  const ticking = timed && activity.state === "working" && activity.since !== null;
  const seconds = useElapsedSeconds(ticking, activity.since, false);
  return ticking && seconds * 1_000 >= ELAPSED_AFTER_MS ? elapsedInWords(seconds * 1_000) : null;
}

function useAgentTurns(runtime: AgentsRuntime, agentId: string): readonly PersonalAgentChatTurn[] {
  const queryClient = useQueryClient();
  const key = standingThreadKey(runtime, agentId);
  const hash = hashKey(key);
  const subscribe = useCallback(
    (notify: () => void) => queryClient.getQueryCache().subscribe((event) => { if (event.query.queryHash === hash) notify(); }),
    [queryClient, hash],
  );
  const read = () => queryClient.getQueryData<PersonalAgentStandingChat>(key)?.turns ?? NO_TURNS;
  return useSyncExternalStore(subscribe, read, read);
}

function useAgentIdentities(runtime: AgentsRuntime, agentId: string) {
  const catalog = useAgentToolsQuery(runtime, agentId).data;
  return useMemo(() => agentConnectorIdentities(catalog, runtime.connectorIdentities), [catalog, runtime.connectorIdentities]);
}

export function useAgentHistory(runtime: AgentsRuntime, agent: PersonalAgentDetail): AgentHistoryEntry[] {
  const turns = useAgentTurns(runtime, agent.agent.id);
  const identities = useAgentIdentities(runtime, agent.agent.id);
  return useMemo(() => agentHistory({ agent, turns, identities }), [agent, turns, identities]);
}

export function useAgentActivity(runtime: AgentsRuntime, agent: PersonalAgentDetail): AgentActivity {
  const turns = useAgentTurns(runtime, agent.agent.id);
  const identities = useAgentIdentities(runtime, agent.agent.id);
  return useMemo(() => agentActivity({ agent, turns, identities, now: Date.now() }), [agent, turns, identities]);
}

function StatusMark({ activity }: { activity: AgentActivity }) {
  if (activity.state === "working") {
    if (activity.icon === "app") return <AgentConnectionLogo connectionId={activity.connectionId} name={activity.connectionName ?? ""} size="xs" />;
    if (activity.icon === "browser" || activity.icon === "computer" || activity.icon === "routine") {
      const Icon = activity.icon === "browser" ? Globe : activity.icon === "computer" ? Monitor : Clock;
      return (
        <PublicPart path="agents.status.symbol" value={{ state: "working", kind: activity.icon, Icon }}>
          {({ Icon: Symbol }) => <Symbol aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.6} />}
        </PublicPart>
      );
    }
    return <DotMatrixLoader label={activity.label} className="size-3 text-muted-foreground" />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        activity.state === "on" || activity.state === "ready" ? "bg-green-9"
          : activity.state === "waiting" ? "bg-amber-9"
            : "bg-gray-8",
      )}
    />
  );
}

export function AgentStatusLine({ activity, announce = true, className }: { activity: AgentActivity; announce?: boolean; className?: string }) {
  const working = activity.state === "working";
  const elapsed = useElapsed(activity);
  return (
    <span
      role={announce ? "status" : undefined}
      data-agent-status={activity.state}
      className={cn("flex min-w-0 max-w-full items-center gap-1.5 text-xs leading-4 text-muted-foreground", className)}
    >
      <PublicPart path="agents.status" value={{ state: activity.state, announce }}>
        <StatusMark activity={activity} />
        <span key={activity.label} className={cn("min-w-0 truncate", working && "ow-text-shimmer")}>{activity.label}</span>
        {elapsed && <PublicPart path="agents.status.elapsed" value={{ state: activity.state }}>
          <span aria-hidden="true" className="shrink-0 tabular-nums">· {elapsed}</span>
        </PublicPart>}
      </PublicPart>
    </span>
  );
}

function Step({ step, last }: { step: AgentActivityStep; last: boolean }) {
  return (
    <li className="relative flex gap-2.5 pb-2.5 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute left-[8px] top-[19px] h-[calc(100%-18px)] border-l border-dashed border-border" />}
      <PublicPart path="agents.activity.step.mark" value={{ done: step.done }}>
        <span
          aria-hidden="true"
          className={cn(
            "relative mt-px grid size-[17px] shrink-0 place-items-center rounded-full border",
            step.done ? "border-foreground/70 text-foreground" : "border-border",
          )}
        >
          {step.done ? <Check className="size-2.5" strokeWidth={2.5} /> : <span className="ow-dot-ticker size-1.5 rounded-full bg-muted-foreground" />}
        </span>
      </PublicPart>
      <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-[19px]">
        {step.connectionId && <AgentConnectionLogo connectionId={step.connectionId} name={step.connectionName ?? ""} size="xs" />}
        <span className={cn("min-w-0 truncate", step.done ? "text-foreground" : "ow-text-shimmer")}>{step.label}</span>
      </span>
    </li>
  );
}

function entryLine(entry: AgentHistoryEntry, now: number): string {
  const when = whenInWords(entry.at, now);
  if (entry.status === "working") return t("agents.status_run_active", { when });
  return t(entry.status === "done" ? "agents.status_run_done" : entry.status === "failed" ? "agents.status_run_failed" : "agents.status_run_stopped", { when });
}

function EntryIcon({ entry }: { entry: AgentHistoryEntry }) {
  const Icon = entry.status === "failed" ? CircleX : entry.status === "stopped" ? CircleSlash : entry.kind === "routine" ? Clock : entry.status === "done" ? Check : null;
  return (
    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg border border-border/70 bg-background text-muted-foreground">
      {Icon ? <Icon className="size-4" strokeWidth={1.6} /> : <span className="ow-dot-ticker size-1.5 rounded-full bg-muted-foreground" />}
    </span>
  );
}

export function AgentActivityRow({ name, activity, history, onOpen, className }: {
  name: string;
  activity: AgentActivity;
  history: readonly AgentHistoryEntry[];
  onOpen: () => void;
  className?: string;
}) {
  const working = activity.state === "working";
  const now = Date.now();
  const last = history.find((entry) => entry.status !== "working");
  const current = history.find((entry) => entry.status === "working");
  const title = working ? activity.request ?? current?.title ?? activity.label : last?.title ?? t("agents.activity_empty");
  const stepNumber = activity.steps.length;
  const line = working
    ? stepNumber > 0 ? t("agents.activity_step", { count: stepNumber, label: activity.label })
      : activity.request === null && current ? entryLine(current, now) : activity.label
    : last ? entryLine(last, now) : t("agents.activity_empty_hint", { name });
  const elapsed = useElapsed(activity, stepNumber > 0 || activity.request !== null || !current);
  return (
    <section data-agent-activity-section className={cn("flex flex-col", className)}>
      <PublicPart path="agents.activity.history" value={{ label: t("agents.activity_history"), title: t(working ? "agents.status_working_on" : "agents.activity_title"), Icon: ChevronRight, working, invoke: onOpen }}>
        {({ label, title: heading, Icon, invoke }) => (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t("agents.activity_open", { name })}
            className="h-8 w-full min-w-0 justify-between gap-1 rounded-lg px-1.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            onClick={invoke}
          >
            <span className="text-xs font-medium">{heading}</span>
            <span className="flex items-center gap-0.5 text-xs font-normal">{label}<Icon aria-hidden="true" className="size-3.5" /></span>
          </Button>
        )}
      </PublicPart>
      <PublicPart path="agents.activity.summary" value={{ working, empty: !working && !last, invoke: onOpen }}>
        {({ invoke }) => (
          <Button
            type="button"
            variant="ghost"
            data-agent-activity-open
            data-agent-activity-state={working ? "working" : last ? "recent" : "empty"}
            className="h-auto min-h-12 w-full justify-start gap-2.5 rounded-lg px-1.5 py-1.5 text-start hover:bg-muted/50"
            onClick={invoke}
          >
            {working
              ? <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg border border-border/70 bg-background"><DotMatrixLoader label={activity.label} className="size-3.5 text-foreground" /></span>
              : last ? <EntryIcon entry={last} /> : <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg border border-border/70 bg-background text-muted-foreground"><ListChecks className="size-4" strokeWidth={1.6} /></span>}
            <span className="min-w-0 flex-1">
              <span data-agent-activity-line className="block truncate text-[13px] font-medium text-foreground">{title}</span>
              <span data-agent-activity-line className="flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                <span key={line} className={cn("min-w-0 truncate", working && "ow-text-shimmer")}>{line}</span>
                {elapsed && <span className="shrink-0 tabular-nums">· {elapsed}</span>}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        )}
      </PublicPart>
    </section>
  );
}

function HistoryEntry({ entry, now }: { entry: AgentHistoryEntry; now: number }) {
  const [open, setOpen] = useState(false);
  const steps = entry.steps.length;
  return (
    <li data-agent-history-entry={entry.key} className="border-b border-border/40 last:border-b-0">
      <PublicPart path="agents.activity.entry" value={{ expanded: open, disabled: steps === 0, status: entry.status, invoke: () => setOpen((value) => !value) }}>
        {({ invoke }) => (
          <Button
            type="button"
            variant="ghost"
            disabled={steps === 0}
            aria-expanded={steps > 0 ? open : undefined}
            className="h-auto min-h-12 w-full justify-start gap-2.5 rounded-lg px-1.5 py-1.5 text-start hover:bg-muted/50 disabled:opacity-100"
            onClick={invoke}
          >
            <EntryIcon entry={entry} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-foreground">{entry.title}</span>
              <span className="block truncate text-xs font-normal text-muted-foreground">
                {entryLine(entry, now)}{steps > 0 ? ` · ${t(steps === 1 ? "agents.run_steps_one" : "agents.run_steps_other", { count: steps })}` : ""}
              </span>
            </span>
            {steps > 0 && <ChevronRight aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90")} />}
          </Button>
        )}
      </PublicPart>
      {open && steps > 0 && (
        <ol className="flex flex-col pb-2.5 pl-[46px] pr-1.5 pt-1">
          {entry.steps.map((step, index) => <Step key={step.key} step={step} last={index === steps - 1} />)}
        </ol>
      )}
    </li>
  );
}

export function AgentActivityView({ name, activity, history, onWatch, onBack, onClose, titlebar, cardClassName }: {
  name: string;
  activity: AgentActivity;
  history: readonly AgentHistoryEntry[];
  onWatch?: (view: "browser" | "computer") => void;
  onBack: () => void;
  onClose?: () => void;
  titlebar?: boolean;
  cardClassName?: string;
}) {
  const now = Date.now();
  const earlier = history.filter((entry) => entry.status !== "working" || !hasWorkDetail(activity) || entry.kind === "routine");
  const header = (
    <header
      data-panel-titlebar={titlebar ? "" : undefined}
      className={cn("flex shrink-0 items-center gap-1.5", titlebar ? "window-titlebar px-1 electron:titlebar-drag" : "h-11 border-b border-border/60 px-2.5")}
    >
      <PublicPart path="agents.activity.back" value={{ label: t("agents.memory_back"), Icon: ArrowLeft, invoke: onBack }}>
        {({ label, Icon, invoke }) => (
          <Button type="button" variant="ghost" size="icon-sm" data-agent-activity-back aria-label={label}
            className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag" onClick={invoke}>
            <Icon aria-hidden="true" className="size-4" />
          </Button>
        )}
      </PublicPart>
      <PublicPart path="agents.activity.heading" value={{ label: t("agents.activity_title") }}>
        {({ label }) => (
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{label}</h2>
        )}
      </PublicPart>
      {onClose && (
        <PublicPart path="agents.panel.close" value={{ label: t("agents.panel_close"), Icon: X, invoke: onClose }}>
          {({ label, Icon, invoke }) => (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={label}
              className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag" onClick={invoke}>
              <Icon aria-hidden="true" className="size-4" />
            </Button>
          )}
        </PublicPart>
      )}
    </header>
  );
  const body = (
    <div data-agent-activity-view className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 pb-4 pt-3 [scrollbar-width:thin]">
      <div className="flex items-center gap-2.5 px-1.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-foreground">{name}</span>
          <AgentStatusLine activity={activity} />
        </span>
      </div>
      {hasWorkDetail(activity) && <AgentWorkingOn activity={activity} onWatch={onWatch} className="border-t border-border/60 pt-3" />}
      <section className="flex flex-col border-t border-border/60 pt-3">
        <PublicPart path="agents.activity.recent" value={{ label: t(hasWorkDetail(activity) ? "agents.activity_earlier" : "agents.status_recent") }}>
          {({ label }) => (
            <h3 className="flex min-h-7 items-center px-1.5 text-xs font-medium text-muted-foreground">{label}</h3>
          )}
        </PublicPart>
        {earlier.length === 0
          ? <p className="px-1.5 py-1 text-xs leading-5 text-muted-foreground">{t("agents.activity_empty_hint", { name })}</p>
          : <ul>{earlier.map((entry) => <HistoryEntry key={entry.key} entry={entry} now={now} />)}</ul>}
      </section>
    </div>
  );
  return (
    <div className="flex h-full min-h-0 flex-col text-foreground">
      {header}
      {cardClassName ? <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", cardClassName)}>{body}</div> : body}
    </div>
  );
}

export function AgentWorkingOn({ activity, onWatch, className }: {
  activity: AgentActivity;
  onWatch?: (view: "browser" | "computer") => void;
  className?: string;
}) {
  if (!hasWorkDetail(activity)) return null;
  const watch = activity.watch;
  return (
    <section data-agent-working-on className={cn("flex flex-col gap-2 px-1.5", className)}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <PublicPart path="agents.activity.current" value={{ label: t("agents.status_working_on") }}>
          {({ label }) => (
            <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
          )}
        </PublicPart>
        {watch && onWatch && (
          <PublicPart path="agents.activity.watch" value={{ label: t("agents.status_watch"), view: watch, Icon: watch === "browser" ? Globe : Monitor, invoke: () => onWatch(watch) }}>
            {({ label, Icon, invoke }) => (
              <Button type="button" variant="outline" size="xs" data-agent-watch={watch} className="h-6.5 gap-1.5 rounded-full px-2.5 text-xs" onClick={invoke}>
                <Icon aria-hidden="true" className="size-3" />
                {label}
              </Button>
            )}
          </PublicPart>
        )}
      </div>
      {activity.request && <p className="line-clamp-2 text-[13px] leading-[19px] text-foreground">{activity.request}</p>}
      {activity.steps.length > 0 && (
        <ol className="flex flex-col pt-0.5">
          {activity.steps.map((step, index) => <Step key={step.key} step={step} last={index === activity.steps.length - 1} />)}
        </ol>
      )}
    </section>
  );
}
