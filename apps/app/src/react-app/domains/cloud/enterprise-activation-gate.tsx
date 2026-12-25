/** @jsxImportSource react */
import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";

import {
  buildDenAuthUrl,
  readDenBootstrapConfig,
  setDenBootstrapConfig,
  type DenBootstrapConfig,
} from "@/app/lib/den";
import { exchangeHandoffAndSignIn } from "@/app/lib/den-handoff";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { markDesktopSignInInitiated } from "@/app/lib/den-sign-in-intent";
import { isActivationDeclinedError } from "@/app/lib/den-handoff";
import { enterpriseActivationRequired, resolvePrefilledEnterpriseServer } from "@/app/lib/enterprise-activation";
import { readDesktopDistributionInfo } from "@/app/lib/desktop";
import { parseManualAuthInput } from "@/app/lib/manual-auth-input";
import { normalizeOrganizationServerInput } from "@/app/lib/organization-server-input";
import { PageTitlebarRegion } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { openBrowserAuthUrl } from "./open-browser-auth";

function subscribeToBootstrap(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(denSettingsChangedEvent, onStoreChange);
  return () => window.removeEventListener(denSettingsChangedEvent, onStoreChange);
}

const linkingCancelledMessage = () => t("app.linking_was_cancelled");

function activationErrorMessage(error: unknown, fallback: string): string {
  if (isActivationDeclinedError(error)) {
    return linkingCancelledMessage();
  }
  return error instanceof Error ? error.message : fallback;
}

type SessionErrorSnapshot = {
  seq: number;
  message: string | null;
};

let latestSessionError: SessionErrorSnapshot = { seq: 0, message: null };
const sessionErrorListeners = new Set<() => void>();
let sessionErrorSubscribed = false;

function handleSessionErrorEvent(event: WindowEventMap[typeof denSessionUpdatedEvent]) {
  const detail = event.detail;
  if (detail?.status !== "error") return;
  latestSessionError = {
    seq: latestSessionError.seq + 1,
    message: detail.message || t("cloud.unable_to_finish_openwork_enterprise_sign_in"),
  };
  for (const listener of sessionErrorListeners) listener();
}

function subscribeToSessionErrors(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  sessionErrorListeners.add(onStoreChange);
  if (!sessionErrorSubscribed) {
    window.addEventListener(denSessionUpdatedEvent, handleSessionErrorEvent);
    sessionErrorSubscribed = true;
  }
  return () => {
    sessionErrorListeners.delete(onStoreChange);
    if (sessionErrorListeners.size === 0 && sessionErrorSubscribed) {
      window.removeEventListener(denSessionUpdatedEvent, handleSessionErrorEvent);
      sessionErrorSubscribed = false;
    }
  };
}

function readSessionErrorSnapshot() {
  return latestSessionError;
}

type PendingServerConfirmation =
  | { kind: "browser"; baseUrl: string }
  | { kind: "manual"; baseUrl: string; grant: string; pasted: string };

function useActivationBootstrap() {
  return useSyncExternalStore(subscribeToBootstrap, readDenBootstrapConfig, readDenBootstrapConfig);
}

export function useEnterpriseActivationRequired() {
  return enterpriseActivationRequired(readDesktopDistributionInfo(), useActivationBootstrap());
}

function EnterpriseActivationPage({ bootstrap }: { bootstrap: DenBootstrapConfig }) {
  const seededServer = resolvePrefilledEnterpriseServer(bootstrap);
  const [userInteracted, setUserInteracted] = useState(false);
  const [serverInput, setServerInput] = useState<string | null>(seededServer ?? "");
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingServerConfirmation | null>(
    seededServer ? { kind: "browser", baseUrl: seededServer } : null,
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [browserBusy, setBrowserBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [acknowledgedErrorSeq, setAcknowledgedErrorSeq] = useState(() => readSessionErrorSnapshot().seq);
  const [browserHandoff, setBrowserHandoff] = useState<{ baseUrl: string; url: string } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const sessionError = useSyncExternalStore(
    subscribeToSessionErrors,
    readSessionErrorSnapshot,
    readSessionErrorSnapshot,
  );
  const externalAuthError = sessionError.seq > acknowledgedErrorSeq ? sessionError.message : null;
  const activeAuthError = authError ?? externalAuthError;
  const linkingCancelled = activeAuthError === linkingCancelledMessage();
  const activeServerInput = userInteracted
    ? (serverInput ?? (linkingCancelled ? browserHandoff?.baseUrl : null) ?? "")
    : (seededServer ?? "");
  const activePendingConfirmation: PendingServerConfirmation | null = userInteracted
    ? pendingConfirmation
    : (seededServer ? { kind: "browser", baseUrl: seededServer } : null);

  const submitServer = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUserInteracted(true);
    setAcknowledgedErrorSeq(sessionError.seq);

    const pastedLink = parseManualAuthInput(activeServerInput);
    if (pastedLink?.baseUrl && pastedLink.grant) {
      const linkBaseUrl = normalizeOrganizationServerInput(pastedLink.baseUrl);
      if (linkBaseUrl) {
        setServerInput(activeServerInput);
        setPendingConfirmation({ kind: "manual", baseUrl: linkBaseUrl, grant: pastedLink.grant, pasted: activeServerInput });
        setServerError(null);
        setAuthError(null);
        setStatusMessage(t("cloud.confirm_before_continuing", { link_base_url: linkBaseUrl }));
        return;
      }
    }

    const baseUrl = normalizeOrganizationServerInput(activeServerInput);
    if (!baseUrl) {
      setServerInput(activeServerInput);
      setServerError(t("common.enter_a_valid_openwork_server_address"));
      return;
    }

    setServerInput(baseUrl);
    setPendingConfirmation({ kind: "browser", baseUrl });
    setServerError(null);
    setAuthError(null);
    setStatusMessage(t("cloud.confirm_before_continuing_2", { base_url: baseUrl }));
  };

  const exchangeConfirmedGrant = async (grant: string, baseUrl: string) => {
    setAuthBusy(true);
    setAuthError(null);
    setServerError(null);
    setStatusMessage(t("cloud.finishing_openwork_enterprise_sign_in"));
    try {
      const result = await exchangeHandoffAndSignIn(grant, {
        baseUrl,
        desktopInitiated: true,
        fallbackErrorMessage: t("cloud.openwork_enterprise_did_not_return_a_session"),
        bootstrap: {
          requireSignin: true,
          enterpriseActivation: {
            activatedAt: new Date().toISOString(),
            denBaseUrl: baseUrl,
          },
        },
      });
      if (!result.ok) {
        setStatusMessage(null);
        if (result.error === linkingCancelledMessage()) setServerInput(baseUrl);
        setAuthError(result.error);
        return;
      }
      if (enterpriseActivationRequired(readDesktopDistributionInfo(), readDenBootstrapConfig())) {
        setStatusMessage(null);
        setAuthError(t("common.unable_to_activate_openwork_enterprise_for"));
      }
    } catch (error) {
      setStatusMessage(null);
      const message = activationErrorMessage(error, t("cloud.unable_to_finish_openwork_enterprise_sign_in"));
      if (message === linkingCancelledMessage()) setServerInput(baseUrl);
      setAuthError(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const confirmServer = async () => {
    const pending = activePendingConfirmation;
    if (!pending || browserBusy || authBusy) return;

    setUserInteracted(true);
    setAcknowledgedErrorSeq(sessionError.seq);
    setPendingConfirmation(null);
    if (pending.kind === "manual") {
      setServerInput(pending.pasted);
      await exchangeConfirmedGrant(pending.grant, pending.baseUrl);
      return;
    }
    setServerInput(pending.baseUrl);

    setBrowserBusy(true);
    setServerError(null);
    setAuthError(null);
    try {
      await setDenBootstrapConfig({
        baseUrl: pending.baseUrl,
        requireSignin: true,
        ...(typeof bootstrap.requireActivation === "boolean"
          ? { requireActivation: bootstrap.requireActivation }
          : {}),
      });
      markDesktopSignInInitiated();
      const signInUrl = buildDenAuthUrl(pending.baseUrl, "sign-in");
      const status = await openBrowserAuthUrl(signInUrl);
      setBrowserHandoff({ baseUrl: pending.baseUrl, url: signInUrl });
      setLinkCopied(false);
      setServerInput(null);
      if (status === "failed") {
        setStatusMessage(null);
        setAuthError(t("cloud.we_couldnt_open_your_browser_copy_the"));
        return;
      }
      setStatusMessage(status === "opening"
        ? t("cloud.your_browser_is_taking_a_while_to")
        : t("cloud.finish_signing_in_in_your_browser_if"));
    } catch (error) {
      setStatusMessage(null);
      const message = activationErrorMessage(error, t("cloud.unable_to_save_this_openwork_server"));
      if (message === linkingCancelledMessage()) {
        setAuthError(message);
      } else {
        setServerError(message);
      }
    } finally {
      setBrowserBusy(false);
    }
  };

  const liveMessage = serverError ?? (linkingCancelled
    ? t("connect.linking_cancelled")
    : activeAuthError ?? (activePendingConfirmation ? null : statusMessage));

  return (
    <div
      className="relative min-h-dvh bg-background text-foreground"
      data-state="enterprise-activation"
      data-testid="enterprise-activation-root"
    >
      <PageTitlebarRegion />

      <div
        className="relative z-10 flex min-h-dvh items-center justify-center px-6 py-16"
        data-testid="enterprise-activation-foreground"
      >
        <section
          className="w-full max-w-[720px] rounded-3xl border border-border bg-background px-8 pb-12 pt-10 sm:px-16 sm:pb-16 sm:pt-14"
          data-testid="enterprise-activation-card"
        >
          <div className="flex items-center gap-2.5">
            <img
              src={resolveExtensionIconSrc("/openwork-mark.svg")}
              alt=""
              width={26}
              height={26}
              className="max-h-[26px] shrink-0 object-contain object-left dark:invert"
              aria-hidden="true"
            />
            <span className="text-[15px] font-semibold tracking-tight text-foreground">
              OpenWork Enterprise
            </span>
          </div>

          <div className="mt-10 flex flex-col gap-2.5 sm:mt-14">
            <h1 className="text-[30px] font-semibold leading-[38px] tracking-[-0.03em] text-foreground sm:text-[38px] sm:leading-[46px]">
              {t("cloud.link_this_app_to_your_organization")}
            </h1>
            <p className="text-[15px] leading-[23px] text-muted-foreground">
              {t("cloud.enter_your_workspace_address_the_page_where")}
            </p>
          </div>

          <div className="mt-11 flex flex-col gap-4">
            {activePendingConfirmation ? null : (
              <form className="space-y-2" onSubmit={submitServer}>
                <label
                  className="text-sm font-medium text-foreground"
                  htmlFor="organization-server-input"
                >
                  {browserHandoff ? t("cloud.sign_in_code_or_workspace_address") : t("cloud.workspace_address")}
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="organization-server-input"
                    data-testid="organization-server-input"
                    value={activeServerInput}
                    onChange={(event) => {
                      setUserInteracted(true);
                      setServerInput(event.currentTarget.value);
                    }}
                    placeholder={browserHandoff ? t("cloud.paste_the_sign_in_code_from_your") : "openwork.acme.com"}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={browserBusy || authBusy}
                    aria-invalid={serverError ? true : undefined}
                  />
                  <Button
                    type="submit"
                    className="sm:min-w-40"
                    disabled={browserBusy || authBusy}
                    data-testid="organization-server-continue"
                  >
                    {t("extensions.add_picker_continue")}
                  </Button>
                </div>
                {browserHandoff ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs leading-5 text-muted-foreground">
                    <span>{t("cloud.browser_didnt_open_2")}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="organization-copy-sign-in-link"
                      onClick={() => {
                        void navigator.clipboard?.writeText(browserHandoff.url).then(
                          () => setLinkCopied(true),
                          () => setLinkCopied(false),
                        );
                      }}
                    >
                      {linkCopied ? t("agents.artifact_link_copied") : t("den.copy_signin_link")}
                    </Button>
                  </div>
                ) : null}
              </form>
            )}

            {activePendingConfirmation ? (
              <section className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
                <p className="text-sm leading-6 text-foreground">
                  {t("cloud.connect_this_app_to")} <strong className="break-all font-semibold">{activePendingConfirmation.baseUrl}</strong>{t("cloud.this_signs_you_in_with_that_organization")}
                </p>
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setUserInteracted(true);
                      setAcknowledgedErrorSeq(sessionError.seq);
                      setServerInput(
                        activePendingConfirmation.kind === "manual"
                          ? activePendingConfirmation.pasted
                          : activePendingConfirmation.baseUrl,
                      );
                      setPendingConfirmation(null);
                      setStatusMessage(null);
                    }}
                    disabled={browserBusy || authBusy}
                  >
                    {t("common.back")}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => void confirmServer()}
                    disabled={browserBusy || authBusy}
                    data-testid="organization-server-confirm"
                  >
                    {activePendingConfirmation.kind === "browser"
                      ? t("cloud.continue_in_browser")
                      : t("cloud.confirm_and_finish_sign_in")}
                  </Button>
                </div>
              </section>
            ) : null}

            <div className="min-h-5 text-xs leading-5" aria-live="polite" role="status">
              {liveMessage ? (
                <span className={serverError || (activeAuthError && !linkingCancelled) ? "text-destructive" : "text-muted-foreground"}>
                  {liveMessage}
                </span>
              ) : null}
            </div>

          </div>
        </section>
      </div>
    </div>
  );
}

export function EnterpriseActivationGate({ children }: { children: ReactNode }) {
  const bootstrap = useActivationBootstrap();
  return enterpriseActivationRequired(readDesktopDistributionInfo(), bootstrap)
    ? <EnterpriseActivationPage bootstrap={bootstrap} />
    : children;
}
