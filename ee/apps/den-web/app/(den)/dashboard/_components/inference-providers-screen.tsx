"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Plus, Sparkles } from "lucide-react";
import { PublicPart } from "@openwork/ui/modules";
import { DenBrandMark } from "../../_components/ui/brand-mark";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { AUTOMATION_CARD_CLASS, CARD_TITLE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenNotice } from "../../_components/ui/notice";
import { autoRouterModelName, type AutoRouter, type AutoRouterRoutingState } from "@openwork/types/den/auto-router";
import { getAiGatewayProviderRoute, getAiGatewaySmartRouterRoute, getNewAiGatewayProviderRoute, getOrgAccessFlags, getOrgSettingsRoute, orgFeatureEnabled } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { useAutoRouters } from "./auto-router-data";
import { assignmentIsEmpty, assignmentSummary } from "./auto-router-model";
import { AddSmartRouterButton } from "./auto-router-screen";
import { StatusDot } from "../_features/computers/computer-parts";
import type { DeviceTone } from "../_features/computers/computers-format";
import { RowLane, RowLaneLabel, RowList, RowListHeader, RowListSkeleton, RowTile } from "../_features/computers/computer-rows";
import { GATEWAY_LANE, GatewayRow, RowListNote } from "./gateway-rows";
import { FilterInput } from "./item-list";
import { GatewayWhoCanUseModels } from "./gateway-who-can-use-models";
import { useOrgInferenceProviders } from "./inference-provider-data";
import { describeGatewayAccess, type DenInferenceProvider } from "./inference-provider-request";
import { getProviderDocUrl, getProviderIconSlug } from "./llm-provider-data";
import { isGatewayCustomProviderId } from "@openwork/types/den/gateway-custom-providers";
import { LITELLM_DOC_URL, liteLlmAccessGroupId } from "./litellm-provider-data";
import { TRUEFOUNDRY_DOC_URL, trueFoundryAccessGroupId } from "./truefoundry-provider-data";

const MUTED = "text-[color:var(--dls-text-secondary)]";

type RowStatus = { label: string; tone: DeviceTone };

function ProviderLanes({ kind, models, audience, nobody, status, href, name, openLabel }: {
  kind: "provider" | "router";
  models: string;
  audience: string;
  nobody: boolean;
  status: RowStatus;
  href: string;
  name: string;
  openLabel: "Manage" | "Manage access" | "Set up";
}) {
  const prefix = kind === "provider" ? "gateway-provider" : "auto-router";
  const nativeLabel = openLabel === "Manage access" ? `Manage access to ${name}` : `Manage ${name}`;
  return <>
    <RowLane lane={GATEWAY_LANE.models} className={MUTED}>
      <PublicPart path="dashboard.gateway.providers.row.models" value={{ kind }}>{models}</PublicPart>
    </RowLane>
    <RowLane lane={GATEWAY_LANE.audience} className={`truncate ${MUTED}`} title={nobody ? undefined : audience}>
      <PublicPart path="dashboard.gateway.providers.row.audience" value={{ kind }}>
        <span data-testid={`${prefix}-audience`}>{nobody ? "No one yet" : audience}</span>
      </PublicPart>
    </RowLane>
    <RowLane lane={GATEWAY_LANE.status} className="items-center">
      <PublicPart path="dashboard.gateway.providers.row.status" value={{ kind }}>
        <span className="inline-flex min-w-0 items-center gap-2" aria-label={`Status: ${status.label}`} data-status={status.tone}>
          <StatusDot tone={status.tone} />
          <span className="truncate">{status.label}</span>
        </span>
      </PublicPart>
    </RowLane>
    <RowLane lane={GATEWAY_LANE.open}>
      <PublicPart path="dashboard.gateway.providers.row.manage" value={{ kind, label: openLabel }}>
        {({ label }) => (
          <Link
            href={href}
            data-testid={`${prefix}-open`}
            aria-label={label === openLabel ? nativeLabel : `${label} ${name}`}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            {label}
          </Link>
        )}
      </PublicPart>
    </RowLane>
  </>;
}

function modelsLabel(provider: DenInferenceProvider) {
  if (provider.custom) return `${provider.custom.models.length} ${provider.custom.models.length === 1 ? "model" : "models"}`;
  if (provider.modelIds === null) return `${provider.models.length} models`;
  if (provider.modelIds.length === 0) return "All models";
  return `${provider.modelIds.length} ${provider.modelIds.length === 1 ? "model" : "models"}`;
}

export function ProviderRow({ provider, orgSlug, orgContext }: {
  provider: DenInferenceProvider;
  orgSlug: string | null;
  orgContext: ReturnType<typeof useOrgDashboard>["orgContext"];
}) {
  const focused = orgFeatureEnabled(orgContext, "onboardingImprovement");
  const accessGroupId = provider.litellm ? liteLlmAccessGroupId(provider) : provider.truefoundry ? trueFoundryAccessGroupId(provider) : null;
  const audience = describeGatewayAccess(accessGroupId ? { ...provider, accessGrants: (provider.accessGrants ?? []).filter((grant) => grant.modelGroupId === accessGroupId) } : provider, {
    organization: focused ? orgContext?.organization.name ?? null : null,
    teamName: (teamId) => orgContext?.teams.find((team) => team.id === teamId)?.name,
    memberName: (memberId) => orgContext?.members.find((member) => member.id === memberId)?.user.name,
  });
  const nobody = audience === "No one has access yet";
  const litellm = provider.litellm;
  const truefoundry = provider.truefoundry;
  const syncError = litellm?.lastSyncError ?? truefoundry?.lastSyncError ?? null;
  const customProvider = isGatewayCustomProviderId(provider.providerId);
  const sets = provider.credentialSets ?? [];
  const memberSignInConfigured = sets.some((set) => set.credentialMode === "member" && set.configured);
  const keyReady = litellm?.keySource === "entra" || litellm?.keySource === "oidc" ? memberSignInConfigured
    : litellm ? litellm.hasSyncKey && (litellm.mode === "member" || provider.credentialStatus === "ready")
      : truefoundry ? truefoundry.hasAdminKey
        : provider.credentialStatus === "ready" || memberSignInConfigured || sets.some((set) => set.credentialMode === "org" && set.credentialStatus === "ready");
  const problem = sets.find(set => set.credentialMode === "org" && set.status === "active" && set.problem)?.problem;
  const ready = provider.status === "active" && keyReady && !syncError && !nobody && !problem;
  const status: RowStatus = provider.status === "disabled"
    ? { label: "Off", tone: "neutral" }
    : problem
      ? { label: problem === "key_rejected" ? "Key rejected" : problem === "out_of_credit" ? "Out of credit" : "Sign in again", tone: "warning" }
    : syncError
      ? { label: "Sync failed", tone: "warning" }
      : !keyReady
      ? { label: "Add a key", tone: "warning" }
      : nobody
        ? { label: "Give access", tone: "warning" }
        : { label: "Ready", tone: "success" };
  const href = getAiGatewayProviderRoute(orgSlug, provider.id) + (focused && ready && !customProvider && !litellm && !truefoundry ? "#gateway-access-heading" : "");
  return (
    <PublicPart path="dashboard.gateway.providers.row" value={{ kind: "provider" }}>
      <GatewayRow
        rowTestId="gateway-provider-row"
        href={href}
        stretch
        lead={<PublicPart path="dashboard.gateway.providers.row.mark" value={{ kind: "provider" }}>
          <DenBrandMark
            name={customProvider ? provider.name : provider.providerId}
            simpleIconSlug={customProvider ? undefined : getProviderIconSlug(provider.providerId)}
            serviceUrl={customProvider ? null : litellm ? LITELLM_DOC_URL : truefoundry ? TRUEFOUNDRY_DOC_URL : getProviderDocUrl(provider.providerConfig)}
            className="size-8 shrink-0 rounded-lg"
            imageClassName="h-4 w-4"
          />
        </PublicPart>}
        name={provider.name}
        badge={<PublicPart path="dashboard.gateway.providers.row.details" value={{ kind: "provider" }}>{null}</PublicPart>}
        lanes={<ProviderLanes
          kind="provider"
          models={modelsLabel(provider)}
          audience={audience}
          nobody={nobody}
          status={status}
          href={href}
          name={provider.name}
          openLabel={ready ? (focused ? "Manage access" : "Manage") : "Set up"}
        />}
      />
    </PublicPart>
  );
}

function SmartRouterRow({ router, routing, orgSlug }: { router: AutoRouter; routing: AutoRouterRoutingState; orgSlug: string | null }) {
  const { orgContext } = useOrgDashboard();
  const nobody = assignmentIsEmpty(router.assignment);
  const audience = assignmentSummary(router.assignment, { members: orgContext?.members ?? [], teams: orgContext?.teams ?? [] });
  const name = autoRouterModelName(router.name);
  const status: RowStatus = routing === "missing_key"
    ? { label: "Paused", tone: "warning" }
    : nobody
      ? { label: "Give access", tone: "warning" }
      : { label: "Ready", tone: "success" };
  const href = getAiGatewaySmartRouterRoute(orgSlug, router.id, nobody ? "access" : undefined);
  return (
    <PublicPart path="dashboard.gateway.providers.row" value={{ kind: "router" }}>
      <GatewayRow
        rowTestId="auto-router-row"
        href={href}
        stretch
        rowData={{ "data-router-id": router.id }}
        lead={<PublicPart path="dashboard.gateway.providers.row.mark" value={{ kind: "router" }}>
          <RowTile icon={Sparkles} />
        </PublicPart>}
        name={name}
        badge={<PublicPart path="dashboard.gateway.providers.row.details" value={{ kind: "router" }}>{null}</PublicPart>}
        secondLine={<PublicPart path="dashboard.gateway.providers.row.routerType" value={{ label: "Smart Router" }}>
          {({ label }) => label}
        </PublicPart>}
        lanes={<ProviderLanes
          kind="router"
          models={router.models.length === 1 ? "1 model" : `${router.models.length} models`}
          audience={audience}
          nobody={nobody}
          status={status}
          href={href}
          name={name}
          openLabel={nobody ? "Set up" : "Manage"}
        />}
      />
    </PublicPart>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div data-testid="gateway-providers-empty" className={`${AUTOMATION_CARD_CLASS} flex flex-col items-center gap-4 p-4 py-12 text-center`}>
      <PublicPart path="dashboard.gateway.providers.empty" value={{ label: "No providers yet" }}>
        {({ label }) => <h2 className={CARD_TITLE_CLASS}>{label}</h2>}
      </PublicPart>
      {children}
    </div>
  );
}

function ProviderColumns() {
  return (
    <PublicPart path="dashboard.gateway.providers.columns.provider" value={{ label: "Provider" }}>
      {({ label: lead }) => (
        <RowListHeader lead={lead}>
          <RowLaneLabel lane={GATEWAY_LANE.models}>
            <PublicPart path="dashboard.gateway.providers.columns.models" value={{ label: "Models" }}>
              {({ label }) => label}
            </PublicPart>
          </RowLaneLabel>
          <RowLaneLabel lane={GATEWAY_LANE.audience}>
            <PublicPart path="dashboard.gateway.providers.columns.audience" value={{ label: "Who can use it" }}>
              {({ label }) => label}
            </PublicPart>
          </RowLaneLabel>
          <RowLaneLabel lane={GATEWAY_LANE.status}>
            <PublicPart path="dashboard.gateway.providers.columns.status" value={{ label: "Status" }}>
              {({ label }) => label}
            </PublicPart>
          </RowLaneLabel>
          <span role="columnheader" className={`shrink-0 ${GATEWAY_LANE.open}`}>
            <PublicPart path="dashboard.gateway.providers.columns.manage" value={{ label: "Manage" }}>
              {({ label }) => <span className="sr-only">{label}</span>}
            </PublicPart>
          </span>
        </RowListHeader>
      )}
    </PublicPart>
  );
}

export function GatewayProvidersSection() {
  const { orgId, orgSlug, orgContext } = useOrgDashboard();
  const { inferenceProviders, busy, error, reloadProviders } = useOrgInferenceProviders(orgId);
  const smartRouters = useAutoRouters(orgId ?? "");
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? inferenceProviders.filter((provider) => provider.name.toLowerCase().includes(normalized) || provider.providerId.includes(normalized)) : inferenceProviders;
  }, [inferenceProviders, query]);
  const routers = smartRouters.data?.routers ?? [];
  const filteredRouters = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? routers.filter((router) => autoRouterModelName(router.name).toLowerCase().includes(normalized)) : routers;
  }, [routers, query]);
  const routing = smartRouters.data?.routing ?? "unknown";
  const canAddSmartRouter = smartRouters.data?.canEdit === true;
  const empty = !busy && !error && inferenceProviders.length === 0;
  const focused = orgFeatureEnabled(orgContext, "onboardingImprovement");
  const canSeePolicy = orgContext && getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions).canViewDesktopPolicies;
  const createProvider = (
    <PublicPart path="dashboard.gateway.providers.create" value={{ label: "Add a provider", Icon: Plus, empty }}>
      {({ label, Icon }) => (
        <Link href={getNewAiGatewayProviderRoute(orgSlug)} className={buttonVariants({ variant: empty ? "primary" : "secondary", size: "sm" })} data-testid="gateway-provider-create">
          <Icon className="h-4 w-4" aria-hidden="true" />
          {label}
        </Link>
      )}
    </PublicPart>
  );

  return (
    <div>
      {error ? <DenNotice message="Could not load your providers. Your saved configuration has not changed." tone="error" presentation="inline" className="mb-6" action={
        <PublicPart path="dashboard.gateway.providers.retry" value={{ label: "Retry" }}>
          {({ label }) => <DenButton size="sm" variant="secondary" onClick={() => void reloadProviders()}>{label}</DenButton>}
        </PublicPart>
      } /> : null}

      {!focused && empty ? <div className="mb-6"><GatewayWhoCanUseModels /></div> : null}
      {empty ? <EmptyState>{createProvider}</EmptyState> : (
        <>
          {!focused ? <GatewayWhoCanUseModels /> : null}

          <PublicPart path="dashboard.gateway.providers.heading" value={{ label: "Providers" }}>
            {({ label: heading }) => (
              <section aria-labelledby="gateway-providers-heading" className={focused ? undefined : "mt-8"}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h2 id="gateway-providers-heading" className="sr-only">{heading}</h2>
                  <PublicPart path="dashboard.gateway.providers.search" value={{ placeholder: "Filter by name" }}>
                    {({ placeholder }) => <FilterInput placeholder={placeholder} value={query} onChange={setQuery} className="w-64 max-w-full" />}
                  </PublicPart>
                  <div className="flex flex-wrap items-center gap-2">
                    {canAddSmartRouter ? <AddSmartRouterButton missingKey={routing === "missing_key"} /> : null}
                    {createProvider}
                  </div>
                </div>
                <RowList label={heading} busy={busy} header={<ProviderColumns />}>
                  {busy && inferenceProviders.length === 0 ? (
                    <PublicPart path="dashboard.gateway.providers.loading" value={{}}><RowListSkeleton rows={3} /></PublicPart>
                  ) : filtered.length === 0 && filteredRouters.length === 0 ? !error && !busy ? (
                    <PublicPart path="dashboard.gateway.providers.noMatches" value={{ label: "No providers match that filter. Try another name." }}>
                      {({ label }) => <RowListNote>{label}</RowListNote>}
                    </PublicPart>
                  ) : null : (
                    <>
                      {filteredRouters.map((router) => <SmartRouterRow key={router.id} router={router} routing={routing} orgSlug={orgSlug} />)}
                      {filtered.map((provider) => <ProviderRow key={provider.id} provider={provider} orgSlug={orgSlug} orgContext={orgContext} />)}
                    </>
                  )}
                </RowList>
              </section>
            )}
          </PublicPart>
        </>
      )}
      {focused && canSeePolicy ? (
        <p className={`mt-4 text-xs ${MUTED}`}>
          Manage personal API keys, local models and Auto in{" "}
          <PublicPart path="dashboard.gateway.modelAccess.settings" value={{ label: "Model settings" }}>
            {({ label }) => <Link className="font-medium text-foreground underline underline-offset-2" href={`${getOrgSettingsRoute(orgSlug)}#models`}>{label}</Link>}
          </PublicPart>.
        </p>
      ) : null}
    </div>
  );
}
