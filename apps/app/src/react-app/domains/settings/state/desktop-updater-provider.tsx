/** @jsxImportSource react */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { Button } from "../../../../components/ui/button";
import { ProgressIndicator, ProgressTrack } from "../../../../components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../../components/ui/tooltip";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "../../../../components/ui/alert-dialog";
import { t } from "../../../../i18n";
import { useLocal } from "../../../kernel/local-provider";
import { useDesktopConfig } from "../../cloud/desktop-config-provider";
import { useEnterpriseActivationRequired } from "../../cloud/enterprise-activation-gate";
import { useBrandAppName } from "../../cloud/brand-theme";
import { notifyAlert } from "../../../shell/notifications";
import { useElectronUpdaterState } from "./electron-updater-state";

function useUpdatePreference(key: string) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try { localStorage.setItem(key, enabled ? "1" : "0"); } catch {}
  }, [enabled, key]);
  return [enabled, setEnabled] as const;
}

function useUpdater() {
  const local = useLocal();
  const desktopConfig = useDesktopConfig();
  const allowedVersionsKnown = !useEnterpriseActivationRequired() && !desktopConfig.loading;
  const [updateAutoCheck, setUpdateAutoCheck] = useUpdatePreference("openwork.react.settings.update-auto-check");
  const [updateAutoDownload, setUpdateAutoDownload] = useUpdatePreference("openwork.react.settings.update-auto-download.v2");
  const onReleaseChannelChange = useCallback((next: "stable" | "alpha") => {
    local.setPrefs((previous) => ({ ...previous, releaseChannel: next }));
  }, [local.setPrefs]);
  const setError = useCallback((message: string | null) => {
    if (message) notifyAlert({
      kind: "update", title: t("notifications.updater_error"), body: message, dedupeKey: "updater-error",
    });
  }, []);
  const updater = useElectronUpdaterState({
    releaseChannel: local.prefs.releaseChannel ?? "stable",
    onReleaseChannelChange,
    updateAutoCheck,
    updateAutoDownload,
    allowedVersionsKnown,
    desktopConfig: desktopConfig.config,
    refreshDesktopConfig: desktopConfig.refreshFresh,
    setError,
  });
  return { ...updater, updateAutoCheck, setUpdateAutoCheck, updateAutoDownload, setUpdateAutoDownload };
}

const DesktopUpdaterContext = createContext<ReturnType<typeof useUpdater> | null>(null);

export function useDesktopUpdater() {
  const updater = useContext(DesktopUpdaterContext);
  if (!updater) throw new Error("DesktopUpdaterProvider is missing.");
  return updater;
}

export function DesktopUpdaterProvider({ children }: { children: ReactNode }) {
  const updater = useUpdater();
  return <DesktopUpdaterContext.Provider value={updater}>{children}</DesktopUpdaterContext.Provider>;
}

export function DesktopUpdateButton() {
  const updater = useContext(DesktopUpdaterContext);
  const appName = useBrandAppName();
  const [confirmRestart, setConfirmRestart] = useState(false);
  const status = updater?.updateStatus;
  const restarting = updater?.restartPending;
  const downloading = restarting && status?.state === "downloading";
  if (!updater || updater.updateEnv?.managed || updater.updateEnv?.pending || updater.updateEnv?.policyReadError || (!downloading && status?.state !== "ready")) return null;
  const progress = downloading && status.totalBytes && status.totalBytes > 0
    ? Math.max(0, Math.min(100, Math.round(100 * (status.downloadedBytes ?? 0) / status.totalBytes)))
    : null;
  const busyLabel = downloading ? t("settings.update_downloading_short") : t("settings.restarting");
  return (
    <div className="relative inline-flex shrink-0">
      <Tooltip disabled={restarting}>
        <TooltipTrigger render={
          <Button
            variant="ghost"
            size="sm"
            data-update-button
            disabled={restarting}
            onClick={() => setConfirmRestart(true)}
            className="mac:titlebar-no-drag h-7 gap-1.5 rounded-lg border border-foreground/[0.06] bg-foreground/[0.04] px-2.5 text-xs font-medium text-foreground/80 shadow-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-100"
          >
            <span className={`flex items-center gap-1.5 ${restarting ? "invisible" : ""}`} aria-hidden={restarting}>
              <RotateCw className="size-3.5 opacity-70" strokeWidth={1.75} aria-hidden="true" />
              {t("settings.update_restart_button")}
            </span>
            {restarting && <span className={`absolute inset-x-1 truncate ${downloading ? "-translate-y-0.5" : ""}`}>{busyLabel}</span>}
          </Button>
        } />
        <TooltipContent side="bottom" align="end">{t("settings.update_on_quit_hint")}</TooltipContent>
      </Tooltip>
      {downloading && (
        <ProgressPrimitive.Root value={progress} aria-label={busyLabel} className="pointer-events-none absolute inset-x-2.5 bottom-1">
          <ProgressTrack className="h-0.5 bg-foreground/15">
            <ProgressIndicator className="rounded-full bg-foreground/65 transition-[width] duration-150 ease-out data-[indeterminate]:w-1/3 motion-safe:data-[indeterminate]:animate-pulse motion-reduce:transition-none" />
          </ProgressTrack>
        </ProgressPrimitive.Root>
      )}
      <AlertDialog open={confirmRestart} onOpenChange={setConfirmRestart}>
        <AlertDialogContent className="max-w-[340px] gap-0 rounded-[15px] border border-border p-6 ring-0 sm:max-w-[340px]">
          <RotateCw className="mb-3 size-6 text-muted-foreground" aria-hidden="true" />
          <AlertDialogTitle className="mb-2 text-[19px] leading-tight tracking-tight">{t("settings.update_restart_now_title", undefined, { appName })}</AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-[1.75]">{t("settings.update_restart_now_message", undefined, { appName })}</AlertDialogDescription>
          <AlertDialogFooter className="mt-5">
            <AlertDialogCancel variant="ghost" size="sm" className="rounded-[7px] text-[11px] text-muted-foreground">{t("settings.update_keep_working")}</AlertDialogCancel>
            <AlertDialogAction size="sm" className="rounded-[7px] text-[11px]" onClick={() => {
              setConfirmRestart(false);
              void updater.installUpdateAndRestart();
            }}>{t("settings.update_restart_confirm_action")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
