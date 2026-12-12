"use client";

import { ChevronRight, Copy, LockKeyhole, RefreshCw } from "lucide-react";
import { useState } from "react";
import { DenButton } from "../../../_components/ui/button";
import { DenChip } from "../../../_components/ui/chip";
import { DenNotice } from "../../../_components/ui/notice";
import { DenPageHeader } from "../../../_components/ui/page-header";
import { getAiGatewayUsersTeamsRoute, getComputersRoute, getEveryoneRoute, getOrgAccessFlags, getOrgSettingsRoute, getWorkbotSettingsRoute, orgFeatureEnabled, type DenOrgContext } from "../../../_lib/den-org";
import { ItemPage } from "../../_components/item-header";
import { useGatewayAccessProviders, type GatewayAccessProvider } from "../../_components/gateway-subject-access-data";
import { useWorkbotReadiness } from "../../_components/workbot-readiness-data";
import { useWorkbotTeamSettings } from "../../_components/workbot-team-settings-data";
import { workbotSettingsInTeams } from "../../_lib/workbot-settings-rollout";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { catalog, controlRows, customerNote, type Capability, type ControlRow, type MapInput } from "./control-map";

function grantSummary(providers: GatewayAccessProvider[]): MapInput["grants"] {
  const active = providers.filter(provider => provider.status === "active");
  if (!active.length) return "No active provider";
  return active.some(provider => provider.accessGrants.some(grant =>
    provider.modelGroups.some(group => group.id === grant.modelGroupId && group.status === "active" && group.modelIds.length > 0)
    && provider.credentialSets.some(set => set.id === grant.credentialSetId && set.status === "active"))) ? "Grants configured" : "No model grants";
}

const grid = "grid grid-cols-1 gap-2 sm:grid-cols-[1.35fr_1fr_1fr_1fr] sm:items-center sm:gap-4";

function MapRow({ item, href }: { item: ControlRow; href?: string }) {
  const [copied, setCopied] = useState("");
  const note = customerNote(item);
  async function copy() {
    try {
      await navigator.clipboard.writeText(note);
      setCopied("Copied");
    } catch {
      setCopied("Copy failed. Select the text above.");
    }
  }
  return <details className="group border-b border-[var(--dls-border)]" data-testid={`control-${item.id}`}>
    <summary data-testid={`expand-${item.id}`} className={`${grid} cursor-pointer list-none py-3 text-[13px] hover:bg-[var(--dls-hover)] [&::-webkit-details-marker]:hidden`}>
      <span className="flex items-center gap-2 font-medium"><ChevronRight aria-hidden className="size-4 text-gray-500 transition-transform group-open:rotate-90" />{catalog[item.id].label}</span>
      <span><span className="sm:hidden">Setup: </span>{item.setup}</span>
      <span><span className="sm:hidden">Policy: </span>{item.policy}</span>
      <span><span className="sm:hidden">Health: </span><DenChip tone={item.health === "Ready" ? "success" : ["Misconfigured", "Unreachable"].includes(item.health) ? "warning" : "neutral"}>{item.health}</DenChip></span>
    </summary>
    <div className="pb-5 pl-6 pr-3 text-[13px] leading-5 text-[var(--dls-text-secondary)]">
      <div className="max-w-[80ch] space-y-1.5 pt-2">
        <p className="font-medium text-[var(--dls-text-primary)]">{item.impact}</p>
        {item.next.map(line => <p key={line}>{line}</p>)}
        <p className="pt-1"><span className="font-medium text-[var(--dls-text-primary)]">Verify: </span>{catalog[item.id].verify}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <DenButton data-testid={`copy-${item.id}`} variant="secondary" size="sm" onClick={copy} aria-label={`Copy ${catalog[item.id].label} instructions`}><Copy className="size-3.5" aria-hidden />Copy instructions</DenButton>
        {href && <DenButton variant="ghost" size="inline" href={href}>View settings</DenButton>}
        <span role="status">{copied}</span>
      </div>
    </div>
  </details>;
}

function WorkspaceMap({ context, id }: { context: DenOrgContext; id: string }) {
  const { orgSlug } = useOrgDashboard();
  const member = context.currentMember;
  const access = getOrgAccessFlags(member.role, member.isOwner, member.permissions);
  const deployment = context.deploymentCapabilities;
  const canReadWorkbot = access.canViewModelsSettings || access.canManageModelsSettings;
  const canReadGateway = access.canViewGatewayProviders || access.canManageGatewayProviders;
  const teams = useWorkbotTeamSettings(id, canReadWorkbot);
  const readiness = useWorkbotReadiness(id, canReadWorkbot);
  const providers = useGatewayAccessProviders(id, deployment.aiGateway && canReadGateway);
  const facts = deployment.controlMap;
  if (!facts) return <DenNotice tone="neutral" message="This server did not report installation settings for your account." />;
  const view = canReadWorkbot && teams.isSuccess && !teams.isFetching ? teams.data : undefined;
  const needs = canReadWorkbot && readiness.isSuccess && !readiness.isFetching ? readiness.data : undefined;
  const rows = controlRows({
    facts, gateway: deployment.aiGateway, workbot: context.capabilities.workbot === true,
    services: deployment.serviceReadiness,
    grants: deployment.aiGateway && canReadGateway && providers.isSuccess && !providers.isFetching ? grantSummary(providers.data) : undefined,
    workbotPolicy: !view ? undefined : view.teams.some(team => !team.enabled.inherit && team.enabled.value !== view.organization.enabled)
      ? "Team exceptions" : view.organization.enabled ? "Everyone" : "Off",
    needsProvider: needs?.organizationGatewayRequired === undefined ? undefined : needs.organizationGatewayRequired && !needs.hasGatewayProvider,
    computerSetup: orgFeatureEnabled(context, "adminComputerSetup") || orgFeatureEnabled(context, "computerGrants"),
  });
  const links: Partial<Record<Capability, string>> = {
    desktopAutomations: getOrgSettingsRoute(orgSlug), cloudAutomations: getOrgSettingsRoute(orgSlug),
    ...(canReadWorkbot ? { workbot: workbotSettingsInTeams(context) ? `${getEveryoneRoute(orgSlug)}?tab=workbot` : getWorkbotSettingsRoute(orgSlug) } : {}),
    ...(access.canViewComputers ? { cloudComputers: getComputersRoute(orgSlug) } : {}),
    ...(canReadGateway && deployment.aiGateway ? { aiGateway: getAiGatewayUsersTeamsRoute(orgSlug) } : {}),
  };
  const last = deployment.serviceReadiness?.checkedAt;
  return <div data-testid="control-map">
    <div className={`${grid} hidden border-b border-[var(--dls-border)] pb-2 text-xs text-[var(--dls-text-secondary)] sm:grid`}>
      <span className="pl-6">Capability</span><span>Setup</span><span>Workspace policy</span><span>Health at last check</span>
    </div>
    {rows.map(item => <MapRow key={item.id} item={item} href={links[item.id]} />)}
    <p className="mt-4 text-xs text-[var(--dls-text-secondary)]">{last ? `Service check: ${new Date(last).toLocaleString()}.` : "No recent service check."} Individual access and billing are not verified.</p>
  </div>;
}

export function CapabilitiesScreen() {
  const { orgContext, orgId, refreshOrgData } = useOrgDashboard();
  const enabled = orgFeatureEnabled(orgContext, "deploymentCapabilitiesView");
  return <ItemPage testId="capabilities-screen" wide>
    <DenPageHeader title="Control map" size="compact" action={enabled && <DenButton variant="secondary" size="sm" onClick={() => void refreshOrgData()}><RefreshCw className="size-3.5" aria-hidden />Refresh</DenButton>} />
    {enabled && orgContext && orgId && orgContext.deploymentCapabilities.controlMap
      ? <WorkspaceMap key={orgId} context={orgContext} id={orgId} />
      : <DenNotice tone="neutral" icon={LockKeyhole} message={enabled ? "This server did not report installation settings for your account." : "Control map is off for this workspace."} />}
  </ItemPage>;
}
