/** @jsxImportSource react */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { UpdatePolicyReadError } from "@openwork/types/desktop-ipc";
import type { UpdateAttempt, UpdateCheckResult, UpdateTrigger } from "@openwork/product-analytics";
import type { DenDesktopConfig } from "../../../../app/lib/den";
import {
  compareVersions,
  isAlphaChannelAllowedByDesktopConfig,
  isAlphaUpdateAllowed,
  isUpdateAllowed,
  isUpdateAllowedByDesktopConfig,
  resolveAutomaticStableDesktopUpdate,
  resolveDesktopUpdateChannel,
  resolveFreshStableDesktopUpdate,
} from "../../../../app/lib/version-gate";
import type { ReleaseChannel } from "../../../../app/types";
import { isElectronRuntime, safeStringify } from "../../../../app/utils";
import { t } from "../../../../i18n";
import { useUpdateCheckRequestStore } from "./update-check-request";
import { updateAnalytics } from "../../../../app/lib/analytics";

export type SettingsUpdateStatus = {
  state: "idle" | "checking" | "available" | "blocked" | "unsupported" | "downloading" | "ready" | "error";
  lastCheckedAt?: number | null;
  version?: string;
  date?: string;
  notes?: string;
  totalBytes?: number | null;
  downloadedBytes?: number;
  message?: string;
  failedAction?: "check" | "download" | "install";
  checkingForNewer?: boolean;
  checkError?: string;
  checkCooldownUntil?: number;
  newest?: boolean;
  candidate?: {
    version: string;
    totalBytes: number | null;
    date?: string;
    notes?: string;
    channel: ReleaseChannel;
  };
} | null;

type ElectronUpdaterBridge = NonNullable<Window["__OPENWORK_ELECTRON__"]>["updater"] & {
  onDownloadProgress?: (callback: (data: { transferred: number; total: number; percent: number; bytesPerSecond: number }) => void) => (() => void);
};

declare global {
  interface Window {
    __openworkUpdaterEvalBridge?: ElectronUpdaterBridge;
  }
}

type UseElectronUpdaterStateOptions = {
  releaseChannel: ReleaseChannel;
  onReleaseChannelChange: (next: ReleaseChannel) => void;
  updateAutoCheck: boolean;
  updateAutoDownload: boolean;
  allowedVersionsKnown: boolean;
  desktopConfig: DenDesktopConfig | null | undefined;
  refreshDesktopConfig: () => Promise<DenDesktopConfig>;
  setError: (message: string | null) => void;
};

export type ElectronUpdaterEnvState = {
  appVersion: string | null;
  updateEnv: { deferredInstall?: UpdatePolicyReadError | "interrupted"; policyReadError?: UpdatePolicyReadError; supported?: boolean; managed?: boolean; pending?: boolean; policySource?: "device" | "den" | null; reason?: string | null } | null;
};

export const ELECTRON_UPDATER_UNSUPPORTED_REASON = "Electron updater bridge is unavailable.";

export function unsupportedElectronUpdaterEnvState(): ElectronUpdaterEnvState {
  return {
    appVersion: null,
    updateEnv: { supported: false, reason: ELECTRON_UPDATER_UNSUPPORTED_REASON },
  };
}

export function shouldScheduleElectronUpdateAutoCheck(input: {
  updateAutoCheck: boolean;
  updateEnv: ElectronUpdaterEnvState["updateEnv"];
  autoCheckKey: string | null;
  nextAutoCheckKey: string;
}) {
  return input.updateAutoCheck &&
    input.updateEnv?.supported !== false &&
    input.autoCheckKey !== input.nextAutoCheckKey;
}

export function resolveCheckedUpdateState(input: {
  available: boolean;
  allowed: boolean;
  unsupportedOs?: boolean;
}): "idle" | "available" | "blocked" | "unsupported" {
  if (input.unsupportedOs) return "unsupported";
  if (!input.available) return "idle";
  return input.allowed ? "available" : "blocked";
}

type ElectronUpdaterEnvAction =
  | { type: "app-version"; appVersion: string | null }
  | { type: "channel-state"; appVersion: string | null; managed: boolean; deferredInstall?: UpdatePolicyReadError | "interrupted"; policyReadError?: UpdatePolicyReadError; pending?: boolean; policySource?: "device" | "den" | null; reason: string | null }
  | { type: "policy-blocked"; pending: boolean; policyReadError?: UpdatePolicyReadError; policySource?: "device" | "den" | null }
  | { type: "unsupported"; reason: string };

function electronUpdaterEnvReducer(
  state: ElectronUpdaterEnvState,
  action: ElectronUpdaterEnvAction,
): ElectronUpdaterEnvState {
  switch (action.type) {
    case "app-version":
      return { ...state, appVersion: action.appVersion };
    case "channel-state":
      if (action.managed || action.pending || action.policyReadError) {
        return {
          appVersion: action.appVersion,
          updateEnv: { supported: false, managed: action.managed, policyReadError: action.policyReadError, pending: action.pending, policySource: action.policySource, reason: action.reason },
        };
      }
      return {
        appVersion: action.appVersion,
        updateEnv: action.deferredInstall ? { deferredInstall: action.deferredInstall }
          : state.updateEnv?.managed || state.updateEnv?.pending || state.updateEnv?.policyReadError ? null : state.updateEnv,
      };
    case "policy-blocked":
      return {
        ...state,
        updateEnv: { ...state.updateEnv, supported: false, managed: !action.pending && !action.policyReadError, policyReadError: action.policyReadError, pending: action.pending,
          policySource: action.policySource ?? state.updateEnv?.policySource,
          reason: action.pending || action.policyReadError ? null : t("settings.updates_managed_by_it") },
      };
    case "unsupported":
      return {
        ...state,
        updateEnv: { supported: false, reason: action.reason },
      };
  }
}

function electronUpdaterBridge(): ElectronUpdaterBridge | null {
  if (typeof window === "undefined") return null;
  if (import.meta.env.DEV && window.__openworkUpdaterEvalBridge) {
    return window.__openworkUpdaterEvalBridge;
  }
  return window.__OPENWORK_ELECTRON__?.updater ?? null;
}

function describeError(error: unknown) {
  if (error instanceof Error) return error.message;
  const serialized = safeStringify(error);
  return serialized && serialized !== "{}" ? serialized : String(error);
}

function releaseNotesToText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && "note" in entry) {
          const note = String((entry as { note?: unknown }).note ?? "");
          return note ? [note] : [];
        }
        return [];
      })
      .join("\n\n") || undefined;
  }
  return undefined;
}

function updateProgress(event: unknown): { downloaded?: number; total?: number } | null {
  if (!event || typeof event !== "object") return null;
  const data = event as { data?: unknown };
  if (!data.data || typeof data.data !== "object") return null;
  const payload = data.data as { chunkLength?: unknown; contentLength?: unknown };
  return {
    downloaded: typeof payload.chunkLength === "number" ? payload.chunkLength : undefined,
    total: typeof payload.contentLength === "number" ? payload.contentLength : undefined,
  };
}

export function useElectronUpdaterState(options: UseElectronUpdaterStateOptions) {
  const {
    releaseChannel,
    onReleaseChannelChange,
    updateAutoCheck,
    updateAutoDownload,
    allowedVersionsKnown,
    desktopConfig,
    refreshDesktopConfig,
    setError,
  } = options;
  const [updateStatus, setUpdateStatus] = useState<SettingsUpdateStatus>(null);
  const [restartPending, setRestartPending] = useState(false);
  const restartInFlight = useRef(false);
  const [envState, dispatchEnvState] = useReducer(electronUpdaterEnvReducer, {
    appVersion: null,
    updateEnv: isElectronRuntime()
      ? null
      : { supported: false, reason: ELECTRON_UPDATER_UNSUPPORTED_REASON },
  });
  const { appVersion, updateEnv } = envState;
  const updateStatusRef = useRef(updateStatus);
  updateStatusRef.current = updateStatus;
  const lastAutoCheckAtRef = useRef(0);
  const autoCheckInFlightRef = useRef(false);
  const autoCheckKeyRef = useRef<string | null>(null);
  const checkRequestRef = useRef(0);
  const readyCheckInFlightRef = useRef<number | null>(null);
  const readyCheckCooldownRef = useRef(0);
  const stagedUpdateRevisionRef = useRef(0);
  const releaseChannelRequestRef = useRef(0);
  const availableReleaseChannelRef = useRef<ReleaseChannel | null>(null);
  const downloadedReleaseChannelRef = useRef<ReleaseChannel | null>(null);
  const desktopConfigRef = useRef(desktopConfig);
  desktopConfigRef.current = desktopConfig;
  const updatesManagedRef = useRef(false);
  updatesManagedRef.current = updateEnv?.managed === true || updateEnv?.pending === true || Boolean(updateEnv?.policyReadError);
  const policyReadFailedRef = useRef(false);
  const retryPolicyRef = useRef<(() => void) | null>(null);
  const policyReleaseChannel = resolveDesktopUpdateChannel(
    releaseChannel,
    desktopConfig,
  );

  const applyManagedUpdates = useCallback((policy?: { policyReadError?: UpdatePolicyReadError; pending?: boolean; reason?: string | null; policySource?: "device" | "den" | null }) => {
    if (policy?.policyReadError) {
      policyReadFailedRef.current = true;
      if (policy.policyReadError === "timeout") retryPolicyRef.current?.();
      if (updateStatusRef.current?.state !== "ready") setUpdateStatus(null);
      dispatchEnvState({ type: "policy-blocked", policyReadError: policy.policyReadError, pending: false, policySource: null });
      return;
    }
    stagedUpdateRevisionRef.current += 1;
    checkRequestRef.current += 1;
    readyCheckInFlightRef.current = null;
    readyCheckCooldownRef.current = 0;
    availableReleaseChannelRef.current = null;
    downloadedReleaseChannelRef.current = null;
    updateStatusRef.current = null;
    setUpdateStatus(null);
    dispatchEnvState({ type: "policy-blocked", pending: policy?.pending === true || policy?.reason === "policy-pending", policySource: policy?.policySource });
  }, []);

  const resolvePolicyReleaseChannel = useCallback(
    async (channel: ReleaseChannel) => {
      if (
        channel !== "alpha" ||
        !isAlphaChannelAllowedByDesktopConfig(desktopConfig)
      ) {
        return {
          channel: resolveDesktopUpdateChannel(channel, desktopConfig),
          desktopConfig,
        };
      }

      const freshDesktopConfig = await refreshDesktopConfig();
      return {
        channel: resolveDesktopUpdateChannel(channel, freshDesktopConfig),
        desktopConfig: freshDesktopConfig,
      };
    },
    [desktopConfig, refreshDesktopConfig],
  );

  useEffect(() => {
    if (policyReleaseChannel !== releaseChannel) {
      onReleaseChannelChange(policyReleaseChannel);
    }
    if (isAlphaChannelAllowedByDesktopConfig(desktopConfig)) return;
    if (
      availableReleaseChannelRef.current === "alpha" ||
      downloadedReleaseChannelRef.current === "alpha"
    ) {
      availableReleaseChannelRef.current = null;
      downloadedReleaseChannelRef.current = null;
      setUpdateStatus(null);
    }
  }, [
    desktopConfig,
    onReleaseChannelChange,
    policyReleaseChannel,
    releaseChannel,
  ]);

  useEffect(() => {
    if (!isElectronRuntime()) {
      dispatchEnvState({ type: "unsupported", reason: ELECTRON_UPDATER_UNSUPPORTED_REASON });
      return;
    }
    const bridge = electronUpdaterBridge();
    if (!bridge?.getChannel) {
      dispatchEnvState({ type: "unsupported", reason: ELECTRON_UPDATER_UNSUPPORTED_REASON });
      return;
    }
    let cancelled = false;
    let retryTimer: number | undefined;
    let retryUsed = false;
    let inFlight = false;
    const refreshChannel = () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      void bridge
        .getChannel?.()
        .then(async (state) => {
          if (cancelled) return;
          updateAnalytics.observePolicyRead(state);
          if (state.policyReadError) {
            dispatchEnvState({ type: "app-version", appVersion: state.currentVersion ?? null });
            applyManagedUpdates(state);
            return;
          }
          retryUsed = false;
          if (state.managed || state.pending) {
            dispatchEnvState({
              type: "channel-state",
              appVersion: state.currentVersion ?? null,
              managed: state.managed === true,
              pending: state.pending,
              policySource: state.policySource,
              reason: state.managed ? t("settings.updates_managed_by_it") : null,
            });
            stagedUpdateRevisionRef.current += 1;
            checkRequestRef.current += 1;
            readyCheckInFlightRef.current = null;
            readyCheckCooldownRef.current = 0;
            availableReleaseChannelRef.current = null;
            downloadedReleaseChannelRef.current = null;
            updateStatusRef.current = null;
            setUpdateStatus(null);
            return;
          }
          if (policyReadFailedRef.current) {
            policyReadFailedRef.current = false;
            autoCheckKeyRef.current = null;
            if (state.stagedVersion && state.channel === policyReleaseChannel) {
              downloadedReleaseChannelRef.current = state.channel;
              setUpdateStatus({ state: "ready", version: state.stagedVersion });
            } else {
              downloadedReleaseChannelRef.current = null;
              setUpdateStatus(null);
            }
          }
          dispatchEnvState({
            type: "channel-state",
            appVersion: state.currentVersion ?? null,
            managed: false,
            deferredInstall: state.deferredInstall,
            reason: null,
          });
          if (state.channel && state.channel !== policyReleaseChannel && bridge.setChannel) {
            const nextState = await bridge.setChannel(policyReleaseChannel);
            if (cancelled) return;
            if (nextState.policyReadError) { applyManagedUpdates(nextState); return; }
            if (nextState.managed || nextState.pending) {
              dispatchEnvState({
                type: "channel-state",
                appVersion: nextState.currentVersion ?? null,
                managed: nextState.managed === true,
                pending: nextState.pending,
                policySource: nextState.policySource,
                reason: nextState.managed ? t("settings.updates_managed_by_it") : null,
              });
              stagedUpdateRevisionRef.current += 1;
              checkRequestRef.current += 1;
              readyCheckInFlightRef.current = null;
              readyCheckCooldownRef.current = 0;
              availableReleaseChannelRef.current = null;
              downloadedReleaseChannelRef.current = null;
              updateStatusRef.current = null;
              setUpdateStatus(null);
              return;
            }
            dispatchEnvState({ type: "app-version", appVersion: nextState.currentVersion ?? null });
            if (nextState.channel && nextState.channel !== policyReleaseChannel) {
              onReleaseChannelChange(nextState.channel);
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            dispatchEnvState({ type: "unsupported", reason: ELECTRON_UPDATER_UNSUPPORTED_REASON });
          }
        }).finally(() => { inFlight = false; });
    };
    retryPolicyRef.current = () => {
      if (retryUsed || cancelled) return;
      retryUsed = true;
      retryTimer = window.setTimeout(refreshChannel, 1_000);
    };
    refreshChannel();
    const timer = window.setInterval(refreshChannel, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(retryTimer);
      retryPolicyRef.current = null;
    };
  }, [applyManagedUpdates, desktopConfig?.desktopUpdatePolicy?.mode, onReleaseChannelChange, policyReleaseChannel]);

  const downloadUpdate = useCallback(async (channelOverride?: ReleaseChannel, trigger: UpdateTrigger = "manual", offeredVersion?: string | null) => {
    if (updatesManagedRef.current) return;
    const status = updateStatusRef.current;
    if (!channelOverride && (status?.state === "downloading" || (status?.state === "ready" && readyCheckInFlightRef.current === checkRequestRef.current))) return;
    const candidate = !channelOverride && status?.state === "ready" ? status.candidate : undefined;
    const attempt = updateAnalytics.attempt(trigger);
    const downloadTarget = offeredVersion ?? candidate?.version ?? (status?.state === "available" ? status.version : undefined);
    if (candidate) {
      stagedUpdateRevisionRef.current += 1;
      checkRequestRef.current += 1;
      downloadedReleaseChannelRef.current = null;
      availableReleaseChannelRef.current = candidate.channel;
      const nextStatus: SettingsUpdateStatus = {
        state: "downloading",
        version: candidate.version,
        totalBytes: candidate.totalBytes,
        date: candidate.date,
        notes: candidate.notes,
        downloadedBytes: 0,
      };
      updateStatusRef.current = nextStatus;
      setUpdateStatus(nextStatus);
    }
    const releaseChannelRequestId = releaseChannelRequestRef.current;
    const isCurrentReleaseChannel = () =>
      releaseChannelRequestRef.current === releaseChannelRequestId;
    const bridge = electronUpdaterBridge();
    if (!bridge?.download) {
      const message = "Electron updater downloads are available only in the Electron desktop app.";
      updateAnalytics.failed(appVersion, "download", attempt, undefined, { target: downloadTarget, reason: "bridge_unavailable", responsible: "openwork" });
      setUpdateStatus({ state: "error", message, failedAction: "download" });
      setError(message);
      return;
    }

    const requestedReleaseChannel =
      channelOverride ??
      availableReleaseChannelRef.current ??
      releaseChannel;
    const releaseChannelResolution = await resolvePolicyReleaseChannel(
      requestedReleaseChannel,
    ).catch((error: unknown) => {
      if (isCurrentReleaseChannel()) {
        const message = describeError(error);
        updateAnalytics.failed(appVersion, "download", attempt, undefined, { target: downloadTarget });
        setUpdateStatus({
          state: "error",
          message,
          failedAction: "download",
        });
        setError(message);
      }
      return null;
    });
    if (!releaseChannelResolution || !isCurrentReleaseChannel()) return;
    if (releaseChannelResolution.channel !== requestedReleaseChannel) {
      updateAnalytics.failed(appVersion, "download", attempt, undefined, { target: downloadTarget, reason: "policy_blocked", responsible: "user_account" });
      onReleaseChannelChange(releaseChannelResolution.channel);
      await bridge.setChannel?.(releaseChannelResolution.channel);
      if (!isCurrentReleaseChannel()) return;
      availableReleaseChannelRef.current = null;
      downloadedReleaseChannelRef.current = null;
      setUpdateStatus(null);
      return;
    }

    let unsubProgress: (() => void) | null = null;
    if (bridge.onDownloadProgress) {
      unsubProgress = bridge.onDownloadProgress((data) => {
        if (!isCurrentReleaseChannel()) return;
        setUpdateStatus((current) => ({
          ...(current ?? {}),
          state: "downloading",
          downloadedBytes: data.transferred ?? 0,
          totalBytes: data.total ?? current?.totalBytes ?? null,
        }));
      });
    }

    if (!isCurrentReleaseChannel()) return;
    setUpdateStatus((current) => ({
      ...(current ?? {}),
      state: "downloading",
      downloadedBytes: current?.downloadedBytes ?? 0,
      totalBytes: current?.totalBytes ?? null,
    }));
    try {
      updateAnalytics.downloadStarted(appVersion, attempt, downloadTarget);
      const result = await bridge.download();
      if (result?.ok) updateAnalytics.staged(appVersion, attempt, result, downloadTarget);
      else updateAnalytics.failed(appVersion, "download", attempt, result);
      if (!isCurrentReleaseChannel()) return;
      if (result?.policyReadError || result?.managed || result?.pending || result?.reason === "managed" || result?.reason === "policy-pending") {
        applyManagedUpdates(result);
        return;
      }
      if (!result?.ok) {
        if (result?.unsupportedOs) {
          availableReleaseChannelRef.current = null;
          downloadedReleaseChannelRef.current = null;
          setUpdateStatus({
            state: "unsupported",
            lastCheckedAt: Date.now(),
            message: t("settings.update_unsupported_os"),
          });
          return;
        }
        const message = result?.reason ?? "Update download failed.";
        setUpdateStatus({
          state: "error",
          message,
          failedAction: "download",
        });
        setError(message);
        return;
      }
      if (
        releaseChannelResolution.channel === "alpha" &&
        !isAlphaChannelAllowedByDesktopConfig(desktopConfigRef.current)
      ) {
        onReleaseChannelChange("stable");
        await bridge.setChannel?.("stable");
        availableReleaseChannelRef.current = null;
        downloadedReleaseChannelRef.current = null;
        setUpdateStatus(null);
        return;
      }
      availableReleaseChannelRef.current = null;
      downloadedReleaseChannelRef.current = releaseChannelResolution.channel;
      if (updateStatusRef.current) updateStatusRef.current = { ...updateStatusRef.current, state: "ready" };
      setUpdateStatus((current) => ({
        ...(current ?? {}),
        state: "ready",
      }));
    } catch (error) {
      updateAnalytics.failed(appVersion, "download", attempt);
      if (!isCurrentReleaseChannel()) return;
      const message = describeError(error);
      setUpdateStatus({
        state: "error",
        message,
        failedAction: "download",
      });
      setError(message);
    } finally {
      unsubProgress?.();
    }
  }, [
    appVersion,
    applyManagedUpdates,
    onReleaseChannelChange,
    releaseChannel,
    resolvePolicyReleaseChannel,
    setError,
  ]);

  const runCheckForUpdates = useCallback(async (
    channelOverride?: ReleaseChannel,
    manual = false,
    suppressAutoDownload = false,
    trigger: UpdateTrigger = "manual",
  ) => {
    if (!isElectronRuntime() || updatesManagedRef.current) return;
    const attempt = updateAnalytics.attempt(trigger);
    let targetVersion: string | undefined;
    let discoveredVersion: string | null | undefined;
    let currentVersion = appVersion;
    let reported = false;
    const finish = (result: UpdateCheckResult, target?: string | null) => {
      reported = true;
      updateAnalytics.checked(currentVersion, attempt, result, target);
    };
    const requestId = checkRequestRef.current + 1;
    checkRequestRef.current = requestId;
    const isCurrentRequest = () => checkRequestRef.current === requestId;
    const requestedReleaseChannel = channelOverride ?? releaseChannel;
    const bridge = electronUpdaterBridge();
    if (!bridge?.check) {
      const message = "Electron update checks are available only in the Electron desktop app.";
      updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "bridge_unavailable", responsible: "openwork" });
      setUpdateStatus({ state: "error", message, failedAction: "check" });
      setError(message);
      return;
    }

    setUpdateStatus({ state: "checking" });
    try {
      const releaseChannelResolution = await resolvePolicyReleaseChannel(
        requestedReleaseChannel,
      );
      if (!isCurrentRequest()) return;
      const activeReleaseChannel = releaseChannelResolution.channel;
      const freshDesktopConfig = releaseChannelResolution.desktopConfig;
      if (activeReleaseChannel !== requestedReleaseChannel) {
        onReleaseChannelChange(activeReleaseChannel);
        await bridge.setChannel?.(activeReleaseChannel);
        if (!isCurrentRequest()) return;
      }
      if (manual && activeReleaseChannel === "stable") {
        const channelState = await bridge.getChannel?.();
        if (!isCurrentRequest()) return;
        if (channelState?.policyReadError || channelState?.managed || channelState?.pending) {
          if (channelState.policyReadError) {
            reported = true;
            updateAnalytics.checkFailed(currentVersion, attempt, channelState);
          }
          applyManagedUpdates(channelState);
          return;
        }
        currentVersion = channelState?.currentVersion ?? appVersion;
        if (!currentVersion) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "version_unavailable", responsible: "openwork" });
          throw new Error("Could not determine the installed OpenWork version.");
        }

        const selection = await resolveFreshStableDesktopUpdate({
          currentVersion,
          refreshDesktopConfig,
        });
        if (!isCurrentRequest()) return;
        if (!selection) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "release_inventory_invalid", responsible: "openwork" });
          throw new Error("Den returned an invalid desktop release inventory.");
        }
        if (selection.kind === "blocked") {
          finish("blocked", selection.latestPublishedVersion);
          setUpdateStatus({
            state: "blocked",
            lastCheckedAt: Date.now(),
            version: selection.latestPublishedVersion,
            message: t("settings.update_blocked_org", undefined, {
              version: selection.latestPublishedVersion,
            }),
          });
          return;
        }
        if (selection.kind === "current") {
          finish("up_to_date");
          setUpdateStatus({
            state: "idle",
            lastCheckedAt: Date.now(),
            version: selection.latestPublishedVersion,
          });
          return;
        }
        targetVersion = selection.targetVersion;
      }

      let result = await bridge.check(activeReleaseChannel, targetVersion);
      currentVersion = result.currentVersion ?? currentVersion;
      if (!isCurrentRequest()) {
        if (result.reason && (result.reason !== "unavailable" || "telemetry" in result)) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, result, { target: targetVersion });
        }
        return;
      }
      if (result.policyReadError || result.managed || result.pending || result.reason === "managed" || result.reason === "policy-pending") {
        dispatchEnvState({ type: "app-version", appVersion: result.currentVersion ?? appVersion });
        if (result.policyReadError) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, result, { target: targetVersion });
        }
        applyManagedUpdates(result);
        return;
      }
      dispatchEnvState({ type: "app-version", appVersion: result.currentVersion ?? null });
      let checkedReleaseChannel = result.channel ?? activeReleaseChannel;
      discoveredVersion = result.available || result.unsupportedOs ? result.latestVersion : null;
      if (
        !result.reason &&
        !manual &&
        checkedReleaseChannel === "stable" &&
        (result.available || result.unsupportedOs) &&
        result.latestVersion &&
        !targetVersion &&
        !isUpdateAllowedByDesktopConfig(result.latestVersion, freshDesktopConfig)
      ) {
        const fallbackTargetVersion = currentVersion
          ? await resolveAutomaticStableDesktopUpdate({
              currentVersion,
              latestVersion: result.latestVersion,
              desktopConfig: freshDesktopConfig,
            })
          : null;
        if (!isCurrentRequest()) return;
        if (fallbackTargetVersion) {
          targetVersion = fallbackTargetVersion;
          discoveredVersion = null;
          result = await bridge.check(checkedReleaseChannel, targetVersion);
          if (!isCurrentRequest()) return;
          currentVersion = result.currentVersion ?? currentVersion;
          if (result.policyReadError || result.managed || result.pending || result.reason === "managed" || result.reason === "policy-pending") {
            dispatchEnvState({ type: "app-version", appVersion: result.currentVersion ?? appVersion });
            applyManagedUpdates(result);
            return;
          }
          dispatchEnvState({ type: "app-version", appVersion: result.currentVersion ?? null });
          checkedReleaseChannel = result.channel ?? checkedReleaseChannel;
        }
      }
      if (result.reason === "unavailable") {
        if ("telemetry" in result) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, result, { target: targetVersion });
        } else finish("unsupported");
        setUpdateStatus({
          state: "idle",
          message: "Auto-updates are available in packaged builds only.",
        });
        return;
      }
      if (result.reason) {
        reported = true;
        updateAnalytics.checkFailed(currentVersion, attempt, result, { target: targetVersion });
        setUpdateStatus({
          state: "error",
          message: result.reason,
          failedAction: "check",
        });
        return;
      }
      const latestDesktopConfig = checkedReleaseChannel === "alpha"
        ? desktopConfigRef.current
        : freshDesktopConfig;
      const unsupportedOs = result.unsupportedOs === true;
      const availableAllowed = !unsupportedOs && result.available && result.latestVersion
        ? targetVersion
          ? result.latestVersion === targetVersion
          : checkedReleaseChannel === "alpha"
            ? isAlphaUpdateAllowed(result.latestVersion, latestDesktopConfig)
            : await isUpdateAllowed(result.latestVersion, latestDesktopConfig)
        : !unsupportedOs && result.available;
      if (!isCurrentRequest()) return;
      const checkedUpdateState = resolveCheckedUpdateState({
        available: result.available,
        allowed: Boolean(availableAllowed),
        unsupportedOs,
      });
      const nextStatus: Exclude<SettingsUpdateStatus, null> = {
        state: checkedUpdateState,
        lastCheckedAt: Date.now(),
        version: result.latestVersion ?? undefined,
        date: result.releaseDate ?? undefined,
        notes: releaseNotesToText(result.releaseNotes),
        ...(checkedUpdateState === "blocked"
          ? {
              message: t("settings.update_blocked_policy", undefined, {
                version: result.latestVersion ?? "",
              }),
            }
          : checkedUpdateState === "unsupported"
            ? {
                message: t("settings.update_unsupported_os"),
              }
            : {}),
      };
      availableReleaseChannelRef.current = availableAllowed
        ? checkedReleaseChannel
        : null;
      downloadedReleaseChannelRef.current = null;
      const outcome = checkedUpdateState === "available" ? "offered" : checkedUpdateState === "idle" ? "up_to_date" : checkedUpdateState;
      finish(outcome, outcome === "up_to_date" ? null : result.latestVersion);
      if (outcome === "offered") updateAnalytics.offered(currentVersion, attempt, result.latestVersion);
      setUpdateStatus(nextStatus);
      if (availableAllowed && updateAutoDownload && !suppressAutoDownload) {
        await downloadUpdate(checkedReleaseChannel, trigger, result.latestVersion);
      }
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (!reported) updateAnalytics.checkFailed(currentVersion, attempt, undefined, { target: targetVersion ?? discoveredVersion });
      reported = true;
      setUpdateStatus({
        state: "error",
        message: describeError(error),
        failedAction: "check",
      });
    } finally {
      if (!reported) finish("skipped", targetVersion);
    }
  }, [appVersion, applyManagedUpdates, downloadUpdate, onReleaseChannelChange, refreshDesktopConfig, releaseChannel, resolvePolicyReleaseChannel, setError, updateAutoDownload]);

  const findNewerThanStaged = useCallback(async (
    stagedVersion: string | undefined,
    isCurrentRequest: () => boolean,
    attempt: UpdateAttempt,
  ): Promise<
    | { policy: { policyReadError?: UpdatePolicyReadError; pending?: boolean; reason?: string; policySource?: "device" | "den" | null } }
    | { lost: true }
    | { lost: false; newest: boolean; candidate?: NonNullable<Exclude<SettingsUpdateStatus, null>["candidate"]> }
    | null
  > => {
    const bridge = electronUpdaterBridge();
    const channel = downloadedReleaseChannelRef.current ?? releaseChannel;
    let targetVersion: string | undefined;
    let currentVersion = appVersion;
    let reported = false;
    try {
      if (!bridge?.check) {
        reported = true;
        updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "bridge_unavailable", responsible: "openwork" });
        throw new Error(t("updates.bridge_unavailable"));
      }
      if (channel === "stable") {
        const channelState = await bridge.getChannel?.();
        if (!isCurrentRequest()) return null;
        if (channelState?.policyReadError || channelState?.managed || channelState?.pending) {
          if (channelState.policyReadError) {
            reported = true;
            updateAnalytics.checkFailed(currentVersion, attempt, channelState);
          }
          return { policy: channelState };
        }
        currentVersion = channelState?.currentVersion ?? appVersion;
        if (!currentVersion) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "version_unavailable", responsible: "openwork" });
          throw new Error(t("updates.installed_version_unknown"));
        }
        const selection = await resolveFreshStableDesktopUpdate({ currentVersion, refreshDesktopConfig });
        if (!isCurrentRequest()) return null;
        if (!selection) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, undefined, { reason: "release_inventory_invalid", responsible: "openwork" });
          throw new Error(t("updates.release_inventory_invalid"));
        }
        if (selection.kind === "update") targetVersion = selection.targetVersion;
      }
      const result = await bridge.check(channel, targetVersion, { preserveStaged: true });
      if (!isCurrentRequest()) return null;
      currentVersion = result.currentVersion ?? currentVersion;
      if (result.policyReadError || result.managed || result.pending || result.reason === "managed" || result.reason === "policy-pending") {
        if (result.policyReadError) {
          reported = true;
          updateAnalytics.checkFailed(currentVersion, attempt, result, { target: targetVersion });
        }
        return { policy: result };
      }
      const lost = !stagedVersion || result.stagedVersion !== stagedVersion;
      if (result.reason || lost) {
        reported = true;
        if (result.reason === "unavailable" && !("telemetry" in result)) {
          updateAnalytics.checked(currentVersion, attempt, "unsupported");
        } else {
          updateAnalytics.checkFailed(currentVersion, attempt, result, lost && !result.reason
            ? { target: targetVersion ?? (result.available || result.unsupportedOs ? result.latestVersion : null), reason: "not_staged" }
            : { target: targetVersion });
        }
        if (lost) return { lost: true };
        throw new Error(result.reason);
      }
      const comparison = result.latestVersion
        ? compareVersions(result.latestVersion, stagedVersion)
        : null;
      const unsupportedOs = result.unsupportedOs === true;
      const allowed = !unsupportedOs && result.available && result.latestVersion && comparison === 1
        ? channel === "stable"
          ? result.latestVersion === targetVersion
          : isAlphaUpdateAllowed(result.latestVersion, desktopConfigRef.current)
        : false;
      if (!isCurrentRequest()) return null;
      const outcome = unsupportedOs ? "unsupported" : allowed ? "offered" : result.available && comparison === 1 ? "blocked" : "up_to_date";
      reported = true;
      updateAnalytics.checked(currentVersion, attempt, outcome, outcome === "up_to_date" ? null : result.latestVersion);
      if (allowed) updateAnalytics.offered(currentVersion, attempt, result.latestVersion);
      return {
        lost: false,
        newest: comparison === 0,
        candidate: allowed && result.latestVersion ? {
          version: result.latestVersion,
          totalBytes: result.totalBytes ?? null,
          date: result.releaseDate ?? undefined,
          notes: releaseNotesToText(result.releaseNotes),
          channel,
        } : undefined,
      };
    } catch (error) {
      if (!reported && isCurrentRequest()) {
        updateAnalytics.checkFailed(currentVersion, attempt, undefined, { target: targetVersion });
        reported = true;
      }
      throw error;
    } finally {
      if (!reported) updateAnalytics.checked(currentVersion, attempt, "skipped", targetVersion);
    }
  }, [appVersion, refreshDesktopConfig, releaseChannel]);

  const markStagedUpdateLost = useCallback(() => {
    stagedUpdateRevisionRef.current += 1;
    downloadedReleaseChannelRef.current = null;
    availableReleaseChannelRef.current = null;
    readyCheckCooldownRef.current = 0;
    const message = t("updates.staged_unavailable");
    const nextStatus: SettingsUpdateStatus = { state: "error", failedAction: "check", message, checkError: message };
    updateStatusRef.current = nextStatus;
    setUpdateStatus(nextStatus);
  }, []);

  const checkWhileReady = useCallback(async () => {
    if (updatesManagedRef.current) return;
    const staged = updateStatusRef.current;
    if (staged?.state !== "ready" || readyCheckInFlightRef.current === checkRequestRef.current || Date.now() < readyCheckCooldownRef.current) return;
    readyCheckCooldownRef.current = Date.now() + 15_000;
    const requestId = ++checkRequestRef.current;
    readyCheckInFlightRef.current = requestId;
    const isCurrentRequest = () => checkRequestRef.current === requestId &&
      updateStatusRef.current?.state === "ready" && updateStatusRef.current.version === staged.version;
    setUpdateStatus({
      ...staged,
      checkingForNewer: true,
      checkError: undefined,
      candidate: undefined,
      newest: false,
      checkCooldownUntil: readyCheckCooldownRef.current,
    });
    try {
      const found = await findNewerThanStaged(staged.version, isCurrentRequest, updateAnalytics.attempt("manual"));
      if (!found) return;
      if ("policy" in found) {
        applyManagedUpdates(found.policy);
        return;
      }
      if (found.lost) {
        markStagedUpdateLost();
        return;
      }
      setUpdateStatus({
        ...staged,
        checkingForNewer: false,
        checkError: undefined,
        checkCooldownUntil: readyCheckCooldownRef.current > Date.now() ? readyCheckCooldownRef.current : undefined,
        newest: found.newest,
        candidate: found.candidate,
      });
    } catch (error) {
      if (!isCurrentRequest()) return;
      readyCheckCooldownRef.current = 0;
      setUpdateStatus({
        ...staged,
        checkingForNewer: false,
        checkError: describeError(error),
        checkCooldownUntil: undefined,
        newest: false,
        candidate: undefined,
      });
    } finally {
      if (readyCheckInFlightRef.current === requestId) readyCheckInFlightRef.current = null;
    }
  }, [applyManagedUpdates, findNewerThanStaged, markStagedUpdateLost]);

  const refreshStagedUpdate = useCallback(async (mode: "background" | "install", trigger: UpdateTrigger) => {
    if (updatesManagedRef.current) return false;
    const staged = updateStatusRef.current;
    if (staged?.state !== "ready") return false;
    if (readyCheckInFlightRef.current !== null) return true;
    const requestId = ++checkRequestRef.current;
    readyCheckInFlightRef.current = requestId;
    const isCurrentRequest = () => checkRequestRef.current === requestId &&
      updateStatusRef.current?.state === "ready" && updateStatusRef.current.version === staged.version;
    let candidate = false;
    try {
      const found = await findNewerThanStaged(staged.version, isCurrentRequest, updateAnalytics.attempt(trigger));
      if (!found) return updateStatusRef.current?.state === "ready";
      if ("policy" in found) {
        applyManagedUpdates(found.policy);
        return false;
      }
      if (found.lost) {
        if (mode === "install") return true;
        markStagedUpdateLost();
        return false;
      }
      if (mode === "install" && !found.candidate) return true;
      const nextStatus: SettingsUpdateStatus = {
        ...updateStatusRef.current,
        state: "ready",
        checkError: undefined,
        newest: found.newest,
        candidate: found.candidate,
      };
      updateStatusRef.current = nextStatus;
      setUpdateStatus(nextStatus);
      candidate = Boolean(found.candidate);
    } catch {
      return updateStatusRef.current?.state === "ready";
    } finally {
      if (readyCheckInFlightRef.current === requestId) readyCheckInFlightRef.current = null;
    }
    if (candidate && (mode === "install" || updateAutoDownload)) await downloadUpdate(undefined, trigger);
    return updateStatusRef.current?.state === "ready";
  }, [applyManagedUpdates, downloadUpdate, findNewerThanStaged, markStagedUpdateLost, updateAutoDownload]);

  const checkCooldownUntil = updateStatus?.checkCooldownUntil;
  useEffect(() => {
    if (!checkCooldownUntil) {
      readyCheckCooldownRef.current = 0;
      return;
    }
    const timer = window.setTimeout(() => {
      setUpdateStatus((current) => current?.checkCooldownUntil === checkCooldownUntil
        ? { ...current, checkCooldownUntil: undefined }
        : current);
    }, Math.max(0, checkCooldownUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [checkCooldownUntil]);

  const checkForUpdates = useCallback(
    (channelOverride?: ReleaseChannel) => {
      const status = updateStatusRef.current;
      const state = status?.state;
      if (!channelOverride && state === "ready") return checkWhileReady();
      if (!channelOverride && state === "downloading") {
        updateAnalytics.checked(appVersion, updateAnalytics.attempt("manual"), "skipped");
        return Promise.resolve();
      }
      return runCheckForUpdates(channelOverride, true, !channelOverride && Boolean(status?.checkError), channelOverride ? "channel_change" : "manual");
    },
    [appVersion, checkWhileReady, runCheckForUpdates],
  );

  useEffect(() => {
    if (!allowedVersionsKnown || !updateAutoCheck || updateEnv?.supported === false || !appVersion) return;
    const key = `${policyReleaseChannel}:${appVersion}`;
    const interval = 15 * 60 * 1000;
    const check = (trigger: UpdateTrigger) => {
      const status = updateStatusRef.current;
      const state = status?.state;
      if (autoCheckInFlightRef.current || state === "checking" || state === "downloading") return;
      if (state !== "ready" && status?.checkError) return;
      if (status?.state === "error" && status.failedAction === "install") return;
      if (autoCheckKeyRef.current === key && Date.now() - lastAutoCheckAtRef.current < interval) return;
      autoCheckKeyRef.current = key;
      lastAutoCheckAtRef.current = Date.now();
      autoCheckInFlightRef.current = true;
      const run = state === "ready"
        ? refreshStagedUpdate("background", trigger)
        : runCheckForUpdates(undefined, false, false, trigger);
      void run.finally(() => {
        autoCheckInFlightRef.current = false;
      });
    };
    const onVisible = () => { if (document.visibilityState === "visible") check("visibility"); };
    const onFocus = () => check("focus");
    const onOnline = () => check("online");
    check(autoCheckKeyRef.current === null ? "launch" : "channel_change");
    const timer = window.setInterval(() => check("interval"), interval);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [appVersion, policyReleaseChannel, refreshStagedUpdate, runCheckForUpdates, updateAutoCheck, updateEnv?.supported, allowedVersionsKnown]);

  const updateCheckRequestedAt = useUpdateCheckRequestStore((state) => state.requestedAt);
  useEffect(() => {
    if (updateCheckRequestedAt == null) return;
    if (updateEnv?.managed || updateEnv?.pending || updateEnv?.policyReadError) {
      useUpdateCheckRequestStore.getState().clearUpdateCheckRequest();
      return;
    }
    if (!allowedVersionsKnown || updateEnv?.supported === false) return;
    useUpdateCheckRequestStore.getState().clearUpdateCheckRequest();
    void checkForUpdates();
  }, [checkForUpdates, updateCheckRequestedAt, updateEnv?.managed, updateEnv?.pending, updateEnv?.policyReadError, updateEnv?.supported, allowedVersionsKnown]);

  const installStagedUpdate = useCallback(async () => {
    if (!(await refreshStagedUpdate("install", "install_preflight"))) return;
    const attempt = updateAnalytics.attempt("manual");
    const downloadedVersion = updateStatusRef.current?.version;
    const releaseChannelRequestId = releaseChannelRequestRef.current;
    const stagedUpdateRevision = stagedUpdateRevisionRef.current;
    const isCurrentReleaseChannel = () =>
      releaseChannelRequestRef.current === releaseChannelRequestId &&
      stagedUpdateRevisionRef.current === stagedUpdateRevision;
    const bridge = electronUpdaterBridge();
    if (!bridge?.installAndRestart) {
      const message = "Electron update install is available only in the Electron desktop app.";
      updateAnalytics.failed(appVersion, "install", attempt, undefined, { target: downloadedVersion, reason: "bridge_unavailable", responsible: "openwork" });
      setUpdateStatus({ state: "error", message, failedAction: "install" });
      setError(message);
      return;
    }
    try {
      if (downloadedReleaseChannelRef.current === "alpha") {
        const releaseChannelResolution = await resolvePolicyReleaseChannel("alpha");
        if (!isCurrentReleaseChannel()) return;
        if (releaseChannelResolution.channel !== "alpha") {
          updateAnalytics.failed(appVersion, "install", attempt, undefined, { target: downloadedVersion, reason: "policy_blocked", responsible: "user_account" });
          onReleaseChannelChange(releaseChannelResolution.channel);
          await bridge.setChannel?.(releaseChannelResolution.channel);
          if (!isCurrentReleaseChannel()) return;
          downloadedReleaseChannelRef.current = null;
          setUpdateStatus(null);
          return;
        }
      }
      if (downloadedVersion) {
        const currentDesktopConfig = await refreshDesktopConfig()
          .catch(() => desktopConfigRef.current);
        if (!isCurrentReleaseChannel()) return;
        const stillAllowed = downloadedReleaseChannelRef.current === "alpha"
          ? isAlphaUpdateAllowed(downloadedVersion, currentDesktopConfig)
          : isUpdateAllowedByDesktopConfig(downloadedVersion, currentDesktopConfig);
        if (!isCurrentReleaseChannel()) return;
        if (!stillAllowed) {
          updateAnalytics.failed(appVersion, "install", attempt, undefined, { target: downloadedVersion, reason: "policy_blocked", responsible: "user_account" });
          downloadedReleaseChannelRef.current = null;
          availableReleaseChannelRef.current = null;
          setUpdateStatus({
            state: "blocked",
            lastCheckedAt: Date.now(),
            version: downloadedVersion,
            message: t("settings.update_blocked_policy", undefined, {
              version: downloadedVersion,
            }),
          });
          return;
        }
      }
      const result = await bridge.installAndRestart();
      if (!result?.ok) updateAnalytics.failed(appVersion, "install", attempt, result);
      if (!isCurrentReleaseChannel()) return;
      if (result?.policyReadError || result?.managed || result?.pending || result?.reason === "managed" || result?.reason === "policy-pending") {
        applyManagedUpdates(result);
        return;
      }
      if (!result?.ok) {
        const message = result?.reason ?? "Update install failed.";
        setError(message);
        if (result?.reason === "update-not-downloaded") {
          downloadedReleaseChannelRef.current = null;
          availableReleaseChannelRef.current = null;
          await runCheckForUpdates(undefined, true);
          return;
        }
        setUpdateStatus({
          state: "error",
          message,
          failedAction: "install",
        });
      }
      return result?.ok;
    } catch (error) {
      if (!isCurrentReleaseChannel()) return;
      const message = describeError(error);
      updateAnalytics.failed(appVersion, "install", attempt, undefined, { target: downloadedVersion });
      setUpdateStatus({
        state: "error",
        message,
        failedAction: "install",
      });
      setError(message);
    }
  }, [appVersion, applyManagedUpdates, onReleaseChannelChange, refreshDesktopConfig, refreshStagedUpdate, resolvePolicyReleaseChannel, runCheckForUpdates, setError]);

  const installUpdateAndRestart = useCallback(async () => {
    if (restartInFlight.current || updatesManagedRef.current || updateStatusRef.current?.state !== "ready") return;
    restartInFlight.current = true;
    setRestartPending(true);
    let quitting = false;
    try {
      quitting = (await installStagedUpdate()) === true;
    } finally {
      if (!quitting) {
        restartInFlight.current = false;
        setRestartPending(false);
      }
    }
  }, [installStagedUpdate]);

  const setReleaseChannel = useCallback(
    async (next: ReleaseChannel) => {
      if (updatesManagedRef.current) return;
      const requestId = releaseChannelRequestRef.current + 1;
      releaseChannelRequestRef.current = requestId;
      checkRequestRef.current += 1;
      const bridge = electronUpdaterBridge();
      try {
        const releaseChannelResolution = await resolvePolicyReleaseChannel(next);
        if (releaseChannelRequestRef.current !== requestId) return;
        const allowedReleaseChannel = releaseChannelResolution.channel;
        onReleaseChannelChange(allowedReleaseChannel);
        if (!bridge?.setChannel) return;
        const state = await bridge.setChannel(allowedReleaseChannel);
        if (releaseChannelRequestRef.current !== requestId) return;
        if (state.policyReadError || state.managed || state.pending) {
          applyManagedUpdates(state);
          return;
        }
        dispatchEnvState({ type: "app-version", appVersion: state.currentVersion ?? null });
        if (state.channel && state.channel !== allowedReleaseChannel) {
          onReleaseChannelChange(state.channel);
        }
        await checkForUpdates(state.channel ?? allowedReleaseChannel);
      } catch (error) {
        if (releaseChannelRequestRef.current !== requestId) return;
        updateAnalytics.checkFailed(appVersion, updateAnalytics.attempt("channel_change"));
        setUpdateStatus({
          state: "error",
          message: describeError(error),
          failedAction: "check",
        });
      }
    },
    [appVersion, applyManagedUpdates, checkForUpdates, onReleaseChannelChange, resolvePolicyReleaseChannel],
  );

  return {
    appVersion,
    updateEnv,
    updateStatus,
    restartPending,
    checkForUpdates,
    downloadUpdate,
    installUpdateAndRestart,
    setReleaseChannel,
  };
}
