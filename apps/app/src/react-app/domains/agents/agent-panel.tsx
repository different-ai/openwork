import { hideRawIds } from "@openwork/types/automation-run-text";
import type { PersonalAgentDetail } from "@openwork/types/den/personal-agents";
import { BookOpen, ChevronRight, Clock, Copy, Play, SlidersHorizontal, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { AgentCanUse } from "./agent-can-use";
import { agentChatFor, agentChatKey, useAgentChatStore, type AgentPanelView, type AgentSettingsScope } from "./agent-chat-store";
import { AgentFace } from "./agent-face";
import { AGENT_PANEL_ID } from "./agent-header";
import { AgentMemoryView, useAgentMemory } from "./agent-memory";
import { AgentRunResult } from "./agent-run-result";
import { AgentSettings } from "./agent-settings";
import { AgentShare } from "./agent-share";
import { AgentActivityRow, AgentActivityView, AgentStatusLine, useAgentActivity, useAgentHistory } from "./agent-status";
import type { AgentActivity } from "./agent-activity";
import { firstName, scheduleInWords } from "./agent-words";
import { useAgentsRuntime, type AgentsRuntime } from "./agents-runtime";
import { agentRunQueueMessage, isActiveRun, useAgentActions, useAgentDetail } from "./use-agents";

const PANEL_CARD_CLASS = "rounded-[14px] border border-border bg-dls-surface shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150";

export function AgentPanel(props: { sessionId: string | null; compact?: boolean; framed?: boolean; titlebar?: boolean }) {
  const runtime = useAgentsRuntime();
  const chat = useAgentChatStore((state) => agentChatFor(state.chats, runtime, props.sessionId));
  const panelKey = chat ? agentChatKey(chat, chat.sessionId) : null;
  const view = useAgentChatStore((state) => panelKey !== null && state.panel?.chatKey === panelKey ? state.panel.view : null);
  const scope = useAgentChatStore((state) => panelKey !== null && state.panel?.chatKey === panelKey ? state.panel.scope : undefined);
  const agent = useAgentDetail(runtime, chat?.agentId);
  if (!runtime || !agent || !panelKey || !view) return null;

  const close = () => useAgentChatStore.getState().setPanel(null);
  const useTitlebar = Boolean(props.titlebar && props.framed && !props.compact);
  const content = (
    <AgentPanelBody
      key={panelKey}
      runtime={runtime}
      agent={agent}
      view={view}
      scope={scope}
      compact={props.compact}
      titlebar={useTitlebar}
      onClose={props.compact ? undefined : close}
      setView={(next, nextScope) => useAgentChatStore.getState().setPanel(panelKey, next, nextScope)}
    />
  );

  if (props.compact) {
    return (
      <Sheet open onOpenChange={(next) => { if (!next) close(); }}>
        <SheetContent id={AGENT_PANEL_ID} data-agent-panel={agent.agent.id} className="w-full gap-0 overflow-hidden bg-dls-surface p-0">
          <SheetTitle className="sr-only">{agent.agent.name}</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <aside
      id={AGENT_PANEL_ID}
      data-agent-panel={agent.agent.id}
      aria-label={agent.agent.name}
      className={cn(
        "flex h-full min-h-0 w-[336px] shrink-0 flex-col",
        useTitlebar
          ? "lg:pl-2"
          : props.framed
            ? cn("overflow-hidden lg:ml-2", PANEL_CARD_CLASS)
            : "overflow-hidden border-l border-border bg-dls-surface",
      )}
    >
      {content}
    </aside>
  );
}

function AgentPanelBody({ runtime, agent, view, scope, compact, titlebar, onClose, setView }: {
  runtime: AgentsRuntime;
  agent: PersonalAgentDetail;
  view: AgentPanelView;
  scope?: AgentSettingsScope;
  compact?: boolean;
  titlebar?: boolean;
  onClose?: () => void;
  setView: (view: AgentPanelView, scope?: AgentSettingsScope) => void;
}) {
  const actions = useAgentActions(runtime);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const { id: agentId, name, pausedAt } = agent.agent;
  const memoryQuery = useAgentMemory(runtime, agentId);
  const isOwner = agent.role === "owner";
  const states = new Map(isOwner ? memoryQuery.data?.routines.map((routine) => [routine.routineId, routine.state]) : []);
  const paused = pausedAt !== null;
  const canManage = agent.role !== "collaborator";
  const routines = agent.routines.filter((routine) => routine.state !== "archived");
  const on = routines.some((routine) => routine.state === "active");
  const firstRoutine = routines[0];
  const runQueueMessage = agentRunQueueMessage(actions.runNow.error);
  const activity = useAgentActivity(runtime, agent);
  const history = useAgentHistory(runtime, agent);

  const watch = (desktopView: "browser" | "computer") => {
    useAgentChatStore.getState().setSide(agentChatKey(runtime, agentId), { opened: { kind: "desktop", view: desktopView } });
  };

  if (view === "activity") {
    return <AgentActivityView name={name} activity={activity} history={history} onWatch={watch} titlebar={titlebar}
      cardClassName={titlebar ? PANEL_CARD_CLASS : undefined} onBack={() => setView("overview")} onClose={onClose} />;
  }
  if (view === "settings") {
    return <AgentSettings key={scope ?? "all"} runtime={runtime} agent={agent} scope={scope} titlebar={titlebar} onBack={() => setView("overview")} onClose={onClose} />;
  }
  if (view === "memory") {
    return <AgentMemoryView runtime={runtime} agentId={agentId} isOwner={isOwner} query={memoryQuery} titlebar={titlebar} onBack={() => setView("overview")} onClose={onClose} />;
  }

  const overviewHeader = (
    <header
      data-panel-titlebar={titlebar ? "" : undefined}
      className={cn(
        "flex shrink-0 items-center justify-end gap-1.5",
        titlebar
          ? "window-titlebar px-1 electron:titlebar-drag"
          : compact
            ? "h-10 px-2.5"
            : "h-10 px-2.5",
      )}
    >
      {onClose && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("agents.panel_close")}
          className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      )}
    </header>
  );

  const identity = (
    <AgentIdentity
      face={<AgentFace name={name} size="lg" />}
      name={name}
      caption={agent.role !== "owner" ? t("agents.panel_shared_role", {
        name: firstName(agent.owner?.name) || t("agents.panel_agent_owner"),
        role: agent.role === "manager" ? t("agents.share_manager") : t("agents.share_collaborator"),
      }) : null}
      activity={activity}
      className={titlebar ? "pt-5" : "pt-1.5"}
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7.5 px-2.5 text-xs"
          data-agent-run-now
          disabled={paused || !firstRoutine || actions.runNow.isPending}
          onClick={() => actions.runNow.mutate(
            { agentId, routineId: firstRoutine?.id },
            { onSuccess: () => toast.success(t("agents.panel_run_started")) },
          )}
        >
          <Play aria-hidden="true" className="size-3.5" />{t("agents.panel_run_now")}
        </Button>
        {canManage && agent.canShare !== false && <AgentShare runtime={runtime} agent={agent} triggerClassName="h-7.5 px-2.5 text-xs" />}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7.5 px-2.5 text-xs"
          data-agent-duplicate
          disabled={actions.duplicate.isPending}
          onClick={() => actions.duplicate.mutate(agentId)}
        >
          <Copy aria-hidden="true" className="size-3.5" />{t("agents.panel_duplicate")}
        </Button>
      </div>
      {runQueueMessage && <p role="status" data-agent-run-queue className="text-xs text-muted-foreground">{runQueueMessage}</p>}
      {agent.role === "owner" && agent.canShare === false && (
        <p className="text-xs text-muted-foreground">{t("agents.share_admin_only")}</p>
      )}
    </AgentIdentity>
  );

  const routinesSection = (
    <section className="flex flex-col">
      <div className="flex min-h-8 items-center justify-between gap-3 px-1.5 pb-1">
        <h2 className="text-xs font-medium text-muted-foreground">{t("agents.panel_routines")}</h2>
        {!paused && routines.length > 0 && (
          <Switch
            aria-label={t("agents.panel_schedule_switch")}
            title={!canManage ? t("agents.panel_schedule_readonly") : undefined}
            size="sm"
            checked={on}
            disabled={!canManage || actions.setActive.isPending}
            onCheckedChange={(active) => actions.setActive.mutate(
              { agentId, owner: agent.owner, routineIds: routines.map((routine) => routine.id), active },
              { onError: () => toast.error(t("agents.panel_schedule_failed")) },
            )}
          />
        )}
      </div>
      {routines.length === 0 ? <p className="px-1.5 py-1 text-xs text-muted-foreground">{t("agents.panel_no_routines")}</p> : null}
      {routines.map((routine) => {
        const state = states.get(routine.id);
        return (
          <div key={routine.id} data-agent-routine={routine.id} className="border-b border-border/50 px-1.5 last:border-b-0">
            <div className="flex min-h-11 items-center gap-2.5 py-2">
              <Clock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-foreground">{routine.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{scheduleInWords(routine.schedule)}</span>
                {state && <span className="block truncate text-xs text-muted-foreground" data-agent-routine-state={routine.name}>{t("agents.memory_last_time", { state: Array.from(hideRawIds(state)).slice(0, 140).join("") })}</span>}
              </span>
            </div>
            {isOwner && routine.latestRun && (
              <details className="group pb-2" onToggle={(event) => {
                if (event.currentTarget.open) setOpenRun(routine.id);
                else setOpenRun((current) => current === routine.id ? null : current);
              }} open={openRun === routine.id}>
                <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                  <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150 group-open:rotate-90" />{t("agents.panel_latest_run")}
                </summary>
                {openRun === routine.id && <AgentRunResult runtime={runtime} agentId={agentId} runId={routine.latestRun.id}
                  active={isActiveRun(routine.latestRun)} routineName={routine.name} />}
              </details>
            )}
          </div>
        );
      })}
    </section>
  );

  const panelNav = (
    <nav aria-label={name} className="flex flex-col gap-0.5">
      <Button type="button" variant="ghost" className="h-9 w-full justify-between rounded-lg px-2 text-[13px] font-medium text-foreground" data-agent-memory-open onClick={() => setView("memory")}>
        <span className="flex items-center gap-2">
          <BookOpen aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />
          {t("agents.memory_title")}
        </span>
        <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </Button>
      <Button type="button" variant="ghost" className="h-9 w-full justify-between rounded-lg px-2 text-[13px] font-medium text-foreground" data-agent-settings-open onClick={() => setView("settings")}>
        <span className="flex items-center gap-2">
          <SlidersHorizontal aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />
          {t("agents.panel_settings_button")}
        </span>
        <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </Button>
    </nav>
  );

  const canUse = <AgentCanUse runtime={runtime} agentId={agentId} onOpen={(section) => setView("settings", section)} />;

  const overviewBody = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 pb-4 [scrollbar-width:thin]">
      {identity}
      <AgentActivityRow name={name} activity={activity} history={history} onOpen={() => setView("activity")} className="border-t border-border/60 pt-3" />
      <div className="flex flex-col gap-4 border-t border-border/60 pt-3">{canUse}</div>
      <div className="border-t border-border/60 pt-3">{routinesSection}</div>
      <div className="border-t border-border/60 pt-2">{panelNav}</div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col text-foreground">
      {overviewHeader}
      {titlebar ? (
        <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", PANEL_CARD_CLASS)}>
          {overviewBody}
        </div>
      ) : overviewBody}
    </div>
  );
}

export function AgentIdentity({ face, name, caption, activity, className, children }: {
  face: ReactNode;
  name: string;
  caption?: string | null;
  activity: AgentActivity;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div data-agent-identity className={cn("flex flex-col items-center text-center", className)}>
      {face}
      <p className="max-w-full truncate pt-2.5 text-[15px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{name}</p>
      {caption && <p className="pt-0.5 text-xs text-muted-foreground">{caption}</p>}
      <AgentStatusLine activity={activity} className="min-h-5 justify-center pt-1" />
      {children && <div className="flex flex-col items-center gap-2 pt-3">{children}</div>}
    </div>
  );
}
