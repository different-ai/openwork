import { hideRawIds } from "@openwork/types/automation-run-text";
import type { PersonalAgentDetail } from "@openwork/types/den/personal-agents";
import { BookOpen, ChevronRight, Clock, Copy, Play, SlidersHorizontal, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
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
        <PublicPart path="agents.panel.close" value={{ label: t("agents.panel_close"), Icon: X, invoke: onClose }}>
          {({ label, Icon, invoke }) => (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag"
              onClick={invoke}
            >
              <Icon aria-hidden="true" className="size-4" />
            </Button>
          )}
        </PublicPart>
      )}
    </header>
  );

  const identity = (
    <AgentIdentity
      face={<PublicPart path="agents.panel.identity.avatar" value={{ compact: false }}>
        {({ compact: small }) => <AgentFace name={name} size={small ? "md" : "lg"} />}
      </PublicPart>}
      name={name}
      caption={agent.role !== "owner" ? t("agents.panel_shared_role", {
        name: firstName(agent.owner?.name) || t("agents.panel_agent_owner"),
        role: agent.role === "manager" ? t("agents.share_manager") : t("agents.share_collaborator"),
      }) : null}
      activity={activity}
      className={titlebar ? "pt-5" : "pt-1.5"}
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <PublicPart path="agents.panel.run" value={{ Icon: Play, paused, disabled: paused || !firstRoutine || actions.runNow.isPending }}>
          {({ Icon, disabled }) => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7.5 px-2.5 text-xs"
              data-agent-run-now
              disabled={disabled}
              onClick={() => actions.runNow.mutate(
                { agentId, routineId: firstRoutine?.id },
                { onSuccess: () => toast.success(t("agents.panel_run_started")) },
              )}
            >
              <Icon aria-hidden="true" className="size-3.5" />{t("agents.panel_run_now")}
            </Button>
          )}
        </PublicPart>
        {canManage && agent.canShare !== false && <AgentShare runtime={runtime} agent={agent} triggerClassName="h-7.5 px-2.5 text-xs" />}
        <PublicPart path="agents.panel.duplicate" value={{ Icon: Copy, disabled: actions.duplicate.isPending }}>
          {({ Icon, disabled }) => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7.5 px-2.5 text-xs"
              data-agent-duplicate
              disabled={disabled}
              onClick={() => actions.duplicate.mutate(agentId)}
            >
              <Icon aria-hidden="true" className="size-3.5" />{t("agents.panel_duplicate")}
            </Button>
          )}
        </PublicPart>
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
        <PublicPart path="agents.panel.routines.heading" value={{ label: t("agents.panel_routines") }}>
          {({ label }) => (
            <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
          )}
        </PublicPart>
        {!paused && routines.length > 0 && (
          <PublicPart path="agents.panel.routines.schedule" value={{ enabled: on, disabled: !canManage || actions.setActive.isPending }}>
            {({ enabled, disabled }) => (
              <Switch
                aria-label={t("agents.panel_schedule_switch")}
                title={!canManage ? t("agents.panel_schedule_readonly") : undefined}
                size="sm"
                checked={enabled}
                disabled={disabled}
                onCheckedChange={(active) => actions.setActive.mutate(
                  { agentId, owner: agent.owner, routineIds: routines.map((routine) => routine.id), active },
                  { onError: () => toast.error(t("agents.panel_schedule_failed")) },
                )}
              />
            )}
          </PublicPart>
        )}
      </div>
      {routines.length === 0 && <PublicPart path="agents.panel.routines.empty" value={{ label: t("agents.panel_no_routines") }}>
        {({ label }) => <p className="px-1.5 py-1 text-xs text-muted-foreground">{label}</p>}
      </PublicPart>}
      {routines.map((routine) => {
        const state = states.get(routine.id);
        return (
          <div key={routine.id} data-agent-routine={routine.id} className="border-b border-border/50 px-1.5 last:border-b-0">
            <div className="flex min-h-11 items-center gap-2.5 py-2">
              <PublicPart path="agents.panel.routines.mark" value={{ Icon: Clock, active: routine.state === "active" }}>
                {({ Icon }) => (
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                )}
              </PublicPart>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-foreground">{routine.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{scheduleInWords(routine.schedule)}</span>
                {state && <span className="block truncate text-xs text-muted-foreground" data-agent-routine-state={routine.name}>{t("agents.memory_last_time", { state: Array.from(hideRawIds(state)).slice(0, 140).join("") })}</span>}
              </span>
            </div>
            {isOwner && routine.latestRun && (
              <PublicPart path="agents.panel.routines.latest" value={{ label: t("agents.panel_latest_run"), Icon: ChevronRight, expanded: openRun === routine.id }}>
                {({ label, Icon, expanded }) => (
                  <details className="group pb-2" onToggle={(event) => {
                    if (event.currentTarget.open) setOpenRun(routine.id);
                    else setOpenRun((current) => current === routine.id ? null : current);
                  }} open={expanded}>
                    <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                      <Icon aria-hidden="true" className="size-3.5 transition-transform duration-150 group-open:rotate-90" />{label}
                    </summary>
                    {expanded && routine.latestRun && <AgentRunResult runtime={runtime} agentId={agentId} runId={routine.latestRun.id}
                      active={isActiveRun(routine.latestRun)} routineName={routine.name} />}
                  </details>
                )}
              </PublicPart>
            )}
          </div>
        );
      })}
    </section>
  );

  const navigation = {
    memory: (
      <PublicPart path="agents.panel.navigation.memory" value={{ label: t("agents.memory_title"), Icon: BookOpen, invoke: () => setView("memory") }}>
        {({ label, Icon, invoke }) => (
          <Button type="button" variant="ghost" className="h-9 w-full justify-between rounded-lg px-2 text-[13px] font-medium text-foreground" data-agent-memory-open onClick={invoke}>
            <span className="flex items-center gap-2">
              <Icon aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />
              {label}
            </span>
            <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
          </Button>
        )}
      </PublicPart>
    ),
    settings: (
      <PublicPart path="agents.panel.navigation.settings" value={{ label: t("agents.panel_settings_button"), Icon: SlidersHorizontal, invoke: () => setView("settings") }}>
        {({ label, Icon, invoke }) => (
          <Button type="button" variant="ghost" className="h-9 w-full justify-between rounded-lg px-2 text-[13px] font-medium text-foreground" data-agent-settings-open onClick={invoke}>
            <span className="flex items-center gap-2">
              <Icon aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />
              {label}
            </span>
            <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
          </Button>
        )}
      </PublicPart>
    ),
  };
  const panelNav = (
    <nav aria-label={name} className="flex flex-col gap-0.5">
      <PublicPart path="agents.panel.navigation" value={{ slots: navigation }} required={["memory", "settings"]}>
        {({ slots }) => <>{slots.memory}{slots.settings}</>}
      </PublicPart>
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
      <PublicPart path="agents.panel.identity" value={{ state: activity.state, shared: Boolean(caption) }}>
        {face}
        <p className="max-w-full truncate pt-2.5 text-[15px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{name}</p>
        {caption && <p className="pt-0.5 text-xs text-muted-foreground">{caption}</p>}
        <AgentStatusLine activity={activity} className="min-h-5 justify-center pt-1" />
      </PublicPart>
      {children && <div className="flex flex-col items-center gap-2 pt-3">{children}</div>}
    </div>
  );
}
