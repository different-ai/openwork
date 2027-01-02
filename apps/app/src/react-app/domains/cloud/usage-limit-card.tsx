import { useEffect, useMemo, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { UsageLimitCard } from "@/react-app/design-system/usage-limit-card";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { createDenClient, isDenOrgAdminRole, readDenSettings } from "@/app/lib/den";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { openAlternativeModelPicker } from "@/app/lib/inference-access";
import { usePlatform } from "@/react-app/kernel/platform";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useDenAuth } from "./den-auth-provider";
import { useWebSetup } from "@/react-app/kernel/web-setup-context";
import { getOpenWorkModelsActionUrl, useOpenWorkModelsPromoEligibility } from "./openwork-models-promo";
import { openWorkModelsLimitCopy, usageLimitActions, type OpenWorkModelsLimit, type UsageLimitAction, type UsageLimitActionId, type UsageLimitViewer } from "./usage-limit-state";
import { currentLocale } from "@/i18n";

export function useUsageLimitViewer(): UsageLimitViewer & { workspaceName: string | null; denBaseUrl: string } {
  const auth = useDenAuth();
  const setup = useWebSetup();
  const modelsOffered = useOpenWorkModelsPromoEligibility();
  const [settings, setSettings] = useState(readDenSettings);
  useEffect(() => {
    const sync = () => setSettings(readDenSettings());
    window.addEventListener(denSettingsChangedEvent, sync);
    return () => window.removeEventListener(denSettingsChangedEvent, sync);
  }, []);
  const token = settings.authToken;
  const client = useMemo(() => token ? createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token }) : null,
    [settings.baseUrl, settings.apiBaseUrl, token]);
  const identity = auth.verifiedIdentity;
  const verified = auth.isSignedIn && Boolean(client && identity) && identity?.organizationId === settings.activeOrgId;
  const role = useQuery({
    queryKey: ["usage-limit-role", settings.baseUrl, identity?.principalId, settings.activeOrgId, settings.apiBaseUrl],
    enabled: verified && !setup,
    staleTime: 60_000,
    queryFn: async () => {
      if (!client) return null;
      const result = await client.listOrgs();
      return result.orgs.find((org) => org.id === identity?.organizationId)?.role ?? null;
    },
  });
  const details = useQuery({
    queryKey: ["den", "web-setup", setup?.scope],
    enabled: verified && !!setup, retry: false, gcTime: 0,
    queryFn: ({ signal }) => setup ? setup.client.getChatSetup(setup.org, signal) : null,
  });
  const canReview = verified && !details.isError && details.data?.canManageBilling === true;
  return {
    signedIn: auth.isSignedIn,
    canBuy: setup ? canReview : verified && !role.isError && isDenOrgAdminRole(role.data),
    modelsOffered: setup ? canReview && !!details.data?.offers.some(offer => offer.product === "inference") : modelsOffered,
    planUpgrade: false,
    workspaceName: auth.isSignedIn ? settings.activeOrgName?.trim() || null : null,
    denBaseUrl: settings.baseUrl,
  };
}

export { UsageLimitCard, UsageLimitRetry } from "@/react-app/design-system/usage-limit-card";

export function UsageLimitLocked({ label, reason }: { label: string; reason: string }) {
  return (
    <PublicPart path="composer.usage.locked" value={{}}>
      <Tooltip>
        <TooltipTrigger render={
          <Button size="sm" variant="outline" disabled focusableWhenDisabled data-testid="usage-limit-locked" className="text-muted-foreground">
            <LockKeyhole aria-hidden="true" className="size-3.5" />{label}<span className="sr-only">. {reason}</span>
          </Button>
        } />
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    </PublicPart>
  );
}

export function UsageLimitActions({ actions, onAction }: { actions: UsageLimitAction[]; onAction: (id: UsageLimitActionId) => void }) {
  const phone = !!useWebSetup();
  const shown = phone ? [...actions].sort((a, b) => Number(b.id === "use_another_model") - Number(a.id === "use_another_model")) : actions;
  return <>{shown.map((action) => (
    <PublicPart key={action.id} path="composer.usage.offer" value={{ kind: action.id }}>
      {action.lockedReason
        ? <UsageLimitLocked label={action.label} reason={action.lockedReason} />
        : <Button size="sm" data-action={action.id}
          className={phone ? "h-11" : undefined}
          variant={phone ? action.id === "use_another_model" ? "outline" : "ghost" : action.emphasis === "primary" ? "default" : action.emphasis === "secondary" ? "outline" : "ghost"}
          onClick={() => onAction(action.id)}>{phone && action.id === "get_models" ? "Review OpenWork Models" : action.label}</Button>}
    </PublicPart>
  ))}</>;
}

export function useUsageLimitNavigation(sessionId: string, viewer: { signedIn: boolean; denBaseUrl: string }) {
  const platform = usePlatform();
  const setup = useWebSetup();
  const manage = useOpenOrganizationPage(platform.openLink);
  return (id: UsageLimitActionId, signIn?: () => void) => {
    if (id === "sign_in") signIn?.();
    else if (id === "get_models" && setup) {
      if (setup.sessionId === sessionId) setup.open("models");
    } else if (id === "get_models") platform.openLink(getOpenWorkModelsActionUrl(viewer.signedIn));
    else if (id === "add_team_provider") manage(viewer.denBaseUrl, "gatewayProviders");
    else if (id === "upgrade_plan") manage(viewer.denBaseUrl, "billing");
    else if (id === "use_another_model") openAlternativeModelPicker(sessionId);
  };
}

export function OpenWorkModelsLimitCard({ limit, sessionId, onRetry }: { limit: OpenWorkModelsLimit; sessionId: string; onRetry?: () => void }) {
  const viewer = useUsageLimitViewer();
  const navigate = useUsageLimitNavigation(sessionId, viewer);
  const copy = openWorkModelsLimitCopy(limit, viewer.workspaceName);
  return (
    <PublicPart path="composer.usage.models" value={{}}>
      <UsageLimitCard testId="usage-limit-card" kind="models_allowance" title={copy.title} onRetry={onRetry}
        reset={copy.reset ? <time dateTime={limit.resetAt ?? undefined} title={limit.resetAt ? new Date(limit.resetAt).toLocaleString(currentLocale()) : undefined}>{copy.reset}</time> : null}
        actions={<UsageLimitActions actions={usageLimitActions("models_allowance", viewer)} onAction={(id) => navigate(id)} />} />
    </PublicPart>
  );
}
