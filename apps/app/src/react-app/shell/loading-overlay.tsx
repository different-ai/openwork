/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import type { RecoveryActionResult, RecoveryRelease } from "@/app/lib/desktop";
import type { DenAppVersionMetadata, DenDesktopConfig } from "@/app/lib/den";
import { readFreshDenAppVersionMetadata } from "@/app/lib/version-gate";
import { useDesktopConfig } from "@/react-app/domains/cloud/desktop-config-provider";
import { bootOverlayCanHide, useBootState, useBootOverlayVisible } from "./boot-state";
import { useCloudWorkspaceStatus } from "./cloud-workspace-overlay";
import { shouldSuppressBootOverlayForGateway } from "./cloud-workspace-status";
import { OwDotTicker } from "./dot-ticker";
import { useOrgOnboardingOnScreen } from "./org-onboarding-visibility";
import { t } from "@/i18n";

async function loadRecoveryPolicy(
  refreshDesktopConfig: () => Promise<DenDesktopConfig>,
): Promise<{ metadata: DenAppVersionMetadata; policy: DenDesktopConfig } | null> {
  const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 10_000));
  return Promise.race([
    Promise.all([readFreshDenAppVersionMetadata(), refreshDesktopConfig()])
      .then(([metadata, policy]) => ({ metadata, policy }))
      .catch(() => null),
    timeout,
  ]);
}

export function LoadingOverlay() {
  const { pathname } = useLocation();
  const permissionsOnScreen = /^(?:\/workspace\/[^/]+)?\/settings\/permissions(?:\/|$)/.test(pathname);
  const visible = useBootOverlayVisible();
  const { phase, routeReady, startupComposerMounted, message, detail, error } = useBootState();
  const cloudWorkspace = useCloudWorkspaceStatus();
  const orgOnboardingOnScreen = useOrgOnboardingOnScreen();
  const suppressForGateway = shouldSuppressBootOverlayForGateway({
    gatewayMode: cloudWorkspace.gatewayMode,
    signedIn: cloudWorkspace.visible,
    variant: cloudWorkspace.viewModel.variant,
  });
  const { config: desktopPolicy, refreshFresh: refreshDesktopPolicy } = useDesktopConfig();
  const [releases, setReleases] = useState<RecoveryRelease[]>([]);
  const [showPicker, setShowPicker] = useState(false);
  const [actionState, setActionState] = useState<string | null>(null);
  const engineTimedOut = error?.startsWith("Timeout waiting for OpenCode server after ");

  useEffect(() => {
    if (!error) return;
    let cancelled = false;
    const bridge = window.__OPENWORK_ELECTRON__?.recovery;
    if (!bridge?.list) return;
    const cachedPolicy = {
      versions: [],
      minimumVersion: "0.0.0",
      ...(Array.isArray(desktopPolicy.allowedDesktopVersions)
        ? { allowedVersions: desktopPolicy.allowedDesktopVersions }
        : {}),
    };
    void bridge.list(cachedPolicy)
      .then((result) => {
        if (!cancelled && result.ok) setReleases(result.releases);
      })
      .catch(() => undefined);
    if (window.__openworkRecoveryControl) {
      return () => {
        cancelled = true;
      };
    }
    void loadRecoveryPolicy(refreshDesktopPolicy)
      .then((fresh) => fresh ? bridge.list?.({
        versions: fresh.metadata.publishedDesktopVersions,
        minimumVersion: fresh.metadata.minAppVersion,
        ...(Array.isArray(fresh.policy.allowedDesktopVersions)
          ? { allowedVersions: fresh.policy.allowedDesktopVersions }
          : {}),
      }) : null)
      .then((result) => {
        if (!cancelled && result?.ok) setReleases(result.releases);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [desktopPolicy, error, refreshDesktopPolicy]);

  const runRecovery = async (action: (() => Promise<RecoveryActionResult>) | undefined) => {
    if (!action) return;
    setActionState(t("shell.preparing_verified_recovery"));
    try {
      const result = await action();
      setActionState(result.ok
        ? result.message ?? t("shell.recovery_is_ready")
        : result.reason ?? t("shell.recovery_could_not_be_started_please_retry"));
    } catch {
      setActionState(t("shell.recovery_could_not_be_started_please_retry"));
    }
  };

  const useRelease = window.__OPENWORK_ELECTRON__?.recovery?.use;

  if (!visible || ((permissionsOnScreen || suppressForGateway || orgOnboardingOnScreen) && !error)) return null;

  if (startupComposerMounted && !error) {
    return (
      <div role="status" data-testid="desktop-startup-drafting" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 text-center text-xs text-dls-secondary">
        <span className="rounded-md bg-dls-surface px-3 py-2">
          {t("shell.you_can_send_when_its_ready", { detail: detail || t("session.preparing_workspace") })}
          <button type="button" className="pointer-events-auto ml-2 text-dls-primary underline" onClick={() => window.location.reload()}>
            {t("agents.desktop_reload")}
          </button>
        </span>
      </div>
    );
  }

  const fading = bootOverlayCanHide(phase, routeReady);
  const primary = "rounded-md bg-dls-accent px-3 py-2 font-medium text-[var(--dls-accent-fg)] disabled:opacity-50";
  const secondary = "rounded-md border border-dls-border px-3 py-2 font-medium text-dls-primary disabled:opacity-50";

  return (
    <div
      className={`pointer-events-auto fixed inset-0 z-[1000] flex items-center justify-center bg-dls-surface transition-opacity duration-[160ms] ${
        fading ? "opacity-0" : "opacity-100"
      }`}
      aria-live="polite"
      aria-busy={!fading && !error}
      role="status"
    >
      <div className="flex w-full max-w-[320px] flex-col items-center gap-4 px-6 text-center">
        {error ? (
          <div className="flex w-full flex-col gap-3 text-[12px] leading-5">
            <div className="text-base font-medium text-dls-primary">
              {engineTimedOut ? t("shell.openwork_couldnt_start_in_time") : t("shell.openwork_couldnt_start")}
            </div>
            <div className="text-dls-secondary">
              {engineTimedOut
                ? t("shell.your_computer_may_be_busy_try_opening")
                : t("shell.reload_to_try_again_or_return_to")}
            </div>
            <button
              type="button"
              className={engineTimedOut ? primary : secondary}
              onClick={() => window.location.reload()}
            >
              {engineTimedOut ? t("common.try_again") : t("agents.desktop_reload")}
            </button>
            <button
              type="button"
              disabled={!releases.some((release) => release.marking === "previous")}
              className={engineTimedOut ? secondary : primary}
              onClick={() => void runRecovery(window.__OPENWORK_ELECTRON__?.recovery?.restorePrevious)}
            >
              {t("shell.restore_previous_version")}
            </button>
            <button
              type="button"
              className="rounded-md border border-dls-border px-3 py-2 font-medium text-dls-primary"
              onClick={() => setShowPicker((value) => !value)}
            >
              {t("shell.pick_another_version")}
            </button>
            {showPicker ? (
              <div className="flex flex-col gap-2">
                {releases.map((release) => (
                  <div key={release.id} className="flex items-center gap-2">
                    {release.marking === "current" ? (
                      <div className="flex-1 rounded-md border border-dls-border px-3 py-2 text-left text-dls-secondary">
                        {release.version}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="flex-1 rounded-md border border-dls-border px-3 py-2 text-left text-dls-primary"
                        onClick={() => void runRecovery(
                          useRelease
                            ? () => useRelease(release.id)
                            : undefined,
                        )}
                      >
                        {t("shell.use_2", { version: release.version })}
                      </button>
                    )}
                    {release.marking ? <span className="text-dls-secondary">{release.marking}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}
            {actionState ? <div className="text-dls-secondary">{actionState}</div> : null}
            <details className="text-left text-dls-secondary">
              <summary className="cursor-pointer">{t("mcp.technical_details")}</summary>
              <div className="mt-2 break-words" data-testid="boot-error-detail">{error}</div>
            </details>
          </div>
        ) : (
          <>
            <OwDotTicker size="md" />
            <div className="text-[12px] leading-5 text-dls-secondary">
              {phase === "starting-engine" && detail ? detail : message || t("session.preparing_workspace")}
            </div>
            <button
              type="button"
              className="rounded-md border border-dls-border px-3 py-2 text-sm font-medium text-dls-primary"
              onClick={() => window.location.reload()}
            >
              {t("agents.desktop_reload")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
