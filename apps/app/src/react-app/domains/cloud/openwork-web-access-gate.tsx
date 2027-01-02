/** @jsxImportSource react */
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, ArrowUpRight } from "lucide-react";

import {
  clearDenSession,
  createDenClient,
  readDenSettings,
} from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime";
import { Button } from "@/components/ui/button";
import { retryHostedWebRuntime, useHostedWebRuntime, useHostedWebRuntimeFailure } from "@/react-app/kernel/hosted-web-runtime";
import { usePlatform } from "@/react-app/kernel/platform";
import { WebStartupScreen } from "@/react-app/shell/workspace-startup-status";
import { useDenAuth } from "./den-auth-provider";
import {
  resolveOpenWorkWebAccessGateState,
  type OpenWorkWebAccessCheck,
  type OpenWorkWebAccessGateState,
} from "./openwork-web-access-state";

export {
  resolveOpenWorkWebAccessGateState,
  type OpenWorkWebAccessCheck,
  type OpenWorkWebAccessGateState,
} from "./openwork-web-access-state";

function readDenSettingsSnapshot() {
  const settings = readDenSettings();
  return JSON.stringify({
    baseUrl: settings.baseUrl,
    authToken: settings.authToken ?? "",
    activeOrgId: settings.activeOrgId ?? "",
    activeOrgName: settings.activeOrgName ?? "",
  });
}

function subscribeToDenSettings(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(denSettingsChangedEvent, onStoreChange);
  return () => window.removeEventListener(denSettingsChangedEvent, onStoreChange);
}

export function denWebBillingUrl(baseUrl: string) {
  try {
    return new URL("/dashboard/web", baseUrl).toString();
  } catch {
    return baseUrl;
  }
}

export function OpenWorkWebAccessGateScreen(props: {
  state: Exclude<OpenWorkWebAccessGateState, "inactive" | "granted">;
  organizationName: string;
  onManageAccess: () => void;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  const checking = props.state === "checking";
  const denied = props.state === "denied";
  const notAssigned = props.state === "not_assigned";
  const unavailable = props.state === "chat_unavailable";
  const organizationName = props.organizationName || "this organization";

  if (checking) return <WebStartupScreen message="Checking workspace access…" />;

  return (
    <main
      className="flex min-h-dvh items-center justify-center bg-background px-6 py-16 text-foreground"
      data-testid="openwork-web-access-gate"
      data-state={props.state}
    >
      <section className="w-full min-w-0 max-w-lg rounded-[24px] border border-border bg-background p-5 shadow-[var(--dls-card-shadow)] sm:p-9">
        <div className="flex flex-col items-start gap-4 sm:flex-row">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-muted/40">
            <AlertTriangle className="size-5 text-amber-11" aria-hidden="true" />
          </div>
          <div className="min-w-0 max-w-full flex-1 [overflow-wrap:anywhere]">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              OpenWork Web
            </p>
            <h1 className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.03em]">
              {unavailable ? "Cloud chats aren’t available"
                  : notAssigned
                  ? "Ask an admin for OpenWork Web"
                  : denied
                  ? "OpenWork Web access is required"
                   : "Couldn’t check access"}
            </h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              {unavailable ? `We couldn’t open chat for ${organizationName}. Try again or sign in with another account.`
                  : notAssigned
                  ? `${organizationName} uses OpenWork Web, but it isn't turned on for you. An admin can turn it on for you from Members in Den.`
                  : denied
                  ? `${organizationName} does not have an active OpenWork Web subscription or complimentary admin grant.`
                   : `We couldn’t load settings for ${organizationName}. Try again to open your work.`}
            </p>
          </div>
        </div>

        {!checking ? (
          <div className="mt-7 flex flex-wrap items-center gap-2">
            {denied ? (
              <Button type="button" onClick={props.onManageAccess}>
                Manage access in Den
                <ArrowUpRight className="size-4" aria-hidden="true" />
              </Button>
            ) : notAssigned ? null : (
              <Button type="button" onClick={props.onRetry}>Retry</Button>
            )}
            {denied || notAssigned ? (
              <Button type="button" variant={notAssigned ? "default" : "outline"} onClick={props.onRetry}>Check again</Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={props.onSignOut}>Sign out</Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

export function OpenWorkWebAccessGate({ children }: { children: ReactNode }) {
  const denAuth = useDenAuth();
  const platform = usePlatform();
  const gatewayMode = isOpenworkGatewayRuntime();
  const settingsSnapshot = useSyncExternalStore(
    subscribeToDenSettings,
    readDenSettingsSnapshot,
    readDenSettingsSnapshot,
  );
  const settings = useMemo(() => readDenSettings(), [settingsSnapshot]);
  const authToken = settings.authToken?.trim() ?? "";
  const organizationId = settings.activeOrgId?.trim() ?? "";
  const principalId = denAuth.verifiedIdentity?.principalId.trim() ?? "";
  const verifiedOrganizationId = denAuth.verifiedIdentity?.organizationId.trim() ?? "";
  const expectedScope =
    gatewayMode
    && authToken
    && organizationId
    && principalId
    && verifiedOrganizationId === organizationId
      ? `${principalId}\u0000${organizationId}\u0000${authToken}`
      : null;
  const [check, setCheck] = useState<OpenWorkWebAccessCheck | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!gatewayMode || typeof window === "undefined") return;
    const checkAgain = () => setRetry((value) => value + 1);
    window.addEventListener("focus", checkAgain);
    return () => window.removeEventListener("focus", checkAgain);
  }, [gatewayMode]);

  useEffect(() => {
    if (!expectedScope || denAuth.status !== "signed_in") return;

    let cancelled = false;
    const client = createDenClient({ baseUrl: settings.baseUrl, token: authToken });
    void client.getOpenWorkWebAccess(organizationId).then(
      (access) => {
        if (cancelled) return;
        setCheck({
          scope: expectedScope,
          state: !access.hasAccess ? "denied" : access.memberHasAccess ? "granted" : "not_assigned",
          accessSource: access.accessSource,
          memberCanChat: access.memberCanChat,
          chatReady: access.chatReady,
        });
      },
      () => {
        if (cancelled) return;
        setCheck({ scope: expectedScope, state: "error", accessSource: null });
      },
    );

    return () => {
      cancelled = true;
    };
  }, [authToken, denAuth.status, expectedScope, organizationId, retry, settings.baseUrl]);

  const runtime = useHostedWebRuntime();
  const runtimeFailed = useHostedWebRuntimeFailure();
  const accessState = resolveOpenWorkWebAccessGateState({
    gatewayMode,
    authStatus: denAuth.status,
    authToken,
    organizationId,
    verifiedIdentity: denAuth.verifiedIdentity,
    expectedScope,
    check,
    chatRuntime: runtime === "cloud",
  });
  const state = runtimeFailed ? "error"
    : runtime === "pending" && accessState !== "error" && accessState !== "inactive" ? "checking" : accessState;

  if (state === "inactive" || state === "granted") return children;

  const signOut = () => {
    if (authToken) {
      void createDenClient({ baseUrl: settings.baseUrl, token: authToken }).signOut().catch(() => undefined);
    }
    clearDenSession();
    void denAuth.refresh();
  };

  return (
    <OpenWorkWebAccessGateScreen
      state={state}
      organizationName={settings.activeOrgName?.trim() ?? ""}
      onManageAccess={() => platform.openLink(denWebBillingUrl(settings.baseUrl))}
      onRetry={() => {
        retryHostedWebRuntime();
        if (denAuth.status === "unavailable") void denAuth.refresh();
        setRetry((value) => value + 1);
      }}
      onSignOut={signOut}
    />
  );
}
