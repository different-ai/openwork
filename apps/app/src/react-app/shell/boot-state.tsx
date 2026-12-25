/** @jsxImportSource react */
import {
  createContext,
  useCallback,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { failStartup, markStartupStep } from "../../app/lib/startup-diagnostics";
import { isDesktopRuntime } from "../../app/utils";
import { captureAnalyticsEvent, captureOnboardingEvent } from "../../app/lib/analytics";
import { t } from "@/i18n";

export type StartupFailureReason =
  | "bootstrap_failed"
  | "migration_failed"
  | "server_settings_failed"
  | "workspace_bootstrap_failed"
  | "runtime_bootstrap_failed"
  | "server_start_failed"
  | "engine_start_failed"
  | "workspace_activation_failed"
  | "unknown";

let launchOutcomeReported = false;
const STARTUP_OUTCOME_KEY = "openwork.analytics.startupOutcome";

function claimLaunchOutcome(): boolean {
  if (launchOutcomeReported) return false;
  launchOutcomeReported = true;
  try {
    if (window.sessionStorage.getItem(STARTUP_OUTCOME_KEY)) return false;
    window.sessionStorage.setItem(STARTUP_OUTCOME_KEY, "1");
  } catch { }
  return true;
}

export type BootPhaseId =
  | "idle"
  | "bootstrapping-workspaces"
  | "starting-openwork-server"
  | "starting-engine"
  | "activating-workspace"
  | "ready"
  | "error";

export type BootStateSnapshot = {
  phase: BootPhaseId;
  message: string;
  detail: string | null;
  startedAt: number | null;
  completedAt: number | null;
  error: string | null;
};

type BootStateContextValue = BootStateSnapshot & {
  routeReady: boolean;
  startupComposerMounted: boolean;
  setStartupComposerMounted: (mounted: boolean) => void;
  setPhase: (phase: BootPhaseId, detail?: string | null) => void;
  setError: (message: string | null, reason?: StartupFailureReason) => void;
  markReady: () => void;
  markRouteReady: () => void;
};

const DEFAULT_STATE: BootStateSnapshot = {
  phase: "idle",
  message: "",
  detail: null,
  startedAt: null,
  completedAt: null,
  error: null,
};

const PHASE_MESSAGES: Record<BootPhaseId, string> = {
  idle: "",
  get "bootstrapping-workspaces"() { return t("shell.loading_your_workspaces"); },
  get "starting-openwork-server"() { return t("shell.starting_the_openwork_server"); },
  get "starting-engine"() { return t("session.preparing_workspace"); },
  get "activating-workspace"() { return t("shell.activating_your_workspace"); },
  get ready() { return t("connect.row_chip_ready"); },
  get error() { return t("common.something_went_wrong"); },
};

const BootStateContext = createContext<BootStateContextValue | null>(null);

export function bootOverlayCanHide(phase: BootPhaseId, routeReady: boolean): boolean {
  return routeReady && (phase === "ready" || phase === "idle");
}

export function BootStateProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<BootStateSnapshot>(DEFAULT_STATE);
  const [routeReady, setRouteReady] = useState(false);
  const [startupComposerMounted, setStartupComposerMounted] = useState(false);
  const startedAtRef = useRef<number | null>(null);
  const reportedPhase = useRef<BootPhaseId>("idle");
  const recordPhase = useCallback((phase: BootPhaseId, reason: StartupFailureReason = "unknown") => {
    if (reportedPhase.current === phase) return;
    reportedPhase.current = phase;
    if (phase !== "ready" && phase !== "error") return;
    const failure = { failure_reason: reason, responsible: reason === "unknown" ? "unknown" : "openwork" };
    if (isDesktopRuntime() && claimLaunchOutcome()) {
      if (phase === "ready") captureAnalyticsEvent("startup_ready");
      else captureAnalyticsEvent("startup_failed", { reason, ...failure });
    }
    if (phase === "ready") captureOnboardingEvent("onboarding_startup_ready");
    else captureOnboardingEvent("onboarding_startup_failed", { reason: "startup_failed", ...failure });
  }, []);

  const setPhase = useCallback((phase: BootPhaseId, detail?: string | null) => {
    recordPhase(phase);
    setSnapshot((current) => {
      const nextStartedAt =
        current.phase === "idle" && phase !== "idle"
          ? (startedAtRef.current = Date.now())
          : (startedAtRef.current ?? current.startedAt);
      return {
        ...current,
        phase,
        message: PHASE_MESSAGES[phase] ?? current.message,
        detail: detail ?? null,
        startedAt: nextStartedAt,
        completedAt: phase === "ready" ? Date.now() : null,
        error: phase === "error" ? current.error : null,
      };
    });
  }, [recordPhase]);

  const setError = useCallback((message: string | null, reason?: StartupFailureReason) => {
    if (message) {
      failStartup("engine", "engine_failed");
      recordPhase("error", reason);
    }
    setSnapshot((current) => ({
      ...current,
      error: message,
      phase: message ? "error" : current.phase,
      message: message ? PHASE_MESSAGES.error : current.message,
    }));
  }, [recordPhase]);

  const markReady = useCallback(() => {
    markStartupStep("engine");
    recordPhase("ready");
    setSnapshot((current) => ({
      ...current,
      phase: "ready",
      message: PHASE_MESSAGES.ready,
      detail: null,
      completedAt: Date.now(),
      error: null,
    }));
  }, [recordPhase]);

  const markRouteReady = useCallback(() => {
    setRouteReady(true);
  }, []);

  const value = useMemo<BootStateContextValue>(
    () => ({ ...snapshot, routeReady, startupComposerMounted, setStartupComposerMounted, setPhase, setError, markReady, markRouteReady }),
    [markReady, markRouteReady, routeReady, setError, setPhase, snapshot, startupComposerMounted],
  );

  return <BootStateContext.Provider value={value}>{children}</BootStateContext.Provider>;
}

export function useBootState(): BootStateContextValue {
  const value = use(BootStateContext);
  if (!value) {
    throw new Error("useBootState must be used inside <BootStateProvider>");
  }
  return value;
}

export function useStartupComposer(eligible: boolean) {
  const { phase, routeReady, startupComposerMounted, setStartupComposerMounted } = useBootState();
  const attach = useCallback((node: HTMLDivElement | null) => {
    const editor = node?.querySelector<HTMLElement>('[data-composer-editor][contenteditable="true"]');
    if (!editor) return;
    setStartupComposerMounted(true);
    if (document.activeElement === document.body && !document.querySelector('[role="dialog"], dialog[open]')) {
      editor.focus({ preventScroll: true });
    }
    return () => setStartupComposerMounted(false);
  }, [setStartupComposerMounted]);
  const waiting = phase === "starting-engine" || (phase === "ready" && !routeReady)
    || (phase === "error" && startupComposerMounted);
  return eligible && waiting ? attach : undefined;
}

export function useBootOverlayVisible(): boolean {
  const { phase, routeReady } = useBootState();
  const canHide = bootOverlayCanHide(phase, routeReady);
  const [visible, setVisible] = useState(!canHide);

  useEffect(() => {
    if (canHide) {
      const handle = window.setTimeout(() => setVisible(false), 160);
      return () => window.clearTimeout(handle);
    }
    setVisible(true);
    return undefined;
  }, [canHide]);

  return visible;
}
