/// <reference path="./novnc.d.ts" />
"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Play,
  Plus,
  RotateCw,
  Share,
  Wrench,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  useOptionalRemoteDesktopHost,
  useRemoteDesktopHost,
  type RemoteDesktopAction,
  type RemoteDesktopHostAdapter,
  type RemoteDesktopTask,
  type RemoteDesktopView,
} from "./adapter";
import { allowViewFrames, captureFrame, forgetViewFrames, frameKey, lastFrame, subscribeFrame, viewFramesDenied } from "./frame-cache";
import { addressFor, screencastPosition, ScreencastViewer, type ScreencastPage } from "./screencast";
import { uiText } from "./ui-text";

export type RemoteDesktopViewerEvents = {
  paused(): void;
  agentPaused(paused: boolean): void;
  connected(): void;
  reconnecting(): void;
  updating?(): void;
  replacing?(): void;
  starting?(): void;
  workspaceNotice?(notice?: string): void;
  failed(message: string, denied?: boolean, code?: string): void;
  page?(page: ScreencastPage): void;
  stream?(stream: ScreencastViewer | null): void;
};

const REPLACING_NOTICE = "Your computer's desktop didn't start, so it is being replaced. This usually takes about a minute.";
const STARTING_AFTER_MS = 8_000;
const REBUILD_OFFER_AFTER_MS = 15_000;
const FIRST_PICTURE_MS = 15_000;
const GLIMPSE_LINGER_MS = 15_000;

const STATE_LABELS: Record<RemoteDesktopScreenState, string> = {
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
  control: "You have control",
  disconnected: "Disconnected",
  paused: "Paused",
  updating: "Updating",
  replacing: "Replacing",
  starting: "Starting",
  reconnecting: "Reconnecting",
  waiting: "Waiting for you",
  working: "Working",
};

const button =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-[var(--rd-text)] hover:bg-[var(--rd-chip)] disabled:opacity-50 focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]";
const toolbarButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--rd-muted)] enabled:hover:bg-[var(--rd-chip)] enabled:hover:text-[var(--rd-text)] disabled:opacity-40 focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]";

function adapterFrameKey(adapter: RemoteDesktopHostAdapter, view: RemoteDesktopView, taskId?: string) {
  return frameKey(adapter.organizationId, adapter.principalId, adapter.chatKey, view, taskId);
}

/** Streams a cloud browser (WebSocket screencast with noVNC fallback) or Linux computer (noVNC) into a DOM target. */
export function connectRemoteDesktopViewer(
  target: HTMLElement,
  adapter: RemoteDesktopHostAdapter,
  options: { view: RemoteDesktopView; control: boolean; wake?: boolean; takeover?: boolean },
  events: RemoteDesktopViewerEvents,
) {
  const { view, control } = options;
  let takeover = control && options.takeover === true;
  let disposed = false;
  let screencastRefused = false;
  let client: import("@novnc/novnc").default | ScreencastViewer | null = null;
  let next: import("@novnc/novnc").default | ScreencastViewer | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  let failures = 0;
  let updates = 0;
  let replacements = 0;
  let workspacePolls = 0;
  const scopeKey = adapterFrameKey(adapter, view);
  const unsubscribe = subscribeFrame(scopeKey, () => {
    if (disposed || !viewFramesDenied(scopeKey)) return;
    disposed = true;
    controller.abort();
    clearTimeout(retry);
    clearTimeout(renewal);
    clearTimeout(watchdog);
    next?.disconnect();
    client?.disconnect();
    target.replaceChildren();
    unsubscribe();
    events.stream?.(null);
    events.failed(uiText("Computer access is unavailable. Sign in again or ask your workspace admin."), true);
  });

  const connect = async (renewing = false) => {
    if (disposed) return;
    const request = new AbortController();
    const abort = () => request.abort();
    controller.signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 195_000);
    const slow = renewing ? undefined : setTimeout(() => { if (!disposed) events.starting?.(); }, STARTING_AFTER_MS);
    try {
      const taking = takeover && !renewing;
      if (taking) takeover = false;
      const result = await adapter.requestViewer({ view, control, wake: options.wake, ...(taking ? { takeover: true } : {}), signal: request.signal });
      if (disposed) return;
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
          disposed = true;
          unsubscribe();
          controller.abort();
          clearTimeout(retry);
          clearTimeout(renewal);
          clearTimeout(watchdog);
          next?.disconnect();
          client?.disconnect();
          target.replaceChildren();
          forgetViewFrames(scopeKey);
          events.stream?.(null);
          events.failed(
            result.message ?? (result.status === 401 ? uiText("Sign in again to view your computer.") : uiText("Computer access is off for your organization. Ask your workspace admin.")),
            true,
          );
          return;
        }
        if (renewing && client) return;
        if (result.error === "desktop_updating" && updates++ < 36) {
          events.updating?.();
          retry = setTimeout(() => void connect(), 5_000);
          return;
        }
        if (result.error === "desktop_replacing" && replacements++ < 3) {
          events.replacing?.();
          retry = setTimeout(() => void connect(), 1_000);
          return;
        }
        if (result.error === "differently_workspace_pending" && workspacePolls++ < 12) {
          events.starting?.();
          retry = setTimeout(() => void connect(), 3_000);
          return;
        }
        events.failed(result.message ?? uiText("Your computer is unavailable. Try reconnecting."), false, result.error);
        return;
      }

      const session = result.data;
      if (session.state === "paused") {
        events.paused();
        return;
      }
      const saveTime = session.checkpointAt ? new Date(session.checkpointAt).toLocaleString() : "";
      events.workspaceNotice?.(session.workspaceNotice && saveTime ? uiText("{notice} Last save: {time}.", { notice: session.workspaceNotice, time: saveTime }) : session.workspaceNotice);
      events.agentPaused(session.paused);
      const streamUrl = view === "browser" && !screencastRefused && /\/vnc\/[A-Za-z0-9_-]{43}$/.test(session.url)
        ? session.url.replace(/\/vnc\/([A-Za-z0-9_-]{43})$/, "/screencast/$1")
        : null;
      const RFB = streamUrl ? null : (await import("@novnc/novnc")).default;
      if (disposed) return;
      const layer = document.createElement("div");
      layer.style.cssText = "position:absolute;inset:0;visibility:hidden";
      target.append(layer);

      let candidate: import("@novnc/novnc").default | ScreencastViewer;
      if (RFB || !streamUrl) {
        const Ctor = RFB ?? (await import("@novnc/novnc")).default;
        const rfb = new Ctor(layer, session.url, { shared: true });
        rfb.viewOnly = !control;
        rfb.scaleViewport = true;
        rfb.resizeSession = false;
        rfb.background = "#f5f6f7";
        rfb.compressionLevel = 6;
        candidate = rfb;
      } else {
        const stream = new ScreencastViewer(layer, streamUrl, { control });
        stream.addEventListener("page", (event) => {
          if (!disposed && client === stream && event instanceof CustomEvent && stream.page) {
            events.page?.(stream.page);
          }
        });
        candidate = stream;
      }

      const superseded = next;
      next = candidate;
      superseded?.disconnect();
      let stalled = false;
      if (!renewing) {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          if (!disposed && next === candidate && client === null) {
            stalled = true;
            candidate.disconnect();
          }
        }, FIRST_PICTURE_MS);
      }

      candidate.addEventListener("connect", () => {
        if (disposed || next !== candidate) {
          candidate.disconnect();
          return;
        }
        void firstFrame(layer).then(() => {
          if (disposed || next !== candidate) return;
          clearTimeout(watchdog);
          layer.style.visibility = "visible";
          const previous = client;
          if (control && candidate instanceof ScreencastViewer && (!previous || target.contains(document.activeElement))) {
            candidate.focus();
          }
          client = candidate;
          next = null;
          previous?.disconnect();
          events.stream?.(candidate instanceof ScreencastViewer ? candidate : null);
          if (candidate instanceof ScreencastViewer && candidate.page) events.page?.(candidate.page);
          allowViewFrames(scopeKey);
          failures = 0;
          events.connected();
          clearTimeout(renewal);
          renewal = setTimeout(() => void connect(true), 45_000);
        });
      });

      candidate.addEventListener("securityfailure", () => {
        if (!disposed && client === null) events.failed(uiText("Couldn't connect to your computer. Try reconnecting."));
      });

      candidate.addEventListener("disconnect", () => {
        layer.remove();
        if (next === candidate) next = null;
        if (candidate instanceof ScreencastViewer && !candidate.connected) screencastRefused = true;
        if (stalled && !disposed) {
          events.failed(uiText("Couldn't connect to your computer. Try again."));
          return;
        }
        const live = client === candidate || (client === null && next === null && !renewing);
        if (disposed || !live) return;
        client = null;
        clearTimeout(renewal);
        events.stream?.(null);
        events.reconnecting();
        failures += 1;
        if (failures > 3) {
          events.failed(uiText("Connection lost. Reconnect to continue."));
          return;
        }
        retry = setTimeout(() => void connect(), Math.min(500 * failures, 3_000));
      });
    } catch {
      if (!disposed && !(renewing && client)) events.failed(uiText("Couldn't connect to your computer. Try reconnecting."));
    } finally {
      clearTimeout(timeout);
      clearTimeout(slow);
      controller.signal.removeEventListener("abort", abort);
    }
  };

  void connect();
  return () => {
    disposed = true;
    unsubscribe();
    controller.abort();
    clearTimeout(retry);
    clearTimeout(renewal);
    clearTimeout(watchdog);
    next?.disconnect();
    client?.disconnect();
    target.replaceChildren();
  };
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
  if (!tab.url || tab.url === "about:blank" || tab.url.startsWith("chrome://newtab")) return uiText("New Tab");
  return tab.title && tab.title !== tab.url ? tab.title : shortAddress(tab.url);
}

function taskHeader(task: Pick<RemoteDesktopTask, "status" | "reason"> | undefined, rebuilt: boolean) {
  if (!task) return null;
  if (task.status === "completed") return { status: "Completed" as const, failed: false };
  if (rebuilt) {
    return {
      status: "Stopped" as const,
      failed: false,
      reason: uiText("Your computer was rebuilt, which stopped this task. Ask again to run it on the new computer."),
    };
  }
  return task.status === "failed" ? { status: "Failed" as const, failed: true, ...(task.reason ? { reason: task.reason } : {}) } : null;
}

export type RemoteDesktopScreenRenderSlot = {
  view: RemoteDesktopView;
  control: boolean;
  paused: boolean;
  denied: boolean;
  livePage: ScreencastPage | null;
  stream: ScreencastViewer | null;
  takeControl: () => void;
  runAction: (action: RemoteDesktopAction) => Promise<boolean>;
};

export type RemoteDesktopScreenState =
  | "completed"
  | "stopped"
  | "failed"
  | "control"
  | "disconnected"
  | "paused"
  | "updating"
  | "replacing"
  | "starting"
  | "reconnecting"
  | "waiting"
  | "working";

export type RemoteBrowserChromeTab = { id: string; url: string; title: string; label: string; active: boolean; loading: boolean };

/** The live browser's tabs and address, with actions that take control first when the person does not have it yet. */
export type RemoteBrowserChrome = {
  tabs: RemoteBrowserChromeTab[];
  canSwitchTabs: boolean;
  canCloseTabs: boolean;
  url: string;
  address: string;
  secure: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  newTab: () => void;
  navigate: (typed: string) => boolean;
  history: (action: "back" | "forward" | "reload") => void;
};

/** Everything a host needs to draw its own chrome around RemoteDesktopScreen's live view. */
export type RemoteDesktopScreenChrome = RemoteDesktopScreenRenderSlot & {
  views: readonly RemoteDesktopView[];
  setView: (view: RemoteDesktopView) => void;
  viewSwitchDisabled: boolean;
  title: string;
  state: RemoteDesktopScreenState;
  connected: boolean;
  agentPaused: boolean;
  browser: RemoteBrowserChrome | null;
  stop: (() => void) | null;
  stopping: boolean;
};

type PendingControlAction =
  | { type: "click"; at: { x: number; y: number }; url: string }
  | { type: "navigate"; url: string }
  | { type: "history"; action: "back" | "forward" | "reload" }
  | { type: "new-tab" };

const CONTROL_KEYS_IGNORED = new Set(["Tab", "Escape", "Shift", "Control", "Alt", "Meta", "CapsLock"]);

function useBrowserTabs(page: ScreencastPage | null, stream: ScreencastViewer | null) {
  const live = Boolean(page?.tabs?.length && page?.id);
  const tabs = !page ? [] : live && page.tabs ? page.tabs : [{ id: "front", url: page.url, title: page.title }];
  const [picked, setPicked] = useState<{ id: string; over: string | undefined } | null>(null);
  useEffect(() => {
    if (!picked) return;
    const timer = setTimeout(() => setPicked(null), 3_000);
    return () => clearTimeout(timer);
  }, [picked]);
  const frontId = picked && page && picked.over === page.id ? picked.id : page?.id;
  const front = tabs.find((tab) => tab.id === frontId) ?? tabs[0];
  const shown = !page || !front ? null : front.id === page.id || !live ? page : front;
  const tabsOn = live && stream !== null;

  const activate = (id: string) => {
    if (!stream || !front) return;
    if (id !== front.id) {
      setPicked({ id, over: page?.id });
      stream.tab("activate", id);
    }
    if (stream.control) stream.focus();
  };
  const close = (id: string) => {
    if (!stream || tabs.length < 2) return;
    stream.tab("close", id);
    if (stream.control) stream.focus();
  };
  return { live, tabs, front, shown, tabsOn, activate, close };
}

/** Full Workbot-style interactive live browser and computer view with tabs, URL bar, Take control, Hand back, Stop, Pause/Resume, and Rebuild. */
export function RemoteDesktopScreen({
  task,
  surface = "browser",
  view: controlledView,
  onViewChange,
  onPageChange,
  onClose,
  onStop,
  expanded = false,
  onExpand,
  allowViewSwitch = true,
  disableViewSwitch = false,
  keepAwake = false,
  control: controlledControl,
  onControlChange,
  onAgentPausedChange,
  controlOnInput = false,
  renderToolbarAccessory,
  renderOverlay,
  renderChrome,
  screenProps,
}: {
  task?: RemoteDesktopTask;
  surface?: RemoteDesktopView;
  view?: RemoteDesktopView;
  onViewChange?: (view: RemoteDesktopView) => void;
  onPageChange?: (page: ScreencastPage | null, state: { view: RemoteDesktopView; paused: boolean; error: string | null; denied: boolean }) => void;
  onClose?: () => void;
  onStop?: () => void | Promise<void>;
  expanded?: boolean;
  onExpand?: () => void;
  allowViewSwitch?: boolean;
  disableViewSwitch?: boolean;
  keepAwake?: boolean;
  control?: boolean;
  onControlChange?: (control: boolean) => void;
  onAgentPausedChange?: (paused: boolean) => void;
  controlOnInput?: boolean;
  renderToolbarAccessory?: (slot: RemoteDesktopScreenRenderSlot) => ReactNode;
  renderOverlay?: (slot: RemoteDesktopScreenRenderSlot) => ReactNode;
  renderChrome?: (chrome: RemoteDesktopScreenChrome) => ReactNode;
  screenProps?: Readonly<Record<`data-${string}`, string>>;
}) {
  const adapter = useRemoteDesktopHost();
  const [internalView, setInternalView] = useState<RemoteDesktopView>(surface);
  const view = controlledView ?? internalView;
  useEffect(() => {
    if (controlledView === undefined) setInternalView(surface);
  }, [controlledView, surface, task?.id]);

  const setView = (next: RemoteDesktopView) => {
    if (next === view) return;
    if (controlledView === undefined) setInternalView(next);
    onViewChange?.(next);
  };

  const screen = useRef<HTMLDivElement>(null);
  const [internalControl, setInternalControl] = useState(false);
  const control = controlledControl ?? internalControl;
  const pending = useRef<PendingControlAction | null>(null);
  const takeover = useRef(false);
  const setControl = (next: boolean) => {
    if (!next) pending.current = null;
    takeover.current = next && !control;
    if (controlledControl === undefined) setInternalControl(next);
    onControlChange?.(next);
  };
  const [shared, setShared] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [agentPaused, setAgentPaused] = useState(false);
  const [paused, setPaused] = useState(false);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [imageUpdateRequired, setImageUpdateRequired] = useState(false);
  const [revision, setRevision] = useState(0);
  const [changing, setChanging] = useState(false);
  const [rebuilt, setRebuilt] = useState(false);
  const [slow, setSlow] = useState(false);
  const [livePage, setLivePage] = useState<ScreencastPage | null>(null);
  const [stream, setStream] = useState<ScreencastViewer | null>(null);

  const previewEnabled = Boolean(adapter.organizationId && adapter.principalId);
  const frameTask = view === "browser" ? task?.id : undefined;
  const viewKey = adapterFrameKey(adapter, view);
  const taskFrameKey = adapterFrameKey(adapter, view, frameTask);
  const [denied, setDenied] = useState(() => viewFramesDenied(viewKey));
  const deniedRef = useRef(denied);
  const [snapshot, setSnapshot] = useState(() => (previewEnabled ? lastFrame(taskFrameKey) ?? lastFrame(viewKey) : null));
  const captureKey = useRef(viewKey);
  captureKey.current = adapterFrameKey(adapter, view, task?.status === "working" ? frameTask : undefined);

  useEffect(() => { setReplacing(false); }, [adapter.scopeKey, view, task?.id]);
  useEffect(() => { setWorkspaceNotice(undefined); }, [adapter.scopeKey]);
  useEffect(() => { setRebuilt(false); }, [adapter.scopeKey, task?.id]);
  useEffect(() => { setLivePage(null); }, [adapter.scopeKey, view]);
  useEffect(() => { setStopped(false); }, [task?.id, task?.title, task?.status, adapter.scopeKey]);
  useEffect(() => { setShared(false); setShareError(null); }, [livePage?.url]);
  useEffect(() => {
    if (!shared) return;
    const timer = setTimeout(() => setShared(false), 3_000);
    return () => clearTimeout(timer);
  }, [shared]);

  useLayoutEffect(() => {
    const read = () => {
      const blocked = viewFramesDenied(taskFrameKey);
      deniedRef.current = blocked;
      setDenied(blocked);
      setSnapshot(previewEnabled && !blocked ? lastFrame(taskFrameKey) : null);
      if (blocked) {
        setConnected(false);
        setLivePage(null);
        setStream(null);
        setError(uiText("Computer access is unavailable. Sign in again or ask your workspace admin."));
      }
    };
    read();
    return subscribeFrame(taskFrameKey, read);
  }, [taskFrameKey, previewEnabled]);

  const away = useAway(30_000) && !keepAwake;

  useEffect(() => {
    onPageChange?.(livePage, { view, paused, error, denied });
  }, [livePage, view, paused, error, denied, onPageChange]);

  useEffect(() => {
    onAgentPausedChange?.(agentPaused);
  }, [agentPaused, onAgentPausedChange]);

  useEffect(() => {
    if (!control) pending.current = null;
  }, [control]);

  useEffect(() => {
    if (!stream?.control) return;
    const action = pending.current;
    pending.current = null;
    if (!action) return;
    if (action.type === "click") {
      if (stream.page?.url === action.url) stream.click(action.at);
    } else if (action.type === "navigate") {
      stream.navigate(action.url);
    } else if (action.type === "history") {
      stream.history(action.action);
    } else {
      stream.newTab();
    }
    stream.focus();
  }, [stream]);

  useEffect(() => {
    const target = screen.current;
    if (!target || paused || away) return;
    setSnapshot(previewEnabled ? lastFrame(taskFrameKey) : null);
    setError(null);
    setImageUpdateRequired(false);
    setConnected(false);
    setReconnecting(false);
    setUpdating(false);
    setStarting(false);
    setStream(null);
    const taking = takeover.current;
    takeover.current = false;
    const disconnect = connectRemoteDesktopViewer(target, adapter, { view, control, wake: true, takeover: taking }, {
      paused: () => { setReplacing(false); setPaused(true); },
      agentPaused: setAgentPaused,
      connected: () => {
        deniedRef.current = false;
        setDenied(false);
        setConnected(true);
        setReconnecting(false);
        setUpdating(false);
        setReplacing(false);
        setStarting(false);
        setError(null);
      },
      starting: () => setStarting(true),
      workspaceNotice: setWorkspaceNotice,
      reconnecting: () => {
        if (previewEnabled && !deniedRef.current) {
          captureFrame(target, captureKey.current);
          setSnapshot(lastFrame(taskFrameKey));
        }
        setConnected(false);
        setReconnecting(true);
      },
      updating: () => { setConnected(false); setUpdating(true); },
      replacing: () => { setConnected(false); setReplacing(true); },
      failed: (message, blocked = false, code) => {
        setImageUpdateRequired(code === "differently_image_update_required");
        if (blocked) {
          deniedRef.current = true;
          setDenied(true);
          setSnapshot(null);
          setLivePage(null);
          setStream(null);
        }
        setConnected(false);
        setUpdating(false);
        setReplacing(false);
        setStarting(false);
        setError(message);
      },
      page: setLivePage,
      stream: setStream,
    });
    return () => {
      if (previewEnabled && !deniedRef.current) captureFrame(target, captureKey.current);
      disconnect();
    };
  }, [adapter, view, control, paused, away, revision, taskFrameKey, previewEnabled]);

  useEffect(() => {
    setSlow(false);
    if (connected || paused || away || error || denied || updating || replacing || changing) return;
    const timer = setTimeout(() => setSlow(true), REBUILD_OFFER_AFTER_MS);
    return () => clearTimeout(timer);
  }, [connected, paused, away, error, denied, updating, replacing, changing, revision, adapter.scopeKey, view, control]);

  useEffect(() => {
    if (!connected || !previewEnabled || denied) return;
    const capture = () => {
      if (screen.current && !deniedRef.current) captureFrame(screen.current, captureKey.current);
    };
    capture();
    const timer = setInterval(capture, 1_000);
    return () => clearInterval(timer);
  }, [connected, adapter.scopeKey, view, task?.id, previewEnabled, denied]);

  const runAction = async (next: RemoteDesktopAction): Promise<boolean> => {
    if (changing) return false;
    setChanging(true);
    setError(null);
    try {
      const result = await adapter.performAction(next);
      if (!result.ok) {
        if (next === "resume" && result.error === "desktop_replacing") {
          setReplacing(true);
        } else {
          throw new Error(result.message ?? uiText("Your computer didn't respond. Try again."));
        }
      }
      if (next === "continue" || next === "rebuild") {
        setControl(false);
        setAgentPaused(false);
      }
      if (next === "rebuild" && task) setRebuilt(true);
      setPaused(next === "pause");
      setRevision((current) => current + 1);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : uiText("Your computer didn't respond."));
      return false;
    } finally {
      setChanging(false);
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    try {
      if (onStop) await onStop();
      else if (adapter.stopTask) await adapter.stopTask();
      setStopped(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : uiText("Couldn't stop the task. Try again."));
    } finally {
      setStopping(false);
    }
  };

  const frontUrl = denied ? "" : (livePage?.url ?? "");
  const assistant = adapter.assistantName ?? uiText("Agent");
  const title = task?.title || uiText(view === "browser" ? "{name}'s browser" : "{name}'s computer", { name: assistant });
  const header = taskHeader(task, rebuilt);
  const state: RemoteDesktopScreenState = header
    ? header.status === "Completed" ? "completed" : header.status === "Stopped" ? "stopped" : "failed"
    : stopped
      ? "stopped"
      : control && connected
        ? "control"
        : error
          ? "disconnected"
          : paused
            ? "paused"
            : updating
              ? "updating"
              : replacing
                ? "replacing"
                : starting
                  ? "starting"
                  : reconnecting
                    ? "reconnecting"
                    : agentPaused
                      ? "waiting"
                      : "working";
  const status = uiText(header?.status ?? STATE_LABELS[state]);
  const hostname = (() => {
    try { return new URL(frontUrl).hostname; } catch { return ""; }
  })();

  const share = async () => {
    const url = /^https?:\/\//.test(frontUrl) ? frontUrl : window.location.href;
    setShareError(null);
    try {
      if (navigator.share) await navigator.share({ title, url });
      else {
        await navigator.clipboard.writeText(url);
        setShared(true);
      }
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === "AbortError")) setShareError(uiText("Couldn't share this page. Try again."));
    }
  };

  const slot: RemoteDesktopScreenRenderSlot = {
    view,
    control,
    paused,
    denied,
    livePage,
    stream,
    takeControl: () => setControl(true),
    runAction,
  };

  const browserTabs = useBrowserTabs(!denied && view === "browser" ? livePage : null, stream);
  const canTakeControl = connected && !denied && !paused && !disableViewSwitch;
  const takeControlFor = (action: PendingControlAction | null) => {
    if (!canTakeControl) return false;
    pending.current = action;
    if (!control) setControl(true);
    return true;
  };
  const browserAction = (action: PendingControlAction) => {
    if (stream?.control) {
      if (action.type === "navigate") stream.navigate(action.url);
      else if (action.type === "history") stream.history(action.action);
      else if (action.type === "new-tab") stream.newTab();
      stream.focus();
      return true;
    }
    return takeControlFor(action);
  };

  const takeControlFromFrame = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!controlOnInput || control || !canTakeControl || event.button !== 0) return;
    const canvas = view === "browser" && stream ? screen.current?.querySelector("canvas") : null;
    const at = canvas ? screencastPosition(canvas, event) : null;
    takeControlFor(at && livePage ? { type: "click", at, url: livePage.url } : null);
  };
  const takeControlFromKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!controlOnInput || control || !canTakeControl || CONTROL_KEYS_IGNORED.has(event.key)) return;
    event.preventDefault();
    takeControlFor(null);
  };

  const shownPage = browserTabs.shown;
  const blankPage = shownPage ? tabTitle(shownPage) === uiText("New Tab") : true;
  const chrome: RemoteDesktopScreenChrome = {
    ...slot,
    views: adapter.views,
    setView,
    viewSwitchDisabled: disableViewSwitch,
    title,
    state,
    connected,
    agentPaused,
    browser: shownPage && browserTabs.front ? {
      tabs: browserTabs.tabs.map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        label: tabTitle(tab),
        active: tab === browserTabs.front,
        loading: tab === browserTabs.front && Boolean(livePage?.loading),
      })),
      canSwitchTabs: browserTabs.tabsOn,
      canCloseTabs: browserTabs.tabsOn && browserTabs.tabs.length > 1,
      url: shownPage.url,
      address: blankPage ? "" : shortAddress(shownPage.url),
      secure: shownPage.url.startsWith("https://"),
      loading: Boolean(livePage?.loading),
      canGoBack: Boolean(livePage?.back) && (control || canTakeControl),
      canGoForward: Boolean(livePage?.forward) && (control || canTakeControl),
      activateTab: browserTabs.activate,
      closeTab: browserTabs.close,
      newTab: () => { browserAction({ type: "new-tab" }); },
      navigate: (typed) => {
        const url = addressFor(typed);
        return url ? browserAction({ type: "navigate", url }) : false;
      },
      history: (action) => { browserAction({ type: "history", action }); },
    } : null,
    stop: (onStop || adapter.stopTask) && !stopped && task?.status !== "completed" && task?.status !== "failed" ? () => void stop() : null,
    stopping,
  };

  const iconButton =
    "inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--rd-chip)] text-[var(--rd-text)] hover:bg-[var(--rd-bubble)] focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]";
  const footerButton =
    "inline-flex h-12 min-w-0 flex-1 items-center justify-center rounded-full px-4 text-[14px] font-medium disabled:opacity-50 focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]";

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--rd-surface)]"
      aria-label={view === "browser" ? uiText("Browser") : uiText("Computer")}
      data-remote-desktop-view={view}
    >
      {renderChrome ? renderChrome(chrome) : <>
      <header className="grid shrink-0 grid-cols-[1fr_minmax(0,6fr)_1fr] items-center gap-2 border-b border-[var(--rd-hairline)] px-3 py-3 sm:px-4">
        <button type="button" className={iconButton} aria-label={shared ? uiText("Link copied") : uiText("Share page")} title={shared ? uiText("Link copied") : uiText("Share page")} onClick={() => void share()}>
          {shared ? <Check size={16} strokeWidth={1.5} aria-hidden /> : <Share size={16} strokeWidth={1.5} aria-hidden />}
        </button>
        <div className="min-w-0 text-center">
          <h2 className="truncate text-[14px] font-medium text-[var(--rd-text)]" title={title}>{title}</h2>
          <div role="status" className="flex min-w-0 items-center justify-center gap-1.5 text-[12px] text-[var(--rd-muted)]">
            <span
              aria-hidden
              className={`size-1.5 shrink-0 rounded-full ${header?.failed || error ? "bg-[var(--rd-danger)]" : task?.status === "working" && !stopped && !header ? "rd-presence-dot" : "bg-current"}`}
            />
            <span className="shrink-0">{status}</span>
            {hostname ? <><span aria-hidden>·</span><span className="truncate">{hostname}</span></> : null}
          </div>
        </div>
        <div className="flex items-center justify-end gap-1">
          {onExpand ? (
            <button
              type="button"
              className={`${iconButton} hidden sm:inline-flex`}
              aria-label={expanded ? uiText("Collapse browser") : uiText("Expand browser")}
              title={expanded ? uiText("Collapse browser") : uiText("Expand browser")}
              onClick={onExpand}
            >
              {expanded ? <Minimize2 size={16} strokeWidth={1.5} aria-hidden /> : <Maximize2 size={16} strokeWidth={1.5} aria-hidden />}
            </button>
          ) : null}
          {onClose ? (
            <button type="button" className={iconButton} aria-label={uiText("Close browser view")} title={uiText("Close browser view")} onClick={onClose}>
              <X size={16} strokeWidth={1.5} aria-hidden />
            </button>
          ) : null}
        </div>
      </header>
      {shareError || shared ? <p role="status" className="px-4 py-1 text-[12px] text-[var(--rd-muted)]">{shareError ?? uiText("Link copied")}</p> : null}
      </>}
      {workspaceNotice && !denied ? <p role="status" className="px-4 py-2 text-[13px] text-[var(--rd-muted)]">{workspaceNotice}</p> : null}
      {header?.reason ? <p role="status" className="px-4 py-2 text-[13px] text-[var(--rd-muted)]">{header.reason}</p> : null}
      {!renderChrome && allowViewSwitch && adapter.views.length > 1 ? (
        <div className="flex shrink-0 items-center gap-1 border-b border-[var(--rd-hairline)] px-3 py-1" role="group" aria-label={uiText("Computer view")}>
          {adapter.views.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              disabled={disableViewSwitch}
              onClick={() => setView(value)}
              className={`${button} ${view === value ? "bg-[var(--rd-chip)]" : ""}`}
            >
              {value === "browser" ? uiText("Browser") : uiText("Computer")}
            </button>
          ))}
        </div>
      ) : null}
      {!renderChrome && !denied && view === "browser" && livePage ? (
        <BrowserFrame page={livePage} stream={stream} accessory={renderToolbarAccessory?.(slot)} />
      ) : null}
      <div {...screenProps} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--rd-surface)]">
        {!denied && !connected && snapshot ? (
          <img src={snapshot} alt={uiText("Last browser frame")} className="pointer-events-none absolute inset-0 h-full w-full object-contain object-top" />
        ) : null}
        {!connected && !snapshot ? <BrowserLoading toolbar={!renderChrome && view === "browser" && !livePage} /> : null}
        <div
          ref={screen}
          className={`relative h-full w-full ${paused || error || denied ? "invisible" : ""}`}
          aria-label={uiText(view === "browser" ? "Browser live view" : "Computer live view")}
          aria-busy={!connected && !error}
          tabIndex={controlOnInput && !control && canTakeControl ? 0 : undefined}
          onPointerDownCapture={controlOnInput ? takeControlFromFrame : undefined}
          onKeyDown={controlOnInput ? takeControlFromKey : undefined}
          data-remote-desktop-control={control ? "person" : "agent"}
        />
        {paused || error || slow || replacing ? (
          <div className="absolute inset-x-3 bottom-3 flex flex-col items-center justify-center gap-3 rounded-xl bg-[var(--rd-surface)] p-4 text-center shadow-[var(--rd-card-shadow)]">
            {view === "browser" ? <Globe size={24} strokeWidth={1.5} className="text-[var(--rd-muted)]" aria-hidden /> : <Monitor size={24} strokeWidth={1.5} className="text-[var(--rd-muted)]" aria-hidden />}
            <p role={paused || error ? "alert" : "status"} className="text-[14px] text-[var(--rd-text)]">
              {error ?? (paused ? uiText("The browser is paused. Resume to keep browsing.") : replacing ? uiText(REPLACING_NOTICE) : uiText("Your computer is taking longer than usual to start. Keep waiting, or rebuild it."))}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1">
              {!paused && !error ? null : (
                <button type="button" className={button} disabled={changing} onClick={() => (paused ? void runAction("resume") : setRevision((current) => current + 1))}>
                  {paused ? <Play size={14} aria-hidden /> : <RotateCw size={14} aria-hidden />}
                  {paused ? uiText("Resume") : uiText("Reconnect")}
                </button>
              )}
              {paused || denied || imageUpdateRequired || (replacing && !error) ? null : (
                <RebuildComputer disabled={changing} assistantName={assistant} dialogClassName={adapter.dialogClassName} onRebuild={() => void runAction("rebuild")} />
              )}
            </div>
          </div>
        ) : null}
        {renderOverlay?.(slot)}
      </div>
      {renderChrome ? null : <footer className="flex shrink-0 items-center justify-center gap-2 border-t border-[var(--rd-hairline)] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        {control || agentPaused ? (
          <button type="button" className={`${footerButton} bg-[var(--rd-ink)] text-[var(--rd-on-ink)]`} disabled={changing || denied} onClick={() => void runAction("continue")}>
            {uiText("Hand back")}
          </button>
        ) : (
          <>
            {onStop || adapter.stopTask ? (
              <button
                type="button"
                className={`${footerButton} bg-[var(--rd-chip)] text-[var(--rd-text)]`}
                disabled={stopping || stopped || task?.status === "completed" || task?.status === "failed"}
                onClick={() => void stop()}
              >
                {stopping ? uiText("Stopping…") : uiText("Stop task")}
              </button>
            ) : null}
            <button
              type="button"
              className={`${footerButton} bg-[var(--rd-ink)] text-[var(--rd-on-ink)]`}
              disabled={changing || !connected || disableViewSwitch}
              onClick={() => setControl(true)}
            >
              {uiText("Take control")}
            </button>
          </>
        )}
      </footer>}
    </section>
  );
}

function BrowserFrame({ page, stream, accessory }: { page: ScreencastPage; stream: ScreencastViewer | null; accessory?: ReactNode }) {
  const browserTabs = useBrowserTabs(page, stream);
  const { tabs, tabsOn, activate, close } = browserTabs;
  const front = browserTabs.front ?? { id: "front", url: page.url, title: page.title };
  const shown = browserTabs.shown ?? page;
  const control = tabsOn && stream !== null && stream.control;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [front.id]);

  const moveFocus = (event: ReactKeyboardEvent, index: number) => {
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLElement>("[role=tab]")[(next + tabs.length) % tabs.length]?.focus();
  };

  const address = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const openedTab = useRef(false);
  const selectOnMouseUp = useRef(false);
  useEffect(() => {
    setDraft(null);
    if (openedTab.current) {
      openedTab.current = false;
      address.current?.focus();
    }
  }, [page.id]);
  const blank = tabTitle(shown) === uiText("New Tab");
  const secure = shown.url.startsWith("https://");

  return (
    <div className="shrink-0 bg-[var(--rd-bubble)]">
      <div className="flex items-end gap-1 px-2 pt-1.5 sm:px-4">
        <div ref={strip} role="tablist" aria-label={uiText("Browser tabs")} className="flex min-w-0 items-end gap-px overflow-x-auto [scrollbar-width:none]">
          {tabs.map((tab, index) => {
            const active = tab === front;
            const title = tabTitle(tab);
            const divider = index > 0 && !active && tabs[index - 1] !== front;
            return (
              <div
                key={tab.id}
                className={`group relative flex h-8 w-[15rem] min-w-[3.5rem] shrink items-center rounded-t-lg text-[12px] ${active ? "bg-[var(--rd-surface)] text-[var(--rd-text)]" : "text-[var(--rd-muted)] hover:bg-[var(--rd-chip)]/70"}`}
                onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
                onAuxClick={(event) => { if (event.button === 1 && tabsOn) { event.preventDefault(); close(tab.id); } }}
              >
                {divider ? <span className="absolute left-0 top-2 h-4 w-px -translate-x-px bg-[var(--rd-ring)] group-hover:opacity-0" aria-hidden /> : null}
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  disabled={!tabsOn}
                  title={tab.url ? `${title}\n${tab.url}` : title}
                  onClick={() => activate(tab.id)}
                  onKeyDown={(event) => moveFocus(event, index)}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-t-lg pl-3 pr-1 text-left disabled:cursor-default focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]"
                >
                  {active && page.loading ? <Loader2 size={14} aria-label={uiText("Loading")} className="shrink-0 animate-spin" /> : <Globe size={14} aria-hidden className="shrink-0" />}
                  <span className="truncate">{title}</span>
                </button>
                {tabsOn && tabs.length > 1 ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={uiText("Close {title}", { title })}
                    onClick={() => close(tab.id)}
                    className={`mr-1.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--rd-muted)] hover:bg-[var(--rd-bubble)] hover:text-[var(--rd-text)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)] ${active ? "" : "opacity-0 group-hover:opacity-100"}`}
                  >
                    <X size={12} aria-hidden />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {control && stream ? (
          <button
            type="button"
            aria-label={uiText("New tab")}
            title={uiText("New tab")}
            onClick={() => { openedTab.current = true; stream.newTab(); }}
            className={`${toolbarButton} mb-0.5`}
          >
            <Plus size={14} aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="flex items-center gap-1 border-b border-[var(--rd-hairline)] bg-[var(--rd-surface)] px-2 py-1.5 sm:px-4">
        <button type="button" aria-label={uiText("Back")} title={control ? uiText("Back") : uiText("Take control to browse")} disabled={!control || !page.back} onClick={() => stream?.history("back")} className={toolbarButton}>
          <ArrowLeft size={15} aria-hidden />
        </button>
        <button type="button" aria-label={uiText("Forward")} title={control ? uiText("Forward") : uiText("Take control to browse")} disabled={!control || !page.forward} onClick={() => stream?.history("forward")} className={toolbarButton}>
          <ArrowRight size={15} aria-hidden />
        </button>
        <button type="button" aria-label={uiText("Reload")} title={control ? uiText("Reload") : uiText("Take control to browse")} disabled={!control} onClick={() => stream?.history("reload")} className={toolbarButton}>
          <RotateCw size={14} aria-hidden />
        </button>
        <form
          className="ml-1 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-full bg-[var(--rd-chip)] px-3 text-[12px] text-[var(--rd-text)] focus-within:bg-[var(--rd-surface)] focus-within:shadow-[var(--rd-focus)]"
          onSubmit={(event) => {
            event.preventDefault();
            const url = addressFor(draft ?? "");
            if (!url || !stream) return;
            stream.navigate(url);
            setDraft(null);
            address.current?.blur();
            stream.focus();
          }}
        >
          {secure ? <Lock size={12} aria-hidden className="shrink-0 text-[var(--rd-muted)]" /> : <Globe size={12} aria-hidden className="shrink-0 text-[var(--rd-muted)]" />}
          {control ? (
            <input
              ref={address}
              aria-label={uiText("Address")}
              value={draft ?? (blank ? "" : shortAddress(shown.url))}
              placeholder={uiText("Search Google or type a URL")}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              onChange={(event) => setDraft(event.target.value)}
              onMouseDown={(event) => { selectOnMouseUp.current = document.activeElement !== event.currentTarget; }}
              onMouseUp={(event) => { if (selectOnMouseUp.current) { event.preventDefault(); selectOnMouseUp.current = false; } }}
              onFocus={(event) => {
                const field = event.target;
                setDraft(blank ? "" : shown.url);
                requestAnimationFrame(() => field.select());
              }}
              onBlur={() => setDraft(null)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setDraft(null);
                  event.currentTarget.blur();
                  stream?.focus();
                }
              }}
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[var(--rd-muted)]"
            />
          ) : (
            <span className="truncate" aria-label={uiText("Address")} title={shown.url}>{blank ? "" : shortAddress(shown.url)}</span>
          )}
        </form>
        {accessory}
        {/^https?:\/\//.test(shown.url) ? (
          <a href={shown.url} target="_blank" rel="noopener noreferrer" aria-label={uiText("Open this page in a new tab")} title={uiText("Open this page in a new tab")} className={toolbarButton}>
            <ExternalLink size={14} aria-hidden />
          </a>
        ) : null}
      </div>
    </div>
  );
}

type GlimpseState = "connecting" | "live" | "unavailable" | "denied";
type SharedGlimpse = {
  scopeKey: string;
  view: RemoteDesktopView;
  container: HTMLDivElement;
  state: GlimpseState;
  listeners: Set<(state: GlimpseState) => void>;
  users: number;
  close(): void;
  linger?: ReturnType<typeof setTimeout>;
};
const sharedGlimpses = new Map<string, SharedGlimpse>();

function watchGlimpse(adapter: RemoteDesktopHostAdapter, view: RemoteDesktopView): SharedGlimpse {
  const key = adapterFrameKey(adapter, view);
  const existing = sharedGlimpses.get(key);
  if (existing && existing.scopeKey === adapter.scopeKey) {
    clearTimeout(existing.linger);
    existing.users += 1;
    return existing;
  }
  if (existing) {
    sharedGlimpses.delete(key);
    existing.close();
  }
  const container = document.createElement("div");
  container.style.cssText = "position:absolute;inset:0";
  const shared: SharedGlimpse = { scopeKey: adapter.scopeKey, view, container, state: "connecting", listeners: new Set(), users: 1, close: () => {} };
  const set = (state: GlimpseState) => {
    shared.state = state;
    for (const listener of shared.listeners) listener(state);
    if ((state === "unavailable" || state === "denied") && sharedGlimpses.get(key) === shared) {
      sharedGlimpses.delete(key);
      shared.close();
    }
  };
  const unsubscribe = subscribeFrame(key, () => { if (viewFramesDenied(key)) set("denied"); });
  const disconnect = connectRemoteDesktopViewer(container, adapter, { view, control: false }, {
    paused: () => set("unavailable"),
    agentPaused: () => {},
    connected: () => set("live"),
    reconnecting: () => {
      if (adapter.organizationId && shared.state !== "denied") captureFrame(container, key);
      set("connecting");
    },
    failed: (_message, denied) => set(denied ? "denied" : "unavailable"),
  });
  shared.close = () => {
    unsubscribe();
    disconnect();
  };
  sharedGlimpses.set(key, shared);
  return shared;
}

function releaseGlimpse(adapter: RemoteDesktopHostAdapter, view: RemoteDesktopView, shared: SharedGlimpse) {
  const key = adapterFrameKey(adapter, view);
  shared.users -= 1;
  if (shared.users > 0) return;
  if (adapter.organizationId && shared.state === "live" && !viewFramesDenied(key)) captureFrame(shared.container, key);
  shared.linger = setTimeout(() => {
    if (sharedGlimpses.get(key) === shared) sharedGlimpses.delete(key);
    shared.close();
  }, GLIMPSE_LINGER_MS);
}

/** Small live streaming thumbnail of the cloud browser or computer embedded inside a chat card. */
export function LiveGlimpse({
  view,
  onOpen,
  previewOnly = false,
  taskId,
}: {
  view: RemoteDesktopView;
  onOpen?: () => void;
  previewOnly?: boolean;
  taskId?: string;
}) {
  const adapter = useOptionalRemoteDesktopHost();
  const key = adapter ? adapterFrameKey(adapter, view, taskId) : "";
  const previewEnabled = Boolean(adapter?.organizationId && adapter?.principalId);
  const [snapshot, setSnapshot] = useState(() => (previewEnabled ? lastFrame(key) : null));
  const screen = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<GlimpseState>("connecting");
  const [pictured, setPictured] = useState(false);
  useEffect(() => { if (state === "live") setPictured(true); }, [state]);
  const away = useAway(30_000);

  useLayoutEffect(() => {
    if (!adapter || !previewEnabled) return;
    const target = screen.current;
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      const blocked = viewFramesDenied(key);
      setSnapshot(!blocked ? lastFrame(key) : null);
      if (blocked) {
        clearInterval(timer);
        setState("denied");
        setPictured(false);
      }
    };
    read();
    const unsubscribe = subscribeFrame(key, read);
    if (target && !viewFramesDenied(key)) {
      timer = setInterval(() => {
        if (!viewFramesDenied(key)) captureFrame(target, key);
      }, 1_000);
    }
    return () => {
      unsubscribe();
      clearInterval(timer);
      if (target && !viewFramesDenied(key)) captureFrame(target, key);
    };
  }, [adapter, key, previewEnabled, state === "denied"]);

  useEffect(() => {
    const target = screen.current;
    if (!adapter || !target || away) return;
    const shared = watchGlimpse(adapter, view);
    target.append(shared.container);
    setState(shared.state);
    shared.listeners.add(setState);
    return () => {
      shared.listeners.delete(setState);
      if (shared.container.parentElement === target) shared.container.remove();
      releaseGlimpse(adapter, view, shared);
    };
  }, [adapter, view, away]);

  useEffect(() => {
    if (state !== "live" || !screen.current || !previewEnabled || viewFramesDenied(key)) return;
    captureFrame(screen.current, key);
    setSnapshot(lastFrame(key));
  }, [state, key, previewEnabled]);

  if (!adapter || !previewEnabled || state === "denied" || (state === "unavailable" && !snapshot)) return null;
  const assistant = adapter.assistantName ?? uiText("Agent");
  const label = uiText(view === "browser" ? "{name} is browsing" : "{name} is using its computer", { name: assistant });
  const className = `${pictured || state === "live" || snapshot ? "block" : "hidden"} rd-fade-in rd-glimpse relative mt-2 aspect-[16/10] w-full overflow-hidden rounded-[10px] bg-[#f5f6f7] text-left outline-none focus-visible:shadow-[var(--rd-focus)] enabled:cursor-pointer`;
  const picture = (
    <>
      {snapshot && state !== "live" ? <img src={snapshot} alt={uiText("Last browser frame")} className="absolute inset-0 h-full w-full object-contain object-top" /> : null}
      <div ref={screen} className="pointer-events-none absolute inset-0" aria-hidden />
      <span className="absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--rd-surface)]/90 px-2 py-0.5 text-[11px] font-medium text-[var(--rd-text)] shadow-[var(--rd-card-shadow)]">
        <span className={`size-1.5 rounded-full ${state === "live" ? "rd-presence-dot" : "bg-current"}`} aria-hidden />
        {state === "live" ? label : state === "unavailable" ? uiText("Last view · connection lost") : uiText("Last view · reconnecting")}
      </span>
    </>
  );
  return previewOnly ? (
    <div className={className} aria-label={label} data-remote-desktop-live-thumbnail="" {...(adapter.workbotCompat ? { "data-workbot-live-thumbnail": "" } : {})}>
      {picture}
    </div>
  ) : (
    <button type="button" onClick={onOpen} disabled={!onOpen} aria-label={uiText("{label}. Open the full view", { label })} className={className}>
      {picture}
    </button>
  );
}

/** Retained last frame thumbnail captured for a task or view (never opens a live connection). */
export function LastGlimpse({ view, taskId, large = false }: { view: RemoteDesktopView; taskId?: string; large?: boolean }) {
  const adapter = useOptionalRemoteDesktopHost();
  const key = adapter ? adapterFrameKey(adapter, view, taskId) : "";
  const previewEnabled = Boolean(adapter?.organizationId && adapter?.principalId);
  const [snapshot, setSnapshot] = useState(() => (previewEnabled ? lastFrame(key) : null));
  useLayoutEffect(() => {
    if (!previewEnabled) return;
    const read = () => setSnapshot(lastFrame(key));
    read();
    return subscribeFrame(key, read);
  }, [key, previewEnabled]);
  if (!adapter || !snapshot) return null;
  return (
    <img
      src={snapshot}
      alt={uiText(view === "browser" ? (taskId ? "Last browser view from this task" : "Last browser view") : taskId ? "Last computer view from this task" : "Last computer view")}
      className={`${large ? "aspect-[16/10] w-full rounded-[10px] object-contain" : "h-10 w-16 shrink-0 rounded-[8px] object-cover"} bg-[var(--rd-chip)] object-top`}
      data-remote-desktop-last-frame=""
      {...(adapter.workbotCompat ? { "data-workbot-last-frame": "" } : {})}
    />
  );
}

/** Inline Workbot-style browser or computer activity card for transcripts, with live/last glimpse and Open preview button. */
export function RemoteBrowserCard({
  view,
  task,
  summary,
  pages,
  watchable = true,
  onOpen,
}: {
  view: RemoteDesktopView;
  task: RemoteDesktopTask;
  summary?: string;
  pages?: ReadonlyArray<{ id: string; url: string; title: string }>;
  watchable?: boolean;
  onOpen?: () => void;
}) {
  const working = task.status === "working";
  const statusText = task.status === "working" ? uiText("Working") : task.status === "failed" ? uiText("Failed") : uiText("Completed");
  const detail = summary || task.title;
  return (
    <section
      className="w-full max-w-[480px] rounded-xl bg-[var(--rd-surface)] p-2.5 shadow-[0_0_0_1px_var(--rd-ring)]"
      aria-label={view === "browser" ? uiText("Browser activity") : uiText("Computer activity")}
      data-remote-browser-card={task.status}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden={!watchable || working}
          className={`relative grid h-10 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--rd-chip)] ${
            task.status === "completed" ? "text-[var(--rd-browser-success)]" : task.status === "failed" ? "text-[var(--rd-danger)]" : "text-[var(--rd-browser-working)]"
          }`}
        >
          {view === "browser" ? <Globe size={18} strokeWidth={1.7} aria-hidden /> : <Monitor size={18} strokeWidth={1.7} aria-hidden />}
          {watchable && !working ? <span className="absolute inset-0 grid"><LastGlimpse view={view} taskId={task.id} /></span> : null}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium leading-[18px] text-[var(--rd-text)]">{view === "browser" ? uiText("Browser") : uiText("Computer")}</h3>
          <p className="truncate text-[12px] leading-4 text-[var(--rd-muted)]" role="status">{statusText} · {detail}</p>
        </div>
        <button
          type="button"
          onClick={onOpen}
          disabled={!watchable || !onOpen}
          className="flex h-8 shrink-0 items-center rounded-full bg-[var(--rd-surface)] px-3 text-[12px] font-medium text-[var(--rd-text)] shadow-[0_0_0_1px_var(--rd-ring)] transition-colors duration-150 hover:bg-[var(--rd-chip)] disabled:opacity-50 focus-visible:outline-none focus-visible:shadow-[var(--rd-focus)]"
        >
          {uiText("Open preview")}
        </button>
      </div>
      {task.reason ? <p className="px-0.5 pt-2 text-[12px] leading-4 text-[var(--rd-danger)]">{task.reason}</p> : null}
      {pages && pages.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-0.5 pt-2">
          {pages.slice(-4).map((page) => (
            <a
              key={page.id}
              href={page.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-[200px] items-center gap-1 rounded-full bg-[var(--rd-chip)] px-2 py-0.5 text-[11px] text-[var(--rd-muted)] hover:text-[var(--rd-text)]"
            >
              <Globe size={11} aria-hidden className="shrink-0" />
              <span className="truncate">{page.title}</span>
            </a>
          ))}
        </div>
      ) : null}
      {watchable && working ? <LiveGlimpse view={view} taskId={task.id} previewOnly /> : null}
      {!watchable ? <p className="px-0.5 pt-2 text-[12px] leading-4 text-[var(--rd-muted)]">{uiText("Browser access is off for your organization.")}</p> : null}
    </section>
  );
}

function firstFrame(layer: HTMLElement, limit = 5_000) {
  const started = performance.now();
  return new Promise<void>((resolve) => {
    const check = () => {
      const canvas = layer.querySelector("canvas");
      const alpha = canvas && canvas.width > 0 && canvas.height > 0
        ? (canvas.getContext("2d")?.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3] ?? 0)
        : 0;
      if (alpha > 0 || !layer.isConnected || performance.now() - started > limit) resolve();
      else setTimeout(check, 50);
    };
    check();
  });
}

function useAway(delay: number) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") timer = setTimeout(() => setAway(true), delay);
      else setAway(false);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [delay]);
  return away;
}

function RebuildComputer({
  disabled,
  assistantName,
  dialogClassName,
  onRebuild,
}: {
  disabled: boolean;
  assistantName: string;
  dialogClassName?: string;
  onRebuild(): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Trigger className={button} disabled={disabled}>
        <Wrench size={14} aria-hidden />
        {uiText("Rebuild computer")}
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={`${dialogClassName ?? ""} fixed inset-0 z-50 bg-[var(--rd-ink)]/20`} />
        <AlertDialog.Popup className={`${dialogClassName ?? ""} fixed left-1/2 top-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-[var(--rd-surface)] p-5 text-[var(--rd-text)] shadow-[var(--rd-panel-shadow)] outline-none`}>
          <AlertDialog.Title className="text-[15px] font-semibold">{uiText("Rebuild your computer?")}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[13px] text-[var(--rd-muted)]">
            {uiText("{name} replaces this computer with a fresh one. Its open apps, browser tabs and files are erased. Your chat and saved files are kept.", { name: assistantName })}
          </AlertDialog.Description>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Close className={button}>{uiText("Cancel")}</AlertDialog.Close>
            <button type="button" className={button} onClick={() => { setOpen(false); onRebuild(); }}>
              {uiText("Rebuild")}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function BrowserLoading({ toolbar }: { toolbar: boolean }) {
  return (
    <div aria-hidden data-remote-desktop-loading="" className="pointer-events-none absolute inset-0 flex flex-col bg-[var(--rd-surface)]">
      {toolbar ? (
        <div data-remote-desktop-loading-chrome="" className="shrink-0 bg-[var(--rd-bubble)] px-3 pt-2">
          <div className="h-7 w-40 rounded-t-lg bg-[var(--rd-surface)]" />
          <div className="-mx-3 flex h-10 items-center gap-3 border-b border-[var(--rd-hairline)] bg-[var(--rd-surface)] px-3">
            <div className="size-4 rounded-full bg-[var(--rd-chip)]" />
            <div className="size-4 rounded-full bg-[var(--rd-chip)]" />
            <div className="h-6 flex-1 rounded-full bg-[var(--rd-chip)]" />
          </div>
        </div>
      ) : null}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-6 sm:p-10">
        <div className="h-5 w-1/3 rounded bg-[var(--rd-chip)]" />
        <div className="h-3 w-4/5 rounded bg-[var(--rd-chip)]" />
        <div className="h-3 w-2/3 rounded bg-[var(--rd-chip)]" />
        <div className="mt-3 aspect-video rounded-lg bg-[var(--rd-chip)]" />
        <div className="h-3 w-3/4 rounded bg-[var(--rd-chip)]" />
      </div>
    </div>
  );
}
