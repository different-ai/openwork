/** @jsxImportSource react */
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useEffect, useState } from "react";
import { CircleAlert, Info, Lock } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmModal } from "../../../design-system/modals/confirm-modal";
import { Button } from "@/components/ui/button";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { formatBytes, formatRelativeTime } from "../../../../app/utils";
import { t } from "../../../../i18n";
import type { ReleaseChannel } from "../../../../app/types";
import type { SettingsUpdateStatus } from "../state/electron-updater-state";
import {
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutStack,
} from "../settings-layout";
import { Separator } from "@/components/ui/separator";

const RELEASE_CHANNEL_OPTIONS: { label: string; value: ReleaseChannel }[] = [
  { label: "Stable", value: "stable" },
  { label: "Alpha", value: "alpha" },
];

type UpdateDownloadProgressProps = {
  downloadedBytes: number | null;
  totalBytes: number | null;
};

function UpdateDownloadProgress(props: UpdateDownloadProgressProps) {
  const downloadedBytes = props.downloadedBytes ?? 0;
  const progressPercent =
    props.totalBytes != null && props.totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / props.totalBytes) * 100)) : 0;
  const progressLabel = (
    <>
      {formatBytes(downloadedBytes)}
      {props.totalBytes != null ? ` / ${formatBytes(props.totalBytes)}` : ""}
    </>
  );

  return (
    <PublicPart path="settings.updates.progress" value={{ percent: progressPercent }}>
      <Progress value={progressPercent} className="w-full">
        <ProgressLabel className="text-sm text-muted-foreground font-normal">{progressLabel}</ProgressLabel>
        <ProgressValue className="text-sm" />
      </Progress>
    </PublicPart>
  );
}

export type UpdatesViewProps = {
  busy: boolean;
  webDeployment: boolean;
  appVersion: string | null;
  updateEnv: { supported?: boolean; managed?: boolean; pending?: boolean; policySource?: "device" | "den" | null; reason?: string | null } | null;
  updateAutoCheck: boolean;
  toggleUpdateAutoCheck: () => void;
  updateAutoDownload: boolean;
  toggleUpdateAutoDownload: () => void;
  updateStatus: SettingsUpdateStatus;
  anyActiveRuns: boolean;
  checkForUpdates: () => void | Promise<void>;
  downloadUpdate: () => void | Promise<void>;
  installUpdateAndRestart: () => void | Promise<void>;
  releaseChannel?: ReleaseChannel;
  onReleaseChannelChange?: (next: ReleaseChannel) => void;
  alphaChannelSupported?: boolean;
};

export function UpdatesView(props: UpdatesViewProps) {
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const updateState = props.updateStatus?.state ?? "idle";
  const updateVersion = props.updateStatus?.version ?? null;
  const updateDate = props.updateStatus?.date ?? null;
  const updateLastCheckedAt = props.updateStatus?.lastCheckedAt ?? null;
  const updateDownloadedBytes = props.updateStatus?.downloadedBytes ?? null;
  const updateTotalBytes = props.updateStatus?.totalBytes ?? null;
  const updateErrorMessage = props.updateStatus?.message ?? null;
  const updateErrorTitle = props.updateStatus?.failedAction === "install"
    ? t("settings.update_install_failed")
    : props.updateStatus?.failedAction === "download"
      ? t("settings.update_download_failed")
      : t("settings.update_check_failed");
  const checkingForNewer = updateState === "ready" && props.updateStatus?.checkingForNewer;
  const checkError = props.updateStatus?.checkError;
  const checkCooldown = updateState === "ready" && Boolean(props.updateStatus?.checkCooldownUntil);
  const candidate = updateState === "ready" ? props.updateStatus?.candidate : undefined;
  const releaseDate = candidate?.date ?? (updateState === "available" ? updateDate : null);
  const candidateSize = candidate?.totalBytes != null && candidate.totalBytes > 0
    ? formatBytes(candidate.totalBytes)
    : null;
  const installLabel = t("settings.update_install_button");
  const checking = updateState === "checking" || Boolean(checkingForNewer);
  const observedLatestVersion = checking || checkError || updateState === "error"
    ? null
    : candidate?.version ?? updateVersion;
  const [lastKnownVersion, setLastKnownVersion] = useState<{
    channel: ReleaseChannel | undefined;
    version: string;
  } | null>(null);

  useEffect(() => {
    if (observedLatestVersion) {
      setLastKnownVersion({ channel: props.releaseChannel, version: observedLatestVersion });
    }
  }, [observedLatestVersion, props.releaseChannel]);

  const latestVersion = observedLatestVersion ?? (
    lastKnownVersion?.channel === props.releaseChannel ? lastKnownVersion?.version : null
  );
  const updatesManaged = !props.webDeployment && props.updateEnv?.managed === true;
  const updatesSupported = !props.webDeployment && props.updateEnv?.supported !== false;
  const canDownload = updateState === "available" || Boolean(candidate);
  const statusLabel = checking
    ? t("settings.update_checking")
    : updateState === "available"
      ? t("updates.available")
      : updateState === "blocked"
        ? t("settings.update_blocked_version", undefined, { version: updateVersion ?? "" })
        : updateState === "unsupported"
          ? (updateErrorMessage ?? t("settings.update_unsupported_os"))
          : updateState === "downloading"
            ? t("settings.update_downloading")
            : updateState === "ready"
              ? t(props.updateStatus?.newest ? "updates.ready_newest" : "settings.update_ready_version", undefined, { version: updateVersion ?? "" })
              : updateState === "error"
                ? updateErrorTitle
                : latestVersion ? t("settings.update_uptodate") : null;

  const updateRestartActiveRunsMessage =
    updateState === "ready" && props.anyActiveRuns
      ? t("settings.update_restart_active_tasks")
      : null;

  const policyPending = !props.webDeployment && props.updateEnv?.pending === true;
  if (updatesManaged || policyPending) {
    return (
      <LayoutStack>
        <LayoutSectionItem>
          <PublicPart path="settings.updates.versions" value={{ currentKnown: Boolean(props.appVersion), latestKnown: false }}>
            <dl data-testid="updates-versions" className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-3 text-sm">
              <dt className="font-medium">{t("updates.current_version")}</dt>
              <dd data-testid="updates-current-version" className="min-w-0 break-all text-right font-mono text-muted-foreground">
                {props.appVersion ? `v${props.appVersion}` : "—"}
              </dd>
            </dl>
          </PublicPart>
          <PublicPart path="settings.updates.policy" value={{ pending: policyPending }}>
            <Alert data-testid={policyPending ? "updates-policy-pending" : "updates-managed"}>
              {updatesManaged ? <Lock aria-hidden="true" /> : null}
              <AlertDescription>
                {policyPending ? t("settings.updates_policy_pending") : (
                  <>
                    {t("settings.updates_managed_by_it")}
                    {props.updateEnv?.policySource === "device" ? ` (${t("settings.updates_via_device_policy")})` : null}
                    {props.updateEnv?.policySource === "den" ? ` (${t("settings.updates_via_org_admin")})` : null}
                  </>
                )}
              </AlertDescription>
            </Alert>
          </PublicPart>
        </LayoutSectionItem>
      </LayoutStack>
    );
  }

  const checkDisabled = !updatesSupported || props.busy || checking || updateState === "downloading" || checkCooldown;
  const downloadDisabled = !updatesSupported || props.busy || checking || !canDownload;
  const installDisabled = !updatesSupported || props.busy || updateState !== "ready";

  return (
    <LayoutStack>
      <LayoutSectionItem>
        <PublicPart path="settings.updates.versions" value={{ currentKnown: Boolean(props.appVersion), latestKnown: Boolean(latestVersion) }}>
          <dl data-testid="updates-versions" className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-3 text-sm">
            <dt className="font-medium">{t("updates.current_version")}</dt>
            <dd data-testid="updates-current-version" className="min-w-0 break-all text-right font-mono text-muted-foreground">
              {props.appVersion ? `v${props.appVersion}` : "—"}
            </dd>
            <dt className="font-medium">{t("updates.latest_version")}</dt>
            <dd data-testid="updates-latest-version" className="min-w-0 break-all text-right font-mono text-muted-foreground">
              {latestVersion ? `v${latestVersion}` : t("updates.not_checked")}
            </dd>
          </dl>
        </PublicPart>

        <LayoutSectionItemHeader>
          <PublicPart path="settings.updates.status" value={{ state: updateState, checking }}>
            <div data-testid="updates-status" role="status" className="min-h-9 min-w-0 wrap-anywhere pt-2 text-sm text-muted-foreground">
              {checkingForNewer
                ? t("settings.update_ready_version", undefined, { version: updateVersion ?? "" })
                : statusLabel}
              {checkingForNewer ? <p>{t("settings.update_checking")}</p> : null}
            </div>
          </PublicPart>
          <LayoutSectionItemHeaderActions className="row-span-1">
            <div data-testid="updates-actions" className="flex flex-wrap items-center justify-end gap-2">
              <PublicPart path="settings.updates.check" value={{ label: t("settings.update_check_button"), disabled: checkDisabled }}>
                {({ label }) => (
                  <Button
                    variant="outline"
                    onClick={() => void props.checkForUpdates()}
                    disabled={checkDisabled}
                    aria-busy={checking}
                    title={checkCooldown ? t("updates.check_cooldown") : undefined}
                  >
                    {label}
                  </Button>
                )}
              </PublicPart>
              <PublicPart path="settings.updates.download" value={{ disabled: downloadDisabled }}>
                <Button
                  variant="secondary"
                  onClick={() => void props.downloadUpdate()}
                  disabled={downloadDisabled}
                >
                  {t("settings.update_download_button")}
                </Button>
              </PublicPart>
              <PublicPart path="settings.updates.install" value={{ disabled: installDisabled }}>
                <Button
                  onClick={() => {
                    if (props.anyActiveRuns) {
                      setConfirmRestartOpen(true);
                      return;
                    }
                    void props.installUpdateAndRestart();
                  }}
                  disabled={installDisabled}
                >
                  {installLabel}
                </Button>
              </PublicPart>
            </div>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>

        {(updateState === "idle" || updateState === "blocked" || updateState === "unsupported") && updateLastCheckedAt ? (
          <LayoutSectionItemDescription>
            {t("settings.update_last_checked", undefined, { time: formatRelativeTime(updateLastCheckedAt) })}
          </LayoutSectionItemDescription>
        ) : null}

        {releaseDate || candidateSize ? (
          <LayoutSectionItemDescription className="flex flex-wrap gap-x-3">
            {releaseDate ? <span>{t("settings.update_published", undefined, { date: releaseDate })}</span> : null}
            {candidateSize ? <span>{candidateSize}</span> : null}
          </LayoutSectionItemDescription>
        ) : null}

        {updateState === "downloading" ? (
          <UpdateDownloadProgress downloadedBytes={updateDownloadedBytes} totalBytes={updateTotalBytes} />
        ) : null}

        {updateState === "ready" && checkError ? (
          <PublicPart path="settings.updates.notice" value={{ kind: "check" }}>
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{checkError}</AlertDescription>
            </Alert>
          </PublicPart>
        ) : null}

        {updateState === "error" && updateErrorMessage ? (
          <PublicPart path="settings.updates.notice" value={{ kind: "error" }}>
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{updateErrorMessage}</AlertDescription>
            </Alert>
          </PublicPart>
        ) : null}

        {updateState === "blocked" && updateErrorMessage ? (
          <PublicPart path="settings.updates.notice" value={{ kind: "blocked" }}>
            <Alert>
              <Info />
              <AlertDescription>{updateErrorMessage}</AlertDescription>
            </Alert>
          </PublicPart>
        ) : null}

        {updateRestartActiveRunsMessage ? (
          <PublicPart path="settings.updates.notice" value={{ kind: "restart" }}>
            <Alert>
              <Info />
              <AlertDescription>{updateRestartActiveRunsMessage}</AlertDescription>
            </Alert>
          </PublicPart>
        ) : null}

        <ConfirmModal
          open={confirmRestartOpen}
          title={t("settings.update_restart_confirm_title")}
          message={`${t("settings.update_ready_version", undefined, { version: updateVersion ?? "" })}. ${t("settings.update_restart_confirm_message")}`}
          confirmLabel={installLabel}
          cancelLabel={t("common.cancel")}
          onConfirm={() => {
            setConfirmRestartOpen(false);
            void props.installUpdateAndRestart();
          }}
          onCancel={() => setConfirmRestartOpen(false)}
        />
      </LayoutSectionItem>

      {props.webDeployment ? (
        <PublicPart path="settings.updates.notice" value={{ kind: "desktop" }}>
          <Alert>
            <AlertDescription>{t("settings.updates_desktop_only")}</AlertDescription>
          </Alert>
        </PublicPart>
      ) : props.updateEnv && props.updateEnv.supported === false ? (
        <PublicPart path="settings.updates.notice" value={{ kind: "unsupported" }}>
          <Alert>
            <AlertDescription>{props.updateEnv.reason ?? t("settings.updates_not_supported")}</AlertDescription>
          </Alert>
        </PublicPart>
      ) : (
        <>
          <Separator />
          {props.alphaChannelSupported && props.releaseChannel ? (
            <PublicPart path="settings.updates.channel" value={{ disabled: !props.onReleaseChannelChange }}>
              <LayoutSectionItem>
                <LayoutSectionItemHeader>
                  <LayoutSectionItemTitle>Release channel</LayoutSectionItemTitle>
                  <LayoutSectionItemDescription>
                    Stable gets fully tested releases. Alpha includes the very latest changes but may be less polished (macOS only).
                  </LayoutSectionItemDescription>
                  <LayoutSectionItemHeaderActions>
                    <Select
                      value={props.releaseChannel}
                      items={RELEASE_CHANNEL_OPTIONS}
                      onValueChange={(value) => {
                        if (value === "stable" || value === "alpha") {
                          props.onReleaseChannelChange?.(value);
                        }
                      }}
                      disabled={!props.onReleaseChannelChange}
                    >
                      <SelectTrigger aria-label="Release channel" className="w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {RELEASE_CHANNEL_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </LayoutSectionItemHeaderActions>
                </LayoutSectionItemHeader>
              </LayoutSectionItem>
            </PublicPart>
          ) : null}

          <PublicPart path="settings.updates.backgroundChecks" value={{ label: t("settings.background_checks_title") }}>
            {({ label }) => (
              <LayoutSectionItem>
                <LayoutSectionItemHeader>
                  <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                  <LayoutSectionItemDescription>{t("settings.background_checks_desc")}</LayoutSectionItemDescription>
                  <LayoutSectionItemHeaderActions>
                    <Switch
                      aria-label={label}
                      checked={props.updateAutoCheck}
                      onCheckedChange={props.toggleUpdateAutoCheck}
                    />
                  </LayoutSectionItemHeaderActions>
                </LayoutSectionItemHeader>
              </LayoutSectionItem>
            )}
          </PublicPart>

          <PublicPart path="settings.updates.autoDownload" value={{ label: t("settings.auto_update_title") }}>
            {({ label }) => (
              <LayoutSectionItem>
                <LayoutSectionItemHeader>
                  <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
                  <LayoutSectionItemDescription>{t("settings.auto_update_desc")}</LayoutSectionItemDescription>
                  <LayoutSectionItemHeaderActions>
                    <Switch
                      aria-label={label}
                      checked={props.updateAutoDownload}
                      onCheckedChange={props.toggleUpdateAutoDownload}
                    />
                  </LayoutSectionItemHeaderActions>
                </LayoutSectionItemHeader>
              </LayoutSectionItem>
            )}
          </PublicPart>
        </>
      )}
    </LayoutStack>
  );
}
