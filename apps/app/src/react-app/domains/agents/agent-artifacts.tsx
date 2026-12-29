import {
  ArtifactHostProvider,
  ArtifactView,
  artifactTitle,
  type ArtifactHostAdapter,
  type ArtifactItem,
} from "@openwork/artifacts";
import {
  RemoteBrowserCard,
  RemoteDesktopHostProvider,
  RemoteDesktopScreen,
  type RemoteDesktopHostAdapter,
  type RemoteDesktopTask,
  type RemoteDesktopView,
} from "@openwork/remote-desktop";
import type { PersonalAgentChatTurn, PersonalAgentDesktopActivity } from "@openwork/types/den/personal-agents";
import { FileText, Globe, Monitor } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { markFeatureUsed } from "@/app/lib/den";
import { useOfficeVisualReview } from "@/lib/target-provider";
import { PanelTab, PanelTabClose, PanelTabItem, PanelTabList } from "@/components/panel-tabs";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { t } from "@/i18n";
import { SidePaneTabs } from "@/react-app/design-system/side-pane-frame";

import { agentChatKey, EMPTY_AGENT_SIDE, useAgentChatStore, type AgentSideView } from "./agent-chat-store";
import { AgentArtifactChrome } from "./agent-artifact-chrome";
import { AgentDesktopChrome } from "./agent-desktop-chrome";
import { useAgentSidePaneHost } from "./agent-side-pane";
import type { AgentsRuntime } from "./agents-runtime";
import { standingThreadKey } from "./use-agents";

const OpenAgentDesktopContext = createContext<(view: RemoteDesktopView, task?: RemoteDesktopTask) => void>(() => {});

export function useOpenAgentDesktop() {
  return useContext(OpenAgentDesktopContext);
}

function currentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark")
    || document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

function latestArtifactFor(turns: readonly PersonalAgentChatTurn[], selected: ArtifactItem): ArtifactItem {
  let newest = selected;
  for (const turn of turns) {
    for (const output of turn.outputs ?? []) {
      if (output.id === selected.id && (output.updatedAt ?? 0) >= (newest.updatedAt ?? 0)) {
        newest = output;
      }
    }
  }
  return newest;
}

function runningTask(task: RemoteDesktopTask | undefined): RemoteDesktopTask | undefined {
  return task?.status === "working" ? task : undefined;
}

function latestTaskFor(turns: readonly PersonalAgentChatTurn[], selected?: RemoteDesktopTask): RemoteDesktopTask | undefined {
  if (!selected) return undefined;
  const turn = turns.find((entry) => entry.id === selected.id);
  if (!turn?.desktop) return selected;
  return {
    id: turn.id,
    title: turn.message.trim() || selected.title,
    status: turn.desktop.status,
    ...(turn.desktop.reason ? { reason: turn.desktop.reason } : {}),
  };
}

export function AgentDesktopCards({
  turnId,
  title,
  activity,
  watchable,
}: {
  turnId: string;
  title: string;
  activity: PersonalAgentDesktopActivity;
  watchable: boolean;
}) {
  const openDesktop = useOpenAgentDesktop();
  const task: RemoteDesktopTask = {
    id: turnId,
    title: title.trim() || (activity.views[0] === "browser" ? "Browser task" : "Computer task"),
    status: activity.status,
    ...(activity.reason ? { reason: activity.reason } : {}),
  };
  return (
    <div className="flex flex-col gap-2.5 pt-2" data-agent-desktop-cards={turnId}>
      {activity.views.map((view) => (
        <PublicPart key={view} path="agents.desktop.card" value={{ view, watchable }}>
          <RemoteBrowserCard
            view={view}
            task={task}
            summary={activity.summary}
            pages={view === "browser" ? activity.pages : undefined}
            watchable={watchable}
            onOpen={() => openDesktop(view, task)}
          />
        </PublicPart>
      ))}
    </div>
  );
}

export function AgentDesktopBar({ agentName }: { agentName: string }) {
  const openDesktop = useOpenAgentDesktop();
  const slots = {
    browser: (
      <PublicPart path="agents.desktop.launcher.browser" value={{ label: "Browser", Icon: Globe }}>
        {({ label, Icon }) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
            data-agent-open-browser=""
            aria-label={label === "Browser" ? `Open ${agentName}'s browser` : label}
            onClick={() => openDesktop("browser")}
          >
            <Icon aria-hidden="true" className="size-3.5" />
            {label}
          </Button>
        )}
      </PublicPart>
    ),
    computer: (
      <PublicPart path="agents.desktop.launcher.computer" value={{ label: "Computer", Icon: Monitor }}>
        {({ label, Icon }) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
            data-agent-open-computer=""
            aria-label={label === "Computer" ? `Open ${agentName}'s computer` : label}
            onClick={() => openDesktop("computer")}
          >
            <Icon aria-hidden="true" className="size-3.5" />
            {label}
          </Button>
        )}
      </PublicPart>
    ),
  };
  return (
    <div className="flex shrink-0 items-center justify-end gap-1.5 border-b border-border/60 px-3 py-1.5 sm:px-5" data-agent-desktop-bar="">
      <PublicPart path="agents.desktop.launcher" value={{ slots }} required={["browser", "computer"]}>
        {({ slots }) => <>{slots.browser}{slots.computer}</>}
      </PublicPart>
    </div>
  );
}

const SIDE_PANE_PAGE = { "data-browser-page": "" } as const;

function ArtifactPaneTab({ file, titlebar, onClose }: { file: ArtifactItem; titlebar: boolean; onClose: () => void }) {
  const title = artifactTitle(file);
  return (
    <SidePaneTabs titlebar={titlebar}>
      <PanelTabList values={[file.id]} onReorder={() => {}}>
        <PanelTabItem value={file.id}>
          <div className="relative">
            <PanelTab active title={file.name} aria-current="page">
              <FileText />
              <span className="min-w-0 flex-1 truncate text-left">{title}</span>
            </PanelTab>
            <PanelTabClose active label={title} onClose={onClose} />
          </div>
        </PanelTabItem>
      </PanelTabList>
    </SidePaneTabs>
  );
}

export function AgentArtifactSurface({
  runtime,
  agentId,
  sessionId,
  agentName = "Agent",
  turns,
  enabled,
  desktopEnabled = false,
  children,
}: {
  runtime: AgentsRuntime;
  agentId: string;
  sessionId: string;
  agentName?: string;
  turns: readonly PersonalAgentChatTurn[];
  enabled: boolean;
  desktopEnabled?: boolean;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const chatKey = agentChatKey(runtime, agentId);
  const side = useAgentChatStore((state) => state.sides[chatKey] ?? EMPTY_AGENT_SIDE);
  const setSide = useAgentChatStore((state) => state.setSide);
  const { opened } = side;
  const paneHost = useAgentSidePaneHost(isMobile ? null : sessionId);
  const setOpened = useCallback((change: AgentSideView | null | ((current: AgentSideView | null) => AgentSideView | null)) => {
    setSide(chatKey, (current) => ({ opened: typeof change === "function" ? change(current.opened) : change }));
  }, [chatKey, setSide]);
  const setControl = useCallback((control: boolean) => setSide(chatKey, { control }), [chatKey, setSide]);
  const setHeld = useCallback((held: boolean) => setSide(chatKey, { held }), [chatKey, setSide]);
  const opener = useRef<HTMLElement | null>(null);

  const rememberOpener = () => {
    if (document.activeElement instanceof HTMLElement && !opener.current) {
      opener.current = document.activeElement;
    }
  };

  const openFile = useCallback((file: ArtifactItem) => {
    if (!enabled) return;
    rememberOpener();
    setOpened((current) => (current?.kind === "artifact" && current.file.id === file.id ? current : { kind: "artifact", file }));
  }, [enabled, setOpened]);

  const openDesktop = useCallback((view: RemoteDesktopView, task?: RemoteDesktopTask) => {
    if (!desktopEnabled) return;
    rememberOpener();
    setOpened({ kind: "desktop", view, task });
  }, [desktopEnabled, setOpened]);

  const switchDesktopView = useCallback((view: RemoteDesktopView) => {
    setOpened((current) => (current?.kind === "desktop" ? { ...current, view } : current));
  }, [setOpened]);

  const close = useCallback(() => {
    setOpened(null);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, [setOpened]);

  const officeVisualReview = useOfficeVisualReview();
  const artifactAdapter = useMemo<ArtifactHostAdapter>(
    () => ({
      officeVisualReview,
      onOfficeVisualReview: () => markFeatureUsed("officeVisualReview"),
      scopeKey: ["personal-agent", runtime.denBaseUrl, runtime.organizationId, runtime.principal, agentId],
      hostName: "OpenWork",
      theme: currentTheme(),
      fetchFileBytes: async (fileId, options) => {
        const response = await runtime.client.getPersonalAgentThreadFile(runtime.organizationId, agentId, fileId, { signal: options?.signal });
        return new Uint8Array(await response.arrayBuffer());
      },
      fetchFileBlob: async (fileId, options) => {
        const response = await runtime.client.getPersonalAgentThreadFile(runtime.organizationId, agentId, fileId, options);
        return response.blob();
      },
      fetchPreviewManifest: (fileId, options) =>
        runtime.client.getPersonalAgentThreadFilePreview(runtime.organizationId, agentId, fileId, options?.signal),
      fetchPreviewPage: async (fileId, page, options) => {
        const response = await runtime.client.getPersonalAgentThreadFilePreviewPage(runtime.organizationId, agentId, fileId, page, options?.signal);
        return response.blob();
      },
      openApp: (appId, options) =>
        runtime.client.openPersonalAgentThreadApp(runtime.organizationId, agentId, appId, options?.signal),
      callAppTool: async (appId, name, args) => {
        const response = await runtime.client.callPersonalAgentThreadApp(runtime.organizationId, agentId, appId, { name, arguments: args });
        return response.result;
      },
    }),
    [agentId, officeVisualReview, runtime.client, runtime.denBaseUrl, runtime.organizationId, runtime.principal],
  );

  const desktopAdapter = useMemo<RemoteDesktopHostAdapter>(
    () => ({
      scopeKey: `personal-agent:${runtime.denBaseUrl}:${runtime.organizationId}:${runtime.principal}:${agentId}`,
      organizationId: runtime.organizationId,
      principalId: runtime.principal,
      chatKey: `agent:${agentId}`,
      views: ["browser", "computer"],
      assistantName: agentName,
      requestViewer: ({ view, control, wake, takeover, signal }) =>
        runtime.client.openPersonalAgentThreadDesktopViewer(
          runtime.organizationId,
          agentId,
          { view, control, wake: wake === true, ...(takeover ? { takeover: true } : {}), origin: self.origin },
          signal,
        ),
      performAction: (action) =>
        runtime.client.runPersonalAgentThreadDesktopAction(runtime.organizationId, agentId, { action }),
      stopTask: async () => {
        await runtime.client.stopPersonalAgentThread(runtime.organizationId, agentId);
        const scope = { denBaseUrl: runtime.denBaseUrl, organizationId: runtime.organizationId, principal: runtime.principal };
        await queryClient.invalidateQueries({ queryKey: standingThreadKey(scope, agentId) });
      },
    }),
    [agentId, agentName, queryClient, runtime.client, runtime.denBaseUrl, runtime.organizationId, runtime.principal],
  );

  const activeArtifact = enabled && opened?.kind === "artifact" ? latestArtifactFor(turns, opened.file) : null;
  const activeDesktop = desktopEnabled && opened?.kind === "desktop"
    ? { view: opened.view, task: runningTask(latestTaskFor(turns, opened.task)) }
    : null;
  const panelOpen = activeArtifact !== null || activeDesktop !== null;
  const running = turns.some((turn) => turn.status === "running");
  const label = activeArtifact
    ? artifactTitle(activeArtifact)
    : activeDesktop
      ? (activeDesktop.view === "browser" ? t("agents.desktop_browser_of", { name: agentName }) : t("agents.desktop_computer_of", { name: agentName }))
      : "Preview";

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isMobile || !panelOpen || event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector("[role='menu'], [role='dialog']")) return;
    event.preventDefault();
    close();
  };

  const tabsHost = paneHost?.tabs ?? null;
  const titlebar = paneHost?.titlebar ?? false;
  const panelBody = activeArtifact ? (
    <>
      {tabsHost ? createPortal(<ArtifactPaneTab file={activeArtifact} titlebar={titlebar} onClose={close} />, tabsHost) : null}
      <ArtifactView key={activeArtifact.id} file={activeArtifact} onClose={close} renderChrome={(chrome) => <AgentArtifactChrome chrome={chrome} onClose={close} />} />
    </>
  ) : activeDesktop ? (
    <RemoteDesktopScreen
      key="live"
      surface={activeDesktop.view}
      view={activeDesktop.view}
      onViewChange={switchDesktopView}
      task={activeDesktop.task}
      allowViewSwitch
      onClose={close}
      control={side.control}
      onControlChange={setControl}
      onAgentPausedChange={setHeld}
      controlOnInput
      screenProps={SIDE_PANE_PAGE}
      renderChrome={(chrome) => (
        <AgentDesktopChrome chrome={chrome} agentName={agentName} running={running} tabsHost={tabsHost} titlebar={titlebar} onClose={close} />
      )}
    />
  ) : null;

  return (
    <RemoteDesktopHostProvider adapter={desktopAdapter}>
      <OpenAgentDesktopContext.Provider value={openDesktop}>
        <ArtifactHostProvider adapter={artifactAdapter} openFile={openFile} openFileId={activeArtifact?.id ?? null}>
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" data-agent-artifact-layout="" onKeyDown={onKeyDown}>
            {children}
            {!isMobile && panelOpen && paneHost?.body ? createPortal(
              <div
                role="region"
                aria-label={label}
                className="contents"
                {...(activeArtifact ? { "data-agent-artifact-panel": activeArtifact.id } : { "data-agent-desktop-panel": activeDesktop?.view ?? "browser" })}
              >
                {panelBody}
              </div>,
              paneHost.body,
            ) : null}
          </div>
          {isMobile ? (
            <Sheet open={panelOpen} onOpenChange={(next) => { if (!next) close(); }}>
              <SheetContent
                {...(activeArtifact ? { "data-agent-artifact-sheet": activeArtifact.id } : { "data-agent-desktop-sheet": activeDesktop?.view ?? "" })}
                className="w-full max-w-none gap-0 overflow-hidden bg-[var(--oa-bg)] p-0"
              >
                <SheetTitle className="sr-only">{label}</SheetTitle>
                {panelBody}
              </SheetContent>
            </Sheet>
          ) : null}
        </ArtifactHostProvider>
      </OpenAgentDesktopContext.Provider>
    </RemoteDesktopHostProvider>
  );
}
