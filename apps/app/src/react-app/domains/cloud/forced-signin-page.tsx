/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";
import { useOnboardingStep } from "../../shell/use-onboarding-step";
import { captureOnboardingEvent } from "../../../app/lib/analytics";

import { t } from "../../../i18n";
import {
  buildDenAuthUrl,
  clearDenSession,
  DEFAULT_DEN_BASE_URL,
  denOriginComparisonKey,
  normalizeDenBaseUrl,
  readDenBootstrapConfig,
  readDenSettings,
  resolveDenBaseUrls,
  type DenBootstrapConfig,
} from "../../../app/lib/den";
import { markDesktopSignInInitiated } from "../../../app/lib/den-sign-in-intent";
import { clearSignInReturnTarget } from "../../../app/lib/den-sign-in-return";
import { exchangeHandoffAndSignIn } from "../../../app/lib/den-handoff";
import { parseManualAuthInput } from "../../../app/lib/manual-auth-input";
import { normalizeOrganizationServerInput } from "../../../app/lib/organization-server-input";
import {
  denSessionUpdatedEvent,
  type DenSessionUpdatedDetail,
} from "../../../app/lib/den-session-events";
import { usePlatform } from "../../kernel/platform";
import { useBootState } from "../../shell/boot-state";
import { useDenAuth } from "./den-auth-provider";
import { useDesktopConfig } from "./desktop-config-provider";
import { applyBrandAppName, readDesktopDistributionInfo } from "../../../app/lib/desktop";
import { DenSignInSurface } from "./den-signin-surface";
import { tryOpenBrowserAuthUrl } from "./open-browser-auth";
import { saveControlPlaneUrl } from "../settings/cloud/control-plane-url";
import { isHostedPhone } from "@/app/lib/gateway-runtime";
import { useDeploymentFeatures } from "../../kernel/use-deployment-feature";
import type { ComponentType, Ref } from "react";

export type ForcedSigninPageProps = {
  developerMode: boolean;
  updateNotice?: string | null;
  phoneWelcome?: ComponentType<{
    name: string; logo?: string | null; onContinue: (mode: "sign-in" | "sign-up") => void;
    error?: string | null; busy: boolean; ref?: Ref<HTMLDivElement>;
  }>;
};

function signinWebBaseUrl(baseUrl: string | null | undefined, activation: DenBootstrapConfig["enterpriseActivation"]) {
  const savedBaseUrl = baseUrl || DEFAULT_DEN_BASE_URL;
  const savedUrl = normalizeDenBaseUrl(savedBaseUrl);
  const webUrl = normalizeDenBaseUrl(activation?.denBaseUrl);
  if (!savedUrl || !webUrl) return savedBaseUrl;

  const saved = new URL(savedUrl);
  const web = new URL(webUrl);
  const apiUrl = activation && "denApiBaseUrl" in activation && typeof activation.denApiBaseUrl === "string"
    ? normalizeDenBaseUrl(activation.denApiBaseUrl)
    : null;
  if (apiUrl && saved.origin === new URL(apiUrl).origin) return webUrl;
  if (saved.hostname === `api.${web.hostname}` && saved.protocol === web.protocol && saved.port === web.port) {
    return webUrl;
  }
  return savedBaseUrl;
}

export function ForcedSigninPage({ developerMode, updateNotice, phoneWelcome: PhoneWelcome }: ForcedSigninPageProps) {
  const signinRef = useOnboardingStep("signin");
  const platform = usePlatform();
  const denAuth = useDenAuth();
  const desktopConfig = useDesktopConfig();
  const { markRouteReady } = useBootState();

  const bootstrap = readDenBootstrapConfig();
  const appName = bootstrap.brandAppName?.trim() || "OpenWork";
  const initialBaseUrl = signinWebBaseUrl(readDenSettings().baseUrl, bootstrap.enterpriseActivation);

  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);
  const [baseUrlDraft, setBaseUrlDraft] = useState(initialBaseUrl);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [baseUrlBusy, setBaseUrlBusy] = useState(false);
  const [manualAuthOpen, setManualAuthOpen] = useState(false);
  const [manualAuthInput, setManualAuthInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [signinFallbackUrl, setSigninFallbackUrl] = useState<string | null>(null);
  const canReturn = isHostedPhone() && new URL(buildDenAuthUrl(baseUrl, "sign-in")).searchParams.has("webAuth");
  const phone = useDeploymentFeatures(features => features.cloudChats === true, canReturn);
  const phoneEntry = !!PhoneWelcome && canReturn && phone.data === true && !phone.isError;

  useEffect(() => {
    document.title = appName;
    void applyBrandAppName(appName).catch(() => null);
  }, [appName]);

  const openControlPlane = useCallback(() => {
    platform.openLink(resolveDenBaseUrls(baseUrl).baseUrl);
  }, [baseUrl, platform]);

  const openBrowserAuth = useCallback(
    (mode: "sign-in" | "sign-up") => {
      captureOnboardingEvent("onboarding_signin_selected", { choice: mode === "sign-in" ? "sign_in" : "sign_up" });
      const url = buildDenAuthUrl(baseUrl, mode);
      clearSignInReturnTarget();
      markDesktopSignInInitiated();
      if (phoneEntry) {
        const handoff = new URL(url);
        handoff.searchParams.set("prompt", "select_account");
        window.location.assign(handoff.href);
        return;
      }
      setSigninFallbackUrl(url);
      setStatusMessage(
        mode === "sign-up"
          ? t("den.status_browser_signup")
          : t("den.status_browser_signin"),
      );
      setAuthError(null);
      void tryOpenBrowserAuthUrl(url).then((opened) => {
        if (opened) return;
        captureOnboardingEvent("onboarding_signin_failed", { reason: "browser_open_failed" });
        setStatusMessage(null);
        setManualAuthOpen(true);
      });
    },
    [baseUrl, phoneEntry],
  );

  const exchangeGrant = useCallback(async (grant: string, nextBaseUrl: string) => {
    clearSignInReturnTarget();
    setAuthBusy(true);
    setAuthError(null);
    setStatusMessage(t("den.signing_in"));

    try {
      const result = await exchangeHandoffAndSignIn(grant, {
        baseUrl: nextBaseUrl,
        desktopInitiated: true,
        fallbackErrorMessage: t("den.error_no_token"),
        ...(readDesktopDistributionInfo().flavor === "enterprise"
          ? {
              bootstrap: {
                requireSignin: true,
                enterpriseActivation: {
                  activatedAt: new Date().toISOString(),
                  denBaseUrl: nextBaseUrl,
                },
              },
            }
          : {}),
      });
      if (!result.ok) {
        return false;
      }

      if (developerMode) {
        setBaseUrl(nextBaseUrl);
        setBaseUrlDraft(nextBaseUrl);
      }

      setSigninFallbackUrl(null);
      setManualAuthInput("");
      setManualAuthOpen(false);
      return true;
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : t("den.error_signin_failed"),
      );
      return false;
    } finally {
      setAuthBusy(false);
    }
  }, [developerMode]);

  const submitManualAuth = useCallback(async () => {
    const parsed = parseManualAuthInput(manualAuthInput);
    if (!parsed || authBusy) {
      if (!parsed) {
        setAuthError(t("den.error_paste_valid_code"));
      }
      return;
    }

    if (parsed.baseUrl && denOriginComparisonKey(parsed.baseUrl) !== denOriginComparisonKey(baseUrl)) {
      let pastedOrigin = parsed.baseUrl;
      try {
        pastedOrigin = new URL(parsed.baseUrl).origin;
      } catch {
      }
      setBaseUrlDraft(parsed.baseUrl);
      setAuthError(t("den.error_signin_link_other_server", { origin: pastedOrigin }));
      return;
    }

    const nextBaseUrl = parsed.baseUrl ?? baseUrl;
    return exchangeGrant(parsed.grant, nextBaseUrl);
  }, [authBusy, baseUrl, exchangeGrant, manualAuthInput]);

  useEffect(() => {
    if (typeof window === "undefined" || authBusy) return;

    const url = new URL(window.location.href);
    const grant = url.searchParams.get("grant")?.trim() ?? "";
    if (!grant) return;

    url.searchParams.delete("grant");
    window.history.replaceState(
      window.history.state,
      document.title,
      `${url.pathname}${url.search}${url.hash}`,
    );

    void exchangeGrant(grant, baseUrl);
  }, [authBusy, baseUrl, exchangeGrant]);

  const applyBaseUrl = useCallback(async (
    value?: string,
    savedMessage = t("den.status_base_url_updated"),
  ) => {
    const serverOrigin = normalizeOrganizationServerInput(value ?? baseUrlDraft);
    const normalized = serverOrigin ? normalizeDenBaseUrl(serverOrigin) : null;
    if (!normalized) {
      setBaseUrlError(t("den.error_base_url"));
      return false;
    }

    const resolved = resolveDenBaseUrls(normalized);
    setBaseUrlBusy(true);

    try {
      const persisted = await saveControlPlaneUrl(resolved.baseUrl);
      if (!persisted) {
        setBaseUrlError(t("den.error_base_url"));
        return false;
      }

      const signinBaseUrl = signinWebBaseUrl(persisted.baseUrl, persisted.enterpriseActivation);
      setBaseUrlError(null);
      setBaseUrl(signinBaseUrl);
      setBaseUrlDraft(signinBaseUrl);
      clearDenSession({ includeBaseUrls: false });
      setAuthError(null);
      setStatusMessage(savedMessage);
      void desktopConfig.refresh();
      void denAuth.refresh();
      return true;
    } catch (error) {
      setBaseUrlError(
        error instanceof Error
          ? error.message
          : t("den.error_base_url"),
      );
      return false;
    } finally {
      setBaseUrlBusy(false);
    }
  }, [baseUrlDraft, denAuth, desktopConfig]);

  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handler = (event: Event) => {
      const customEvent = event as CustomEvent<DenSessionUpdatedDetail>;
      const nextBaseUrl = signinWebBaseUrl(
        customEvent.detail?.baseUrl?.trim() || readDenSettings().baseUrl,
        readDenBootstrapConfig().enterpriseActivation,
      );
      setBaseUrl(nextBaseUrl);
      setBaseUrlDraft(nextBaseUrl);

      if (customEvent.detail?.status === "success") {
        setAuthError(null);
        setSigninFallbackUrl(null);
        const email = customEvent.detail.email?.trim();
        setStatusMessage(
          email
            ? t("den.status_cloud_signed_in_as", { email })
            : t("den.status_cloud_signin_done"),
        );
      } else if (customEvent.detail?.status === "error") {
        setAuthError(
          customEvent.detail.message?.trim() || t("den.error_signin_failed"),
        );
      }
    };

    window.addEventListener(denSessionUpdatedEvent, handler as EventListener);
    return () => {
      window.removeEventListener(
        denSessionUpdatedEvent,
        handler as EventListener,
      );
    };
  }, []);

  if (phoneEntry) return <PhoneWelcome ref={signinRef} name={appName} logo={bootstrap.brandLogoUrl}
    onContinue={openBrowserAuth} busy={authBusy || denAuth.status === "checking"} error={authError ?? denAuth.error} />;

  return (
    <DenSignInSurface
      ref={signinRef}
      variant="fullscreen"
      appName={appName}
      logoUrl={bootstrap.brandLogoUrl ?? null}
      developerMode={developerMode}
      baseUrl={baseUrl}
      baseUrlDraft={baseUrlDraft}
      baseUrlError={baseUrlError}
      statusMessage={statusMessage ?? updateNotice ?? null}
      signinFallbackUrl={signinFallbackUrl}
      authError={authError ?? denAuth.error}
      authBusy={authBusy}
      baseUrlBusy={baseUrlBusy}
      sessionBusy={denAuth.status === "checking"}
      manualAuthOpen={manualAuthOpen}
      manualAuthInput={manualAuthInput}
      organizationServerBusy={baseUrlBusy}
      organizationServerError={baseUrlError}
      organizationServerUrl={baseUrl}
      onBaseUrlDraftInput={setBaseUrlDraft}
      onOrganizationServerSave={(url) => applyBaseUrl(url, t("welcome.organization_server_saved"))}
      onResetBaseUrl={() => setBaseUrlDraft(baseUrl)}
      onApplyBaseUrl={() => {
        void applyBaseUrl();
      }}
      onOpenControlPlane={openControlPlane}
      onOpenBrowserAuth={openBrowserAuth}
      onToggleManualAuth={() => {
        setManualAuthOpen((value) => !value);
        setAuthError(null);
      }}
      onManualAuthInput={setManualAuthInput}
      onSubmitManualAuth={() => {
        void submitManualAuth();
      }}
    />
  );
}
