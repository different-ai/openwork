"use client";

import {
  LastGlimpse,
  LiveGlimpse,
  RemoteDesktopScreen,
  connectRemoteDesktopViewer,
  remoteDesktopViewerSchema,
  type RemoteDesktopHostAdapter,
  type RemoteDesktopView,
  type RemoteDesktopViewerEvents,
  type ScreencastPage,
} from "@openwork/remote-desktop";
import type { BrowserTeachingContext } from "@openwork/types/browser-demonstration";
import type { WorkbotViewContext } from "@openwork/types/workbot-context";
import { useCallback, useEffect, useMemo, useState } from "react";
import { inChat } from "./data";
import { computerViews, errorMessage, workbotHost, type WorkbotHost } from "./host";
import { TEACHING_WINDOW_PLACEMENT, TeachButton, WorkbotTeaching } from "./teaching";

export { LastGlimpse, LiveGlimpse };

type ComputerView = RemoteDesktopView;

function viewFromLocation(views: ComputerView[]): ComputerView {
  const asked: ComputerView = typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/computer" ? "computer" : "browser";
  return views.includes(asked) ? asked : views[0] ?? asked;
}

function shortAddress(href: string) {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}` : href;
  } catch {
    return href;
  }
}

function tabTitle(tab: { url: string; title: string }) {
  if (!tab.url || tab.url === "about:blank" || tab.url.startsWith("chrome://newtab")) return "New Tab";
  return tab.title && tab.title !== tab.url ? tab.title : shortAddress(tab.url);
}

function payloadError(payload: unknown): string | undefined {
  return typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
    ? payload.error
    : undefined;
}

/** Builds a Workbot-backed adapter for the shared @openwork/remote-desktop components. */
export function createWorkbotRemoteDesktopAdapter(host: WorkbotHost, chat: string | null): RemoteDesktopHostAdapter {
  const orgId = host.identity?.organizationId ?? "";
  const principalId = host.identity?.principalId ?? "";
  return {
    scopeKey: `${orgId}:${principalId}:${chat ?? "main"}`,
    organizationId: orgId,
    principalId,
    chatKey: chat,
    views: computerViews(host),
    assistantName: "Workbot",
    dialogClassName: "workbot",
    workbotCompat: true,
    requestViewer: async ({ view, control, wake, signal }) => {
      const { response, payload } = await host.requestJson(
        inChat("/v1/workbot/computer/viewer", chat),
        { method: "POST", body: JSON.stringify({ view, control, ...(wake ? { wake: true } : {}) }), signal },
        195_000,
      );
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: payloadError(payload),
          message: errorMessage(payload, response.status === 403 ? "Computer access is off for your organization." : "Your computer is unavailable. Try reconnecting."),
        };
      }
      const parsed = remoteDesktopViewerSchema.safeParse(payload);
      if (!parsed.success) return { ok: false, status: 502, message: "Your computer is unavailable. Try reconnecting." };
      return { ok: true, data: parsed.data };
    },
    performAction: async (action) => {
      const { response, payload } = await host.requestJson(
        inChat("/v1/workbot/computer/action", chat),
        { method: "POST", body: JSON.stringify({ action }) },
        195_000,
      );
      if (!response.ok) {
        return {
          ok: false,
          error: payloadError(payload),
          message: errorMessage(payload, "Your computer didn't respond. Try again."),
        };
      }
      return { ok: true };
    },
    stopTask: async () => {
      const { response, payload } = await host.requestJson(inChat("/v1/workbot/stop", chat), { method: "POST" }, 15_000);
      if (!response.ok) throw new Error(errorMessage(payload, "Couldn't stop the task. Try again."));
    },
  };
}

/** Memoized Workbot adapter for RemoteDesktopHostProvider. */
export function useWorkbotRemoteDesktopAdapter(chat: string | null): RemoteDesktopHostAdapter {
  const host = workbotHost();
  const orgId = host.identity?.organizationId ?? "";
  const principalId = host.identity?.principalId ?? "";
  const viewsKey = computerViews(host).join(",");
  return useMemo(() => createWorkbotRemoteDesktopAdapter(host, chat), [host, chat, orgId, principalId, viewsKey]);
}

/** Opens a page Workbot opened, in its Browser view (/browser/<id>), without reloading Workbot. */
export function openBrowserPage(id: string) {
  window.history.pushState(null, "", `/browser/${id}${window.location.search}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** Streams a Workbot computer view using the shared @openwork/remote-desktop connector. */
export function connectDesktopViewer(
  target: HTMLElement,
  host: WorkbotHost,
  options: { view: ComputerView; control: boolean; chat?: string | null; wake?: boolean },
  events: RemoteDesktopViewerEvents,
) {
  return connectRemoteDesktopViewer(target, createWorkbotRemoteDesktopAdapter(host, options.chat ?? null), options, events);
}

/** Workbot's Browser/Computer screen, delegating the live viewer to @openwork/remote-desktop and adding teaching controls. */
export function WorkbotComputer({
  onTeachingChange,
  onRun,
  canTeach = true,
  teachRequest = 0,
  onTeachRequestSettled,
  onViewChange,
  onContextChange,
  task,
  surface = "browser",
  onClose,
  onStop,
  expanded = false,
  onExpand,
}: {
  onTeachingChange?(context: BrowserTeachingContext | undefined): void;
  onRun?(text: string): void | Promise<void>;
  canTeach?: boolean;
  teachRequest?: number;
  onTeachRequestSettled?(): void;
  onViewChange?(view: ComputerView): void;
  onContextChange?(context: WorkbotViewContext | null): void;
  task?: { id: string; title: string; status: "working" | "completed" | "failed"; reason?: string };
  surface?: ComputerView;
  onClose?(): void;
  onStop?(): void | Promise<void>;
  expanded?: boolean;
  onExpand?(): void;
}) {
  const host = workbotHost();
  const views = computerViews(host);
  const [teaching, setTeaching] = useState<BrowserTeachingContext>();
  const teachingChange = useCallback(
    (context: BrowserTeachingContext | undefined) => {
      setTeaching(context);
      onTeachingChange?.(context);
    },
    [onTeachingChange],
  );
  const recording = teaching !== undefined && teaching.phase !== "draft";
  const [view, setViewState] = useState<ComputerView>(() => (task ? surface : viewFromLocation(views)));
  useEffect(() => { if (task) setViewState(surface); }, [task?.id, surface]);

  const setView = useCallback((next: ComputerView) => {
    if (next === view) return;
    if (!task) window.history.pushState(null, "", `/${next}${window.location.search}`);
    setViewState(next);
  }, [task, view]);

  useEffect(() => {
    const sync = () => {
      if (/^\/(browser(\/[a-z0-9]{1,16})?|computer)\/?$/.test(window.location.pathname)) {
        setViewState(task ? surface : viewFromLocation(computerViews(workbotHost())));
      }
    };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [task, surface]);

  useEffect(() => { onViewChange?.(view); }, [view, onViewChange]);

  const [teachOpen, setTeachOpen] = useState(false);
  const teachable = canTeach && host.browserDemonstrations === true && views.includes("browser");
  useEffect(() => {
    if (!teachRequest || !teachable) return;
    setView("browser");
    setTeachOpen(true);
    onTeachRequestSettled?.();
  }, [teachRequest, teachable, setView, onTeachRequestSettled]);

  const handlePageChange = useCallback(
    (page: ScreencastPage | null, state: { view: ComputerView; paused: boolean; error: string | null; denied: boolean }) => {
      const frontId = state.view === "browser" && !state.paused && !state.error && !state.denied ? (page?.id ?? null) : null;
      const frontUrl = state.denied ? "" : (page?.url ?? "");
      const frontTitle = state.denied ? "" : (page?.title ?? "");
      onContextChange?.(frontId ? { kind: "browser", tabId: frontId, url: frontUrl.slice(0, 2048), title: frontTitle.slice(0, 512) } : null);
    },
    [onContextChange],
  );
  useEffect(() => () => onContextChange?.(null), [onContextChange]);

  const close = useCallback(() => {
    if (onClose) onClose();
    else {
      window.history.pushState(null, "", `/${window.location.search}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }, [onClose]);

  return (
    <RemoteDesktopScreen
      task={task}
      surface={surface}
      view={view}
      onViewChange={setView}
      onPageChange={handlePageChange}
      onClose={close}
      onStop={onStop}
      expanded={expanded}
      onExpand={onExpand}
      allowViewSwitch={!task}
      disableViewSwitch={recording}
      keepAwake={recording}
      renderToolbarAccessory={teachable ? ({ control, paused }) => (
        control ? <TeachButton open={teachOpen} recording={teaching?.phase === "recording"} suspended={paused} onClick={() => setTeachOpen((current) => !current)} /> : null
      ) : undefined}
      renderOverlay={teachable ? ({ view: activeView, paused, denied, livePage, stream, takeControl, runAction }) => (
        !denied ? (
          <div hidden={activeView !== "browser"} style={{ display: activeView === "browser" ? undefined : "none" }} className={TEACHING_WINDOW_PLACEMENT}>
            <WorkbotTeaching
              open={teachOpen}
              onOpenChange={setTeachOpen}
              suspended={paused}
              onResume={() => void runAction("resume")}
              liveTabs={livePage?.id && livePage.tabs?.length ? { frontId: livePage.id, tabs: livePage.tabs.map((tab) => ({ id: tab.id, label: tabTitle(tab) })) } : undefined}
              onShowTab={stream ? (id) => stream.tab("activate", id) : undefined}
              onTeachingChange={teachingChange}
              onTakeControl={takeControl}
              onRun={onRun ? async (text) => {
                if (!await runAction("continue")) throw new Error("Hand back browser control to Workbot before starting the run. Your inputs are still here.");
                await onRun(text);
              } : undefined}
            />
          </div>
        ) : null
      ) : undefined}
    />
  );
}
