import type { DenCloudInstance, DenCloudInstanceUpdateDeferral, DenCloudStartupFailure } from "@/app/lib/den";
import { t } from "@/i18n";

export function cloudWorkspaceFailureLogFields(failure: DenCloudStartupFailure) {
  return {
    failure_code: failure.code,
    failure_stage: failure.stage,
    failure_reference: failure.reference,
    failure_occurred_at: failure.occurredAt,
  };
}

export type CloudWorkspacePillVariant =
  | "ready"
  | "stale"
  | "waking"
  | "provisioning"
  | "updating"
  | "access-required"
  | "unavailable"
  | "failed";

export type CloudWorkspaceViewModel = {
  variant: CloudWorkspacePillVariant;
  label: string;
  tone: "neutral" | "amber";
  statusLine: string;
  computerLine: string | null;
  versionLine: string;
  latestLine: string;
  backupsLine: string;
  updateAvailable: boolean;
  showUpdate: boolean;
  showRetry: boolean;
  pollMs: number | null;
};

export type CloudWorkspaceMainContentDecision = "takeover" | "error" | "content";

export const CLOUD_WORKSPACE_SLOW_BOOT_MS = 45_000;

export function cloudWorkspaceBootIsSlow(elapsedMs: number): boolean {
  return elapsedMs >= CLOUD_WORKSPACE_SLOW_BOOT_MS;
}

export function formatCloudWorkspaceElapsed(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) return t("shell.s_elapsed", { total_seconds: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return t("shell.m_s_elapsed", { minutes, pad_start: seconds.toString().padStart(2, "0") });
}

export function cloudWorkspaceTakeoverCopy(input: {
  variant: CloudWorkspacePillVariant;
  slow: boolean;
  connecting?: boolean;
  checking?: boolean;
}): { title: string; body: string } {
  if (input.variant === "access-required") {
    return {
      title: t("shell.openwork_web_needs_an_active_plan"),
      body: t("shell.your_organization_does_not_have_an_active"),
    };
  }
  if (input.variant === "failed") {
    return {
      title: t("shell.workspace_needs_attention"),
      body: t("shell.we_couldnt_start_the_sandbox_retry_or"),
    };
  }
  if (input.variant === "unavailable") {
    return {
      title: t("shell.couldnt_check_your_workspace"),
      body: t("shell.openwork_cloud_didnt_answer_your_sandbox_may"),
    };
  }
  if (input.slow) {
    return {
      title: t("shell.your_cloud_workspace_is_taking_longer_than"),
      body: t("shell.this_is_taking_longer_than_usual_you"),
    };
  }
  if (input.checking) return { title: t("shell.checking_cloud_workspace"), body: "" };
  if (input.connecting) return { title: t("shell.connecting_to_your_workspace"), body: "" };
  if (input.variant === "provisioning") {
    return {
      title: t("shell.creating_your_cloud_workspace"),
      body: "",
    };
  }
  if (input.variant === "updating") {
    return {
      title: t("shell.updating_your_cloud_workspace"),
      body: "",
    };
  }
  return {
    title: t("shell.starting_your_cloud_workspace"),
    body: "",
  };
}

export function formatCloudWorkspaceVersion(version: string | null): string | null {
  const trimmed = version?.trim() ?? "";
  if (!trimmed) return null;
  const openworkPrefix = "openwork-";
  if (!trimmed.toLowerCase().startsWith(openworkPrefix)) return trimmed;
  const withoutPrefix = trimmed.slice(openworkPrefix.length);
  return withoutPrefix.toLowerCase().startsWith("v") ? withoutPrefix : `v${withoutPrefix}`;
}

export function cloudWorkspaceUpdateAvailable(instance: DenCloudInstance | null): boolean {
  if (!instance?.latestVersion) return false;
  return instance.imageVersion === null || instance.imageVersion !== instance.latestVersion;
}

export const CLOUD_AUTO_UPDATE_HIDDEN_MS = 5 * 60_000;
export const CLOUD_AUTO_UPDATE_INPUT_IDLE_MS = 10 * 60_000;
export const CLOUD_AUTO_UPDATE_DEFERRED_RETRY_MS = 5 * 60_000;

export function isUserAway(input: {
  hiddenSinceMs: number | null;
  lastInputAtMs: number;
  nowMs: number;
  hiddenMs?: number;
  idleMs?: number;
}): boolean {
  const hiddenMs = input.hiddenMs ?? CLOUD_AUTO_UPDATE_HIDDEN_MS;
  const idleMs = input.idleMs ?? CLOUD_AUTO_UPDATE_INPUT_IDLE_MS;
  if (input.hiddenSinceMs !== null && input.nowMs - input.hiddenSinceMs >= hiddenMs) return true;
  return input.nowMs - input.lastInputAtMs >= idleMs;
}

export function shouldAutoUpdateCloudWorkspace(input: {
  gatewayMode: boolean;
  visible: boolean;
  away: boolean;
  status: "provisioning" | "waking" | "ready" | "failed" | null;
  updateAvailable: boolean;
  updating: boolean;
  requestFailed: boolean;
  hasActiveRun: boolean;
  latestVersion: string | null;
  lastAttemptedVersion: string | null;
  nowMs?: number;
  retryNotBeforeMs?: number | null;
}): boolean {
  return input.gatewayMode
    && input.visible
    && input.away
    && input.status === "ready"
    && input.updateAvailable
    && !input.updating
    && !input.requestFailed
    && !input.hasActiveRun
    && input.latestVersion !== null
    && input.latestVersion !== input.lastAttemptedVersion
    && (input.retryNotBeforeMs == null || (input.nowMs ?? Date.now()) >= input.retryNotBeforeMs);
}

export function cloudWorkspaceUpdateDeferredLine(deferral: DenCloudInstanceUpdateDeferral): string {
  return deferral === "busy"
    ? t("shell.update_ready_it_applies_when_your_current")
    : t("shell.update_ready_we_couldnt_confirm_your_workspace");
}

export function cloudWorkspaceStatusHasReadyContent(variant: CloudWorkspacePillVariant): boolean {
  return variant === "ready" || variant === "stale";
}

export function shouldSuppressBootOverlayForGateway(input: {
  gatewayMode: boolean;
  signedIn: boolean;
  variant: CloudWorkspacePillVariant;
}): boolean {
  return input.gatewayMode && input.signedIn;
}

export function shouldShowCloudWorkspaceStatusPill(input: {
  variant: CloudWorkspacePillVariant;
  hasInstance: boolean;
  requestFailed: boolean;
}): boolean {
  if (!input.hasInstance && !input.requestFailed) return false;
  return input.variant === "waking"
    || input.variant === "provisioning"
    || input.variant === "unavailable"
    || input.variant === "failed";
}

export function mapCloudWorkspaceMainContentDecision(input: {
  status: CloudWorkspacePillVariant;
  hasWorkspaces: boolean;
  gatewayMode: boolean;
  startupPending?: boolean;
}): CloudWorkspaceMainContentDecision {
  if (!input.gatewayMode) return "content";
  if (input.status === "failed" || input.status === "access-required") return "takeover";
  if (input.startupPending) return "takeover";
  if (!cloudWorkspaceStatusHasReadyContent(input.status)) {
    return input.hasWorkspaces ? "content" : "takeover";
  }
  return input.hasWorkspaces ? "content" : "error";
}

export function shouldRefetchCloudWorkspaceOnReadyTransition(input: {
  previousStatus: CloudWorkspacePillVariant | null;
  nextStatus: CloudWorkspacePillVariant;
  gatewayMode: boolean;
}): boolean {
  if (!input.gatewayMode || input.previousStatus === null) return false;
  if (cloudWorkspaceStatusHasReadyContent(input.previousStatus)) return false;
  return cloudWorkspaceStatusHasReadyContent(input.nextStatus);
}

function versionDisplay(instance: DenCloudInstance | null) {
  return formatCloudWorkspaceVersion(instance?.imageVersion ?? null) ?? t("shell.legacy_workspace");
}

function latestDisplay(instance: DenCloudInstance | null) {
  return formatCloudWorkspaceVersion(instance?.latestVersion ?? null) ?? t("shell.not_available");
}

function connectedStatusLine(instance: DenCloudInstance, updateAvailable: boolean) {
  const version = formatCloudWorkspaceVersion(instance.imageVersion) ?? t("shell.legacy_workspace_2");
  const latest = formatCloudWorkspaceVersion(instance.latestVersion);
  if (updateAvailable) return latest ? t("shell.connected", { version, latest }) : t("shell.connected_2", { version });
  return t("shell.connected_latest", { version });
}

function baseLines(instance: DenCloudInstance | null, updateAvailable: boolean) {
  const version = versionDisplay(instance);
  const latest = latestDisplay(instance);
  const latestSuffix = !updateAvailable && instance?.latestVersion ? ` ${t("shell.up_to_date")}` : "";
  const instanceName = instance?.instanceName?.trim() ?? "";
  return {
    computerLine: instanceName ? t("shell.computer", { instance_name: instanceName }) : null,
    versionLine: t("shell.version", { version }),
    latestLine: t("shell.latest", { latest, latest_suffix: latestSuffix }),
    backupsLine: t("shell.backups_on"),
  };
}

export function mapCloudWorkspaceState(input: {
  instance: DenCloudInstance | null;
  updating: boolean;
  accessRequired: boolean;
  requestFailed?: boolean;
  updateDeferred?: DenCloudInstanceUpdateDeferral | null;
}): CloudWorkspaceViewModel {
  const updateAvailable = cloudWorkspaceUpdateAvailable(input.instance);
  const lines = baseLines(input.instance, updateAvailable);

  if (input.accessRequired) {
    return {
      variant: "access-required",
      label: t("shell.openwork_web_plan_required"),
      tone: "amber",
      statusLine: t("shell.openwork_web_plan_required"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: true,
      pollMs: null,
    };
  }

  if (input.requestFailed) {
    return {
      variant: "unavailable",
      label: t("shell.couldnt_check_workspace"),
      tone: "amber",
      statusLine: t("shell.couldnt_check_workspace_status"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: true,
      pollMs: 5_000,
    };
  }

  if (input.instance?.status === "failed") {
    return {
      variant: "failed",
      label: t("shell.workspace_needs_attention"),
      tone: "amber",
      statusLine: t("shell.workspace_needs_attention"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: true,
      pollMs: 5_000,
    };
  }

  if (input.updating) {
    return {
      variant: "updating",
      label: t("shell.updating_your_workspace"),
      tone: "neutral",
      statusLine: t("shell.updating_your_workspace"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: false,
      pollMs: 5_000,
    };
  }

  if (!input.instance || input.instance.status === "waking") {
    return {
      variant: "waking",
      label: t("shell.waking_your_workspace"),
      tone: "neutral",
      statusLine: t("shell.waking_your_workspace"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: false,
      pollMs: 5_000,
    };
  }

  if (input.instance.status === "provisioning") {
    return {
      variant: "provisioning",
      label: t("shell.provisioning_your_workspace"),
      tone: "neutral",
      statusLine: t("shell.provisioning_your_workspace"),
      ...lines,
      updateAvailable,
      showUpdate: false,
      showRetry: false,
      pollMs: 5_000,
    };
  }

  if (updateAvailable) {
    return {
      variant: "stale",
      label: t("extensions.update_available"),
      tone: "neutral",
      statusLine: input.updateDeferred
        ? cloudWorkspaceUpdateDeferredLine(input.updateDeferred)
        : connectedStatusLine(input.instance, true),
      ...lines,
      updateAvailable,
      showUpdate: true,
      showRetry: false,
      pollMs: 60_000,
    };
  }

  const version = formatCloudWorkspaceVersion(input.instance.imageVersion) ?? formatCloudWorkspaceVersion(input.instance.latestVersion);
  return {
    variant: "ready",
    label: version ? t("shell.cloud", { version }) : t("settings.group_cloud"),
    tone: "neutral",
    statusLine: connectedStatusLine(input.instance, false),
    ...lines,
    updateAvailable,
    showUpdate: false,
    showRetry: false,
    pollMs: 60_000,
  };
}
