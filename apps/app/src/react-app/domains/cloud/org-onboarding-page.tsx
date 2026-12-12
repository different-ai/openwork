/** @jsxImportSource react */
import { useControlPlaneDisplay } from "@/react-app/infra/control-plane-display";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import {
  ArrowRight,
  ArrowUpRightIcon,
  Check,
  CheckCircle2,
  CircleAlert,
} from "lucide-react";
import {
  BuildingOffice2Icon,
  CloudIcon,
  Square3Stack3DIcon,
} from "@heroicons/react/24/solid";

import {
  clearDenSession,
  createDenClient,
  readDenBootstrapConfig,
  readDenSettings,
  resolveDenBaseUrls,
  selectDenActiveOrganization,
  setDenBootstrapConfig,
  type DenDesktopConfig,
  type DenOrgLlmProvider,
  type DenOrgMarketplace,
  type DenOrgSummary,
} from "@/app/lib/den";
import { applyBrandAppName, applyBrandIcon, relaunchDesktopApp } from "@/app/lib/desktop";
import {
  isAlphaChannelAllowedByDesktopConfig,
  isAlphaUpdateAllowed,
  resolveFreshStableDesktopUpdate,
} from "@/app/lib/version-gate";
import {
  DEN_HANDOFF_AUTO_CONTINUE_KEY,
  exchangeHandoffAndSignIn,
} from "@/app/lib/den-handoff";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { parseManualAuthInput } from "@/app/lib/manual-auth-input";
import { clearOrgSelectionPending, readOrgSelectionPending } from "@/app/lib/den-sign-in-intent";
import { completeSignInReturn } from "./sign-in-return";
import { usePlatform } from "../../kernel/platform";
import { useBootState } from "../../shell/boot-state";
import { resolveModelDisplayName, resolveProviderDisplayName } from "@/app/utils";
import { ProviderIcon } from "../../design-system/provider-icon";
import { writeStoredDefaultModel } from "../../kernel/model-config";
import { orgOnboardingVisibilityEvent } from "../../shell/reload-coordinator";
import { setOrgOnboardingOnScreen } from "../../shell/org-onboarding-visibility";
import {
  Page,
  PageBackground,
  PageContainer,
  PageContent,
  PageDescription,
  PageFooter,
  PageHeader,
  PageLoading,
  PageLoadingDescription,
  PageLoadingSpinner,
  PageTitle,
  PageTitlebarRegion,
} from "@/components/page";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { ScrollArea, ScrollAreaViewport } from "@/components/ui/scroll-area";
import { Field, FieldLabel, FieldTitle } from "@/components/ui/field"
import {
  RadioGroup,
  RadioGroupItem,
} from "@/components/ui/radio-group"
import { useOrgListWindow } from "./use-org-list-window";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { initialOrgOnboardingSelectionState, resolveOrgOnboardingExit, resolveOrgOnboardingPostListStep } from "./org-onboarding-selection";
export { initialOrgOnboardingSelectionState, resolveOrgOnboardingPostListStep } from "./org-onboarding-selection";
import { useDesktopConfig } from "./desktop-config-provider";
import {
  hasWorkspaceBranding,
  workspaceBrandingFingerprint,
} from "./workspace-branding-restart";

import { useOnboardingStep } from "../../shell/use-onboarding-step";
import { captureOnboardingEvent, updateAnalytics } from "../../../app/lib/analytics";

const RELOAD_AFTER_ONBOARDING_KEY = "openwork.reloadAfterOrgOnboarding";
const APPLIED_BRANDING_FINGERPRINT_KEY = "openwork.den.appliedBrandingFingerprint";
const BRANDING_RESTART_RESUME_KEY = "openwork.den.brandingRestartResume";

type BrandingRestartState = {
  fingerprint: string;
  stagedUpdate: { currentVersion: string | null; targetVersion: string | null } | null;
  warning: string | null;
  updateWarning?: string;
};

type OnboardingUpdaterBridge = NonNullable<Window["__OPENWORK_ELECTRON__"]>["updater"];

declare global {
  interface Window {
    __openworkOnboardingUpdaterEvalBridge?: OnboardingUpdaterBridge;
  }
}

function onboardingUpdaterBridge(): OnboardingUpdaterBridge | undefined {
  if (import.meta.env.DEV && window.__openworkOnboardingUpdaterEvalBridge) {
    return window.__openworkOnboardingUpdaterEvalBridge;
  }
  return window.__OPENWORK_ELECTRON__?.updater;
}

export async function stageOnboardingUpdate(
  desktopConfig: DenDesktopConfig,
): Promise<BrandingRestartState["stagedUpdate"]> {
  const updater = onboardingUpdaterBridge();
  if (!updater?.getChannel || !updater.check || !updater.download) return null;

  const check = updateAnalytics.attempt("onboarding");
  let currentVersion: string | null = null;
  let targetVersion: string | undefined;
  let downloadAttempt: ReturnType<typeof updateAnalytics.attempt> | undefined;
  let policyReadFailed = false;
  const rejectUnreadable = (reason: "timeout" | "unreadable") => {
    policyReadFailed = true;
    throw new Error(t(reason === "timeout" ? "settings.updates_policy_read_error" : "settings.updates_policy_unreadable"));
  };
  try {
    const channelState = await updater.getChannel();
    currentVersion = channelState.currentVersion;
    if (channelState.policyReadError) {
      updateAnalytics.checkFailed(currentVersion, check, channelState);
      rejectUnreadable(channelState.policyReadError);
    }
    if (channelState.managed || channelState.pending) {
      updateAnalytics.checked(currentVersion, check, "blocked");
      return null;
    }
    if (
      channelState.channel === "alpha" &&
      !isAlphaChannelAllowedByDesktopConfig(desktopConfig)
    ) {
      const stable = await updater.setChannel?.("stable");
      if (stable?.policyReadError) {
        updateAnalytics.checkFailed(currentVersion, check, stable);
        rejectUnreadable(stable.policyReadError);
      }
      updateAnalytics.checked(currentVersion, check, "blocked");
      return null;
    }
    if (channelState.channel === "stable") {
      const selection = await resolveFreshStableDesktopUpdate({
        currentVersion: channelState.currentVersion,
        refreshDesktopConfig: async () => desktopConfig,
      });
      if (selection?.kind !== "update") {
        if (!selection) updateAnalytics.checkFailed(currentVersion, check, undefined, { reason: "release_inventory_invalid", responsible: "openwork" });
        else updateAnalytics.checked(currentVersion, check, selection.kind === "blocked" ? "blocked" : "up_to_date",
          selection.kind === "blocked" ? selection.latestPublishedVersion : null);
        return null;
      }
      targetVersion = selection.targetVersion;
    }

    const update = await updater.check(channelState.channel, targetVersion);
    if (update.policyReadError) {
      updateAnalytics.checkFailed(currentVersion, check, update, { target: targetVersion });
      rejectUnreadable(update.policyReadError);
    }
    if (update.managed || update.pending || update.reason === "managed" || update.reason === "policy-pending") {
      updateAnalytics.checked(currentVersion, check, "blocked");
      return null;
    }
    if (update.reason) {
      if (update.reason === "unavailable" && !("telemetry" in update)) updateAnalytics.checked(currentVersion, check, "unsupported");
      else updateAnalytics.checkFailed(currentVersion, check, update, { target: targetVersion });
      return null;
    }
    if (update.unsupportedOs || !update.available) {
      updateAnalytics.checked(currentVersion, check, update.unsupportedOs ? "unsupported" : "up_to_date", update.unsupportedOs ? update.latestVersion : null);
      return null;
    }
    if (
      channelState.channel === "alpha" &&
      update.latestVersion &&
      !isAlphaUpdateAllowed(update.latestVersion, desktopConfig)
    ) {
      updateAnalytics.checked(currentVersion, check, "blocked", update.latestVersion);
      return null;
    }

    updateAnalytics.checked(currentVersion, check, "offered", update.latestVersion);
    updateAnalytics.offered(currentVersion, check, update.latestVersion);
    downloadAttempt = updateAnalytics.attempt("onboarding");
    updateAnalytics.downloadStarted(currentVersion, downloadAttempt, update.latestVersion);
    const download = await updater.download();
    if (!download.ok) {
      updateAnalytics.failed(currentVersion, "download", downloadAttempt, download);
      if (download.policyReadError) rejectUnreadable(download.policyReadError);
      return null;
    }
    updateAnalytics.staged(currentVersion, downloadAttempt, download, update.latestVersion);
    return { currentVersion, targetVersion: update.latestVersion ?? null };
  } catch (error) {
    if (!policyReadFailed) {
      if (downloadAttempt) updateAnalytics.failed(currentVersion, "download", downloadAttempt);
      else updateAnalytics.checkFailed(currentVersion, check, undefined, { target: targetVersion });
    }
    throw error;
  }
}

function subscribeToDenSettings(onStoreChange: () => void) {
  window.addEventListener(denSettingsChangedEvent, onStoreChange);
  return () => window.removeEventListener(denSettingsChangedEvent, onStoreChange);
}

function readDenSettingsSnapshot() {
  const settings = readDenSettings();
  return JSON.stringify({
    baseUrl: settings.baseUrl,
    authToken: settings.authToken ?? "",
    activeOrgId: settings.activeOrgId ?? "",
    activeOrgName: settings.activeOrgName ?? "",
  });
}

function useDenClient() {
  const settingsSnapshot = useSyncExternalStore(
    subscribeToDenSettings,
    readDenSettingsSnapshot,
    readDenSettingsSnapshot,
  );
  const settings = useMemo(() => readDenSettings(), [settingsSnapshot]);
  const authToken = settings.authToken ?? "";
  const denClient = useMemo(
    () =>
      createDenClient({
        baseUrl: settings.baseUrl,
        token: settings.authToken,
      }),
    [authToken, settings.baseUrl],
  );

  return {
    authToken,
    denClient,
    orgId: settings.activeOrgId ?? "",
    orgName: settings.activeOrgName ?? "",
    settings,
  };
}

type PreparedBootstrapSummary = {
  orgName: string;
  skillTitle: string;
  claimLinks: Array<{ id: string; role: string; url: string; expiresAt: string }>;
};

function usePreparedBootstrap() {
  const bootstrap = useSyncExternalStore(
    (onStoreChange) => {
      window.addEventListener(denSettingsChangedEvent, onStoreChange);
      return () => window.removeEventListener(denSettingsChangedEvent, onStoreChange);
    },
    readDenBootstrapConfig,
    readDenBootstrapConfig,
  );

  return useMemo<PreparedBootstrapSummary | null>(() => {
    if (!bootstrap.prepared?.skillTitle) return null;
    return {
      orgName: bootstrap.prepared.orgName || "Your workspace",
      skillTitle: bootstrap.prepared.skillTitle,
      claimLinks: bootstrap.claimLinks ?? [],
    };
  }, [bootstrap]);
}

function PreparedWorkspacePage({ prepared }: { prepared: PreparedBootstrapSummary }) {
  const platform = usePlatform();
  const navigate = useNavigate();
  const ownerClaim = prepared.claimLinks.find((link) => link.role === "owner") ?? null;
  const [showSignInCode, setShowSignInCode] = useState(false);
  const [signInCode, setSignInCode] = useState("");
  const [signInBusy, setSignInBusy] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  const submitSignInCode = useCallback(async () => {
    const parsed = parseManualAuthInput(signInCode);
    if (!parsed || signInBusy) {
      if (!parsed) setSignInError("Paste a valid one-time sign-in code.");
      return;
    }

    const settings = readDenSettings();
    setSignInBusy(true);
    setSignInError(null);

    try {
      const result = await exchangeHandoffAndSignIn(parsed.grant, {
        baseUrl: settings.baseUrl,
        desktopInitiated: true,
      });
      if (!result.ok) setSignInError(result.error);
    } finally {
      setSignInBusy(false);
    }
  }, [signInBusy, signInCode]);

  return (
    <Page>
      <PageBackground />
      <PageTitlebarRegion />
      <PageContainer>
        <PageHeader>
          <div
            data-openwork-prepared="true"
            data-openwork-provisional="true"
            className="mx-auto flex w-fit items-center gap-2 rounded-full border border-green-6/30 bg-green-2/30 px-3 py-1 text-xs font-semibold text-green-11"
          >
            <CheckCircle2 className="size-3.5" />
            Setup complete — OpenWork is ready
          </div>
          <PageTitle>{prepared.orgName}</PageTitle>
        </PageHeader>

        <PageContent>
          <div className="mx-auto grid w-full max-w-md gap-3">
            <div
              data-openwork-prepared-skill="true"
              className="flex min-h-10 items-center justify-between gap-3 border-y border-dls-border py-2 text-sm"
            >
              <span className="text-muted-foreground">First skill ready</span>
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                <Check className="size-4 shrink-0 text-green-11" />
                <span className="truncate">{prepared.skillTitle}</span>
              </span>
            </div>
          </div>
        </PageContent>

        {ownerClaim ? (
          <PageContent>
            <div className="mx-auto grid w-full max-w-md gap-3">
              <Button
                type="button"
                onClick={() => platform.openLink(ownerClaim.url)}
                className="w-full sm:w-auto"
              >
                Claim workspace and continue
                <ArrowUpRightIcon data-icon="inline-end" />
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setShowSignInCode((visible) => !visible);
                  setSignInError(null);
                }}
              >
                {showSignInCode ? "Hide sign-in code" : "Paste sign-in code"}
              </Button>

              {showSignInCode ? (
                <div className="grid gap-3 rounded-2xl border border-dls-border bg-dls-surface p-4">
                  <Input
                    aria-label="One-time sign-in code"
                    value={signInCode}
                    onChange={(event) => setSignInCode(event.currentTarget.value)}
                    placeholder="Paste the code from your browser"
                    disabled={signInBusy}
                  />
                  <Button
                    type="button"
                    onClick={() => void submitSignInCode()}
                    disabled={signInBusy || !signInCode.trim()}
                  >
                    {signInBusy ? "Signing in..." : "Sign in to this workspace"}
                  </Button>
                </div>
              ) : null}

              {signInError ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertDescription>{signInError}</AlertDescription>
                </Alert>
              ) : null}
            </div>
          </PageContent>
        ) : null}

        <PageFooter>
          <Button
            type="button"
            variant="link"
            className="mx-auto"
            onClick={() => navigate("/signin")}
          >
            Sign in with an existing account
          </Button>
        </PageFooter>
      </PageContainer>
    </Page>
  );
}

function markProvidersSeen(providers: ReadonlyArray<{ id: string }>) {
  if (providers.length === 0) return;

  try {
    const raw = window.localStorage.getItem("openwork.seenProviderIds");
    const existing: string[] = raw ? JSON.parse(raw) : [];
    const ids = new Set(existing);
    for (const provider of providers) ids.add(provider.id);
    window.localStorage.setItem("openwork.seenProviderIds", JSON.stringify([...ids]));
  } catch {}
}

export function OrgOnboardingPage() {
  const navigate = useNavigate();
  const denAuth = useDenAuth();
  const { authToken, denClient, orgId, settings } = useDenClient();
  const [startingOrgId] = useState(orgId);
  const { markRouteReady } = useBootState();
  const prepared = usePreparedBootstrap();
  const initialSelectionState = initialOrgOnboardingSelectionState();
  const [hasSelectedOrganization, setHasSelectedOrganization] = useState(
    initialSelectionState.hasSelectedOrganization,
  );
  const [autoContinueResources, setAutoContinueResources] = useState(
    initialSelectionState.autoContinueResources,
  );
  const [autoSelectFailedOrgId, setAutoSelectFailedOrgId] = useState<string | null>(null);
  const autoSelectingOrgIdRef = useRef<string | null>(null);
  const [suggestedOrgId] = useState(() => readOrgSelectionPending().suggestion?.id ?? "");
  const cancelSwitch = orgId && readOrgSelectionPending().pending
    ? () => {
        clearOrgSelectionPending();
        navigate("/settings/cloud-account", { replace: true });
      }
    : undefined;

  useEffect(() => {
    setOrgOnboardingOnScreen(true);
    window.dispatchEvent(new CustomEvent(orgOnboardingVisibilityEvent, { detail: { visible: true } }));
    return () => {
      setOrgOnboardingOnScreen(false);
      window.dispatchEvent(new CustomEvent(orgOnboardingVisibilityEvent, { detail: { visible: false } }));
    };
  }, []);

  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  useEffect(() => {
    if (authToken && orgId && prepared && !readOrgSelectionPending().pending) {
      navigate("/session", { replace: true });
    }
  }, [authToken, navigate, orgId, prepared]);

  useEffect(() => {
    if (!authToken || !orgId) return;
    if (window.localStorage.getItem(BRANDING_RESTART_RESUME_KEY) !== orgId) return;
    window.localStorage.removeItem(BRANDING_RESTART_RESUME_KEY);
    navigate("/session", { replace: true });
  }, [authToken, navigate, orgId]);

  const { data, error, isPending, isFetchedAfterMount, refetch } = useQuery({
    queryKey: ["den-org-onboarding", settings.baseUrl, "orgs"],
    enabled: Boolean(authToken),
    refetchOnMount: "always",
    refetchInterval: (query) => (query.state.status === "error" ? 10_000 : false),
    queryFn: () => denClient.listOrgs(),
  });
  const orgs = data?.orgs ?? [];
  const exitReason = resolveOrgOnboardingExit({
    hasToken: Boolean(authToken),
    hasPreparedBootstrap: Boolean(prepared),
    authStatus: denAuth.status,
    fetchedEmptyOrgList: isFetchedAfterMount && !error && orgs.length === 0,
  });
  useEffect(() => {
    if (!exitReason) return;
    if (exitReason === "no-organizations" && readOrgSelectionPending().pending) {
      clearOrgSelectionPending();
    }
    navigate("/session", { replace: true });
  }, [exitReason, navigate]);

  const postListStep = resolveOrgOnboardingPostListStep({
    orgs,
    activeOrgId: orgId || suggestedOrgId,
    hasSelectedOrganization,
    committedOrgId: orgId,
    orgSelectionPending: readOrgSelectionPending().pending,
    autoContinueResources,
    autoSelectFailedOrgId,
    allowAutoSelect: !cancelSwitch && isFetchedAfterMount && !error,
  });
  const autoSelectOrg = postListStep.kind === "auto-select-single-org"
    ? postListStep.organization
    : null;

  useEffect(() => {
    if (!authToken || !autoSelectOrg) return;
    if (autoSelectingOrgIdRef.current === autoSelectOrg.id) return;

    let cancelled = false;
    autoSelectingOrgIdRef.current = autoSelectOrg.id;
    void selectDenActiveOrganization(autoSelectOrg, settings)
      .then(() => {
        if (cancelled) return;
        captureOnboardingEvent("onboarding_organization_selected", { choice: "automatic" });
        setAutoContinueResources(true);
        setHasSelectedOrganization(true);
      })
      .catch(() => {
        if (!cancelled) {
          captureOnboardingEvent("onboarding_organization_failed", { reason: "selection_failed" });
          setAutoSelectFailedOrgId(autoSelectOrg.id);
        }
      })
      .finally(() => {
        if (autoSelectingOrgIdRef.current === autoSelectOrg.id) {
          autoSelectingOrgIdRef.current = null;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authToken, autoSelectOrg, settings]);

  if (exitReason) return null;
  if (!authToken && prepared) return <PreparedWorkspacePage prepared={prepared} />;

  if (!authToken || isPending || (!isFetchedAfterMount && !error)) {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>Your organization</PageTitle>
          </PageHeader>
          <PageContent>
            <PageLoading>
              <PageLoadingSpinner />
              <PageLoadingDescription>Loading organizations...</PageLoadingDescription>
            </PageLoading>
          </PageContent>
          {cancelSwitch ? (
            <PageFooter>
              <Button type="button" variant="ghost" onClick={cancelSwitch}>Cancel</Button>
            </PageFooter>
          ) : null}
        </PageContainer>
      </Page>
    );
  }

  if (error) {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>Choose your organization</PageTitle>
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>
                {error instanceof Error ? error.message : "Unable to load organizations."}
              </AlertDescription>
            </Alert>
          </PageHeader>
          <PageFooter>
            <Button type="button" onClick={() => void refetch()}>Retry</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                clearDenSession();
                navigate("/signin", { replace: true });
              }}
            >
              Sign out
            </Button>
            {cancelSwitch ? (
              <Button type="button" variant="ghost" onClick={cancelSwitch}>Cancel</Button>
            ) : null}
          </PageFooter>
        </PageContainer>
      </Page>
    );
  }

  if (postListStep.kind === "auto-select-single-org") {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>Your organization</PageTitle>
          </PageHeader>
          <PageContent>
            <PageLoading>
              <PageLoadingSpinner />
              <PageLoadingDescription>Loading organizations...</PageLoadingDescription>
            </PageLoading>
          </PageContent>
        </PageContainer>
      </Page>
    );
  }

  if (postListStep.kind === "choose-org") {
    return (
      <OrganizationSelectionPage
        orgs={orgs}
        defaultOrganization={postListStep.defaultOrganization}
        onCancel={cancelSwitch}
        onContinue={() => {
          setAutoContinueResources(false);
          setHasSelectedOrganization(true);
        }}
      />
    );
  }

  return (
    <ResourceSelectionPage
      autoContinue={postListStep.autoContinue}
      previousOrgId={startingOrgId}
    />
  );
}

export function ResourceSelectionPage({ autoContinue = false, previousOrgId = "" }: {
  autoContinue?: boolean;
  previousOrgId?: string;
}) {
  const display = useControlPlaneDisplay({ brandAppName: useDesktopConfig().config.brandAppName });
  const navigate = useNavigate();
  const platform = usePlatform();
  const { markRouteReady } = useBootState();
  const { authToken, denClient, orgId, orgName, settings } = useDenClient();
  const { refreshFresh } = useDesktopConfig();

  const prepared = usePreparedBootstrap();

  const [selectedDefault, setSelectedDefault] = useState<{
    providerId: string;
    modelId: string;
    label: string;
  } | null>(null);
  const [preparingBranding, setPreparingBranding] = useState(false);
  const [brandingRestart, setBrandingRestart] = useState<BrandingRestartState | null>(null);
  const autoContinueAttemptedRef = useRef(false);

  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  useEffect(() => {
    if (!authToken || !orgId) {
      navigate("/session", { replace: true });
    }
  }, [authToken, navigate, orgId]);

  const { providers, gatewayProviders, marketplaces, loading, error } = useQueries({
    queries: [
      {
        queryKey: ["den-org-onboarding", settings.baseUrl, orgId, "providers"],
        enabled: Boolean(authToken && orgId),
        queryFn: () => denClient.listOrgLlmProviders(orgId),
      },
      {
        queryKey: ["den-org-onboarding", settings.baseUrl, orgId, "gateway-providers"],
        enabled: Boolean(authToken && orgId),
        queryFn: () => denClient.listOrgGatewayProviders(orgId),
      },
      {
        queryKey: ["den-org-onboarding", settings.baseUrl, orgId, "marketplaces"],
        enabled: Boolean(authToken && orgId),
        queryFn: () => denClient.listOrgMarketplaces(orgId),
      },
    ],
    combine: ([providersQuery, gatewayProvidersQuery, marketplacesQuery]) => ({
      providers: providersQuery.data ?? [],
      gatewayProviders: gatewayProvidersQuery.data ?? [],
      marketplaces: marketplacesQuery.data ?? [],
      loading: providersQuery.isPending || gatewayProvidersQuery.isPending || marketplacesQuery.isPending,
      error: providersQuery.error?.message ?? gatewayProvidersQuery.error?.message ?? marketplacesQuery.error?.message ?? null,
    }),
  });

  const resourcesRef = useOnboardingStep("resources", Boolean(authToken && orgId && !loading && !error && !autoContinue));

  const finishOnboarding = useCallback((optionsArg?: { requestReload?: boolean }) => {
    captureOnboardingEvent("onboarding_resources_completed", { choice: autoContinue ? "automatic" : "manual", model_selected: Boolean(selectedDefault) });
    if (selectedDefault) {
      writeStoredDefaultModel({
        providerID: selectedDefault.providerId,
        modelID: selectedDefault.modelId,
      });
    }
    markProvidersSeen([...providers, ...gatewayProviders]);
    try {
      window.sessionStorage.removeItem(DEN_HANDOFF_AUTO_CONTINUE_KEY);
    } catch {}
    if ((providers.length > 0 || gatewayProviders.length > 0) && optionsArg?.requestReload !== false) {
      try {
        window.localStorage.setItem(RELOAD_AFTER_ONBOARDING_KEY, "1");
      } catch {}
    }
    if (!completeSignInReturn(navigate)) navigate("/session", { replace: true });
    if (previousOrgId && previousOrgId !== orgId) window.location.reload();
  }, [autoContinue, gatewayProviders, navigate, orgId, previousOrgId, providers, selectedDefault]);

  const handleContinue = useCallback(async (optionsArg?: { requestReload?: boolean }) => {
    if (!window.__OPENWORK_ELECTRON__?.shell?.relaunch) {
      finishOnboarding({ requestReload: optionsArg?.requestReload });
      return;
    }

    setPreparingBranding(true);
    try {
      const desktopConfig = await refreshFresh();
      if (!hasWorkspaceBranding(desktopConfig)) {
        finishOnboarding({ requestReload: optionsArg?.requestReload });
        return;
      }

      const fingerprint = workspaceBrandingFingerprint(orgId, desktopConfig);
      if (window.localStorage.getItem(APPLIED_BRANDING_FINGERPRINT_KEY) === fingerprint) {
        finishOnboarding({ requestReload: optionsArg?.requestReload });
        return;
      }

      const bootstrap = readDenBootstrapConfig();
      await setDenBootstrapConfig({
        ...bootstrap,
        brandAppName: desktopConfig.brandAppName ?? null,
        brandLogoUrl: desktopConfig.brandLogoUrl ?? null,
        brandIconUrl: desktopConfig.brandIconUrl ?? null,
      });
      const [, iconResult] = await Promise.all([
        applyBrandAppName(desktopConfig.brandAppName ?? null),
        applyBrandIcon(desktopConfig.brandIconUrl ?? null),
      ]);

      let stagedUpdate: BrandingRestartState["stagedUpdate"] = null;
      const warning = desktopConfig.brandIconUrl && !iconResult.ok
        ? "The workspace app icon could not be prepared."
        : null;
      let updateWarning: string | undefined;
      try {
        stagedUpdate = await stageOnboardingUpdate(desktopConfig);
      } catch (error) {
        updateWarning = error instanceof Error ? error.message : "The application update could not be prepared.";
      }
      setBrandingRestart({ fingerprint, stagedUpdate, warning, updateWarning });
    } catch (error) {
      setBrandingRestart({
        fingerprint: workspaceBrandingFingerprint(orgId, {}),
        stagedUpdate: null,
        warning: error instanceof Error ? error.message : "Workspace branding could not be prepared.",
      });
    } finally {
      setPreparingBranding(false);
    }
  }, [finishOnboarding, orgId, refreshFresh]);

  useEffect(() => {
    if (!autoContinue || autoContinueAttemptedRef.current) return;
    if (loading || error || preparingBranding || brandingRestart) return;

    autoContinueAttemptedRef.current = true;
    void handleContinue({ requestReload: false });
  }, [autoContinue, brandingRestart, error, handleContinue, loading, preparingBranding]);

  const restartWithBranding = useCallback(async () => {
    if (!brandingRestart) return;
    window.localStorage.setItem(APPLIED_BRANDING_FINGERPRINT_KEY, brandingRestart.fingerprint);
    window.localStorage.setItem(BRANDING_RESTART_RESUME_KEY, orgId);
    if (brandingRestart.stagedUpdate) {
      const { currentVersion, targetVersion } = brandingRestart.stagedUpdate;
      const attempt = updateAnalytics.attempt("manual");
      try {
        const updater = onboardingUpdaterBridge();
        const result = await updater?.installAndRestart?.();
        if (result?.ok) return;
        updateAnalytics.failed(currentVersion, "install", attempt, result, updater?.installAndRestart
          ? {}
          : { target: targetVersion, reason: "bridge_unavailable", responsible: "openwork" });
        if (result?.policyReadError) {
          setBrandingRestart({ ...brandingRestart, updateWarning: t(result.policyReadError === "timeout" ? "settings.updates_policy_read_error" : "settings.updates_policy_unreadable") });
          return;
        }
      } catch (error) {
        updateAnalytics.failed(currentVersion, "install", attempt);
        throw error;
      }
    }
    await relaunchDesktopApp();
  }, [brandingRestart, orgId]);

  const continueWithoutRestart = useCallback(() => {
    if (brandingRestart) {
      window.localStorage.setItem(APPLIED_BRANDING_FINGERPRINT_KEY, brandingRestart.fingerprint);
    }
    finishOnboarding();
  }, [brandingRestart, finishOnboarding]);

  const openworkProviders = providers.filter((provider) => provider.source === "openwork");
  const legacyProviders = providers.filter((provider) => provider.source !== "openwork");
  const totalModels = legacyProviders.reduce((sum, provider) => sum + provider.models.length, 0);
  const hasResources = providers.length > 0 || gatewayProviders.length > 0 || marketplaces.length > 0;
  const autoContinuePending =
    autoContinue && !loading && !error && !brandingRestart;

  if (preparingBranding) {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>Preparing workspace identity</PageTitle>
            <PageDescription>
              Applying {orgName || "your workspace"}&apos;s branding and checking for an application update.
            </PageDescription>
          </PageHeader>
          <PageContent>
            <PageLoading>
              <PageLoadingSpinner />
              <PageLoadingDescription>Preparing workspace...</PageLoadingDescription>
            </PageLoading>
          </PageContent>
        </PageContainer>
      </Page>
    );
  }

  if (brandingRestart) {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>Workspace identity is ready</PageTitle>
            <PageDescription>
              Restart OpenWork once to finish applying {orgName || "your workspace"}&apos;s name and app icon everywhere.
            </PageDescription>
            {brandingRestart.stagedUpdate ? (
              <div className="mx-auto flex w-fit items-center gap-2 rounded-full border border-green-6/30 bg-green-2/30 px-3 py-1 text-xs font-semibold text-green-11">
                <CheckCircle2 className="size-3.5" />
                Application update downloaded
              </div>
            ) : null}
            {brandingRestart.warning || brandingRestart.updateWarning ? (
              <Alert>
                <CircleAlert />
                <AlertDescription>
                  {brandingRestart.updateWarning ? <p>{brandingRestart.updateWarning}</p> : null}
                  {brandingRestart.warning ? <p>{brandingRestart.warning}</p> : null}
                  <p>You can still continue to the workspace.</p>
                </AlertDescription>
              </Alert>
            ) : null}
          </PageHeader>
          <PageContent>
            <details className="mx-auto w-full max-w-md rounded-xl border border-dls-border bg-dls-surface px-4 py-3 text-sm">
              <summary className="cursor-pointer font-medium">Why restart?</summary>
              <p className="mt-2 text-muted-foreground">
                Restarting refreshes the workspace name and icon across your operating system and installs the prepared application update.
              </p>
            </details>
          </PageContent>
          <PageFooter>
            <Button type="button" variant="outline" onClick={continueWithoutRestart}>
              Continue without restarting
            </Button>
            <Button type="button" size="lg" onClick={() => void restartWithBranding()}>
              Restart OpenWork
              <ArrowRight data-icon="inline-end" />
            </Button>
          </PageFooter>
        </PageContainer>
      </Page>
    );
  }

  if (autoContinuePending) {
    return (
      <Page>
        <PageBackground />
        <PageTitlebarRegion />
        <PageContainer>
          <PageHeader>
            <PageTitle>{orgName || "Your organization"}</PageTitle>
          </PageHeader>
          <PageContent>
            <PageLoading>
              <PageLoadingSpinner />
              <PageLoadingDescription>Loading available resources...</PageLoadingDescription>
            </PageLoading>
          </PageContent>
        </PageContainer>
      </Page>
    );
  }

  return (
    <Page ref={resourcesRef}>
      <PageBackground />
      <PageTitlebarRegion />

      <PageContainer>
        <PageHeader>
          {prepared ? (
            <div
              data-openwork-prepared="true"
              className="mx-auto flex w-fit items-center gap-2 rounded-full border border-green-6/30 bg-green-2/30 px-3 py-1 text-xs font-semibold text-green-11"
            >
              <CheckCircle2 className="size-3.5" />
              Setup complete — OpenWork prepared this workspace
            </div>
          ) : null}
          <PageTitle>
            {orgName || "Your organization"}
          </PageTitle>
          {loading ? (
            null
          ) : error ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : hasResources ? (
            <PageDescription>
              You have access to the following resources.
            </PageDescription>
          ) : null}
        </PageHeader>

        {loading ? (
          <PageContent>
            <PageLoading>
              <PageLoadingSpinner />
              <PageLoadingDescription>Loading available resources...</PageLoadingDescription>
            </PageLoading>
          </PageContent>
        ) : error && !hasResources ? null : !hasResources ? (
          <PageContent>
            <Empty className="h-fit flex-none">
              <EmptyHeader>
                <EmptyTitle>No resources have been configured for this organization yet.</EmptyTitle>
                <EmptyDescription>
                  {t("den.organization_dashboard_resources", { service: display.serviceName })}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  onClick={() => platform.openLink(resolveDenBaseUrls(settings.baseUrl).baseUrl)}
                >
                  {t("den.open_organization_dashboard")}
                  <ArrowUpRightIcon data-icon="inline-end" />
                </Button>
              </EmptyContent>
            </Empty>
          </PageContent>
        ) : (
          <PageContent>
            <ScrollArea className="px-2.5">
              <ScrollAreaViewport>
                <Accordion
                  multiple
                  className="rounded-2xl border border-border bg-transparent shadow-none before:hidden"
                >
                  {openworkProviders.length > 0 ? (
                    <Section
                      icon={<CloudIcon className="size-5 text-foreground/60" />}
                      title="OpenWork Models"
                      description="Managed models available through your organization."
                    >
                      {openworkProviders.map((provider) => (
                        <ProviderAccessCard key={provider.id} provider={provider} />
                      ))}
                    </Section>
                  ) : null}

                  {gatewayProviders.length > 0 ? (
                    <Section
                      icon={<CloudIcon className="size-5 text-foreground/60" />}
                      title="AI Gateway"
                      description="AI providers you have access to through your organization."
                      count={`${gatewayProviders.length} AI provider${gatewayProviders.length === 1 ? "" : "s"}`}
                    >
                      {gatewayProviders.map((provider) => (
                        <ProviderAccessCard key={provider.id} provider={provider} />
                      ))}
                    </Section>
                  ) : null}

                  {legacyProviders.length > 0 ? (
                    <Section
                      icon={<CloudIcon className="size-5 text-foreground/60" />}
                      title="AI Providers"
                      description="Models you can use in your workspace."
                      count={`${totalModels} model${totalModels === 1 ? "" : "s"}`}
                    >
                      {legacyProviders.map((provider) => (
                        <ProviderCard
                          key={provider.id}
                          provider={provider}
                          selectedDefault={selectedDefault}
                          onSelectDefault={setSelectedDefault}
                        />
                      ))}
                    </Section>
                  ) : null}

                  {marketplaces.length > 0 ? (
                    <Section
                      icon={<Square3Stack3DIcon className="size-5 text-foreground/60" />}
                      title="Collections"
                      description="App stores with extensions and plugins for your workspace."
                      count={`${marketplaces.length} marketplace${marketplaces.length === 1 ? "" : "s"}`}
                    >
                      {marketplaces.map((mp) => (
                        <MarketplaceCard key={mp.id} marketplace={mp} />
                      ))}
                    </Section>
                  ) : null}

                </Accordion>
              </ScrollAreaViewport>
            </ScrollArea>
            {selectedDefault ? (
              <div className="rounded-xl border border-green-6/30 bg-green-2/30 px-4 py-3 text-center text-sm text-green-11">
                <Check size={14} className="mr-1 inline" />
                {selectedDefault.label} will be set as your default model.
              </div>
            ) : null}
          </PageContent>
        )}

        <PageFooter>
          {!loading && !error && hasResources ? (
            <p className="text-center text-xs text-muted-foreground text-balance leading-relaxed tracking-wide">
              {t("den.organization_dashboard_collections")}
            </p>
          ) : null}
          <Button
            className="w-fit"
            type="button"
            size="lg"
            onClick={() => void handleContinue()}
            disabled={loading || preparingBranding}
          >
            {preparingBranding
              ? "Preparing workspace..."
              : hasResources
                ? "Continue to workspace"
                : "Continue"}
            <ArrowRight data-icon="inline-end" />
          </Button>
        </PageFooter>
      </PageContainer>
    </Page>
  );
}

function ProviderAccessCard({ provider }: { provider: Pick<DenOrgLlmProvider, "providerId" | "name"> }) {
  return (
    <div className="-mx-2 flex items-center gap-4.5 rounded-xl border border-border px-3 py-3">
      <ProviderIcon
        providerId={provider.providerId}
        providerName={provider.name}
        size={20}
        className="text-foreground"
      />
      <div className="min-w-0 flex-1 text-sm font-medium text-foreground">
        {provider.name}
      </div>
    </div>
  );
}

interface MarketplaceCardProps {
  marketplace: DenOrgMarketplace;
}

function MarketplaceCard({ marketplace }: MarketplaceCardProps) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border px-3 py-3 -mx-2">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">{marketplace.name}</div>
        {marketplace.description ? (
          <div className="mt-0.5 truncate text-xs text-muted-foreground">
            {marketplace.description}
          </div>
        ) : null}
      </div>
        <span className="shrink-0 text-xs text-muted-foreground">
        {marketplace.pluginCount} plugin{marketplace.pluginCount === 1 ? "" : "s"}
      </span>
    </div>
  );
}

interface SectionProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  count?: string;
  children: React.ReactNode;
}

function Section({ icon, title, description, count, children }: SectionProps) {
  return (
    <AccordionItem value={title}>
      <AccordionTrigger className="items-center px-5 py-4 gap-4.75 hover:no-underline">
        {icon}

        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <h3 className="flex items-center gap-2 font-medium tracking-wide">
            {title}
            {count ? <span className="text-muted-foreground text-xs uppercase">{count}</span> : null}
          </h3>
          <p className="text-sm font-normal normal-case tracking-normal text-muted-foreground">
            {description}
          </p>
        </div>
      </AccordionTrigger>
      <AccordionContent className="flex flex-col gap-2 pb-2">
        {children}
      </AccordionContent>
    </AccordionItem>
  );
}

interface ProviderCardProps {
  provider: DenOrgLlmProvider;
  selectedDefault: { providerId: string; modelId: string } | null;
  onSelectDefault: (value: {
    providerId: string;
    modelId: string;
    label: string;
  } | null) => void;
}

function ProviderCard({ provider, selectedDefault, onSelectDefault }: ProviderCardProps) {
  const localProviderId = provider.id.trim();
  const firstModel = provider.models[0] ?? null;
  const isSelected = selectedDefault?.providerId === localProviderId;

  const handleUseAsDefault = () => {
    if (!firstModel) return;
    if (isSelected) {
      onSelectDefault(null);
    } else {
      onSelectDefault({
        providerId: localProviderId,
        modelId: firstModel.id,
        label: `${resolveProviderDisplayName(provider.name || provider.providerId)} · ${firstModel.name || resolveModelDisplayName(firstModel.id)}`,
      });
    }
  };

  return (
    <div
      className={cn(
        "rounded-xl border px-3 py-3 transition-colors -mx-2",
        isSelected ? "border-green-6" : "border-border",
      )}
    >
      <div className="flex items-center gap-4.5">
        <ProviderIcon
          providerId={provider.providerId}
          providerName={provider.name}
          size={20}
          className="text-foreground"
        />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">
            {resolveProviderDisplayName(provider.name || provider.providerId)}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {provider.models.length === 1
              ? "1 model"
              : `${provider.models.length} models`}
          </div>
        </div>
        {firstModel ? (
          <button
            type="button"
            className={cn(
              "shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors",
              isSelected
                ? "bg-green-3 text-green-11"
                : "border border-border text-muted-foreground hover:bg-hover hover:text-foreground",
            )}
            onClick={handleUseAsDefault}
          >
            {isSelected ? "Default" : "Use as default"}
          </button>
        ) : (
          <Check size={16} className="shrink-0 text-green-11" />
        )}
      </div>
      {provider.models.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {provider.models.slice(0, 5).map((model) => (
            <span
              key={model.id}
              className="inline-flex items-center rounded-md border border-border bg-hover px-2 py-0.5 font-mono text-xs text-muted-foreground"
            >
              {model.name || resolveModelDisplayName(model.id)}
            </span>
          ))}
          {provider.models.length > 5 ? (
            <span className="inline-flex items-center rounded-md px-2 py-0.5 text-xs text-muted-foreground">
              +{provider.models.length - 5} more
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface OrganizationSelectionPageProps {
  orgs: DenOrgSummary[];
  defaultOrganization: DenOrgSummary;
  onContinue: () => void;
  onCancel?: () => void;
}

function OrganizationSelectionPage({
  orgs,
  defaultOrganization,
  onContinue,
  onCancel,
}: OrganizationSelectionPageProps) {
  const organizationRef = useOnboardingStep("organization");
  const { settings } = useDenClient();
  const [selected, setSelected] = useState(defaultOrganization);
  const { error, isPending, mutate } = useMutation({
    mutationFn: (nextOrg: DenOrgSummary) => selectDenActiveOrganization(nextOrg, settings),
    onSuccess: () => {
      captureOnboardingEvent("onboarding_organization_selected", { choice: "manual" });
      onContinue();
    },
    onError: () => captureOnboardingEvent("onboarding_organization_failed", { reason: "selection_failed" }),
  });

  return (
    <Page ref={organizationRef}>
      <PageBackground />
      <PageTitlebarRegion />
      <PageContainer>
        <PageHeader>
          <PageTitle>Choose your organization</PageTitle>
          {error ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>
                {error instanceof Error ? error.message : "Unable to select organization."}
              </AlertDescription>
            </Alert>
          ) : (
            <PageDescription>
              Select the organization whose cloud resources should be connected to this workspace.
            </PageDescription>
          )}
        </PageHeader>

        <PageContent>
          <OrganizationList
            orgs={orgs}
            value={selected}
            onValueChange={setSelected}
          />
        </PageContent>

        <PageFooter>
          <Button
            className="w-fit"
            type="button"
            size="lg"
            onClick={() => mutate(selected)}
            disabled={isPending}
          >
            {isPending ? "Connecting..." : "Continue with organization"}
            <ArrowRight data-icon="inline-end" />
          </Button>
          {onCancel ? (
            <Button
              type="button"
              variant="ghost"
              disabled={isPending}
              onClick={onCancel}
            >
              Cancel
            </Button>
          ) : null}
        </PageFooter>
      </PageContainer>
    </Page>
  );
}

interface OrganizationListProps {
  orgs: DenOrgSummary[];
  value: DenOrgSummary;
  onValueChange: (value: DenOrgSummary) => void;
}

export function OrganizationList({ orgs, value, onValueChange }: OrganizationListProps) {
  const { filtered, query, showMore, updateQuery, visible } = useOrgListWindow(orgs);
  const hasMore = visible.length < filtered.length;

  return (
    <div className="flex flex-col gap-3">
      {orgs.length > 10 ? (
        <Input
          aria-label="Search organizations"
          placeholder="Search organizations..."
          value={query}
          onChange={(event) => updateQuery(event.target.value)}
        />
      ) : null}

      <RadioGroup
        value={value.id}
        onValueChange={(nextOrgId) => {
          const nextOrg = orgs.find((org) => org.id === nextOrgId);
          if (nextOrg) onValueChange(nextOrg);
        }}
        aria-label="Organizations"
      >
        {visible.map((org) => {
          const fieldId = `organization-${org.id}`;

          return (
            <FieldLabel
              key={org.id}
              htmlFor={fieldId}
              className="p-0! transition-colors hover:bg-input/10"
            >
              <Field orientation="horizontal">
                <FieldTitle className="flex min-w-0 items-center gap-4">
                  <BuildingOffice2Icon className="size-6 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-col items-start">
                    <span className="max-w-full truncate text-sm font-semibold">
                      {org.name}
                    </span>
                    <span className="max-w-full truncate text-muted-foreground text-xs">
                      {org.slug}
                    </span>
                  </div>
                </FieldTitle>
                <RadioGroupItem
                  value={org.id}
                  id={fieldId}
                  className="group-hover/field-label:bg-foreground/25"
                />
              </Field>
            </FieldLabel>
          );
        })}
      </RadioGroup>

      {filtered.length === 0 && query.trim() ? (
        <div className="text-sm text-muted-foreground">
          No organizations match your search.
        </div>
      ) : null}

      {hasMore ? (
        <div className="flex flex-col items-start gap-2">
          <Button type="button" variant="outline" size="sm" onClick={showMore}>
            Show more
          </Button>
          <div className="text-xs text-muted-foreground">
            Showing {visible.length} of {filtered.length} organizations
          </div>
        </div>
      ) : null}
    </div>
  )
}
