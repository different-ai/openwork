"use client";

import { ChevronRight, Copy, LockKeyhole, RefreshCw } from "lucide-react";
import { useState } from "react";
import { DenButton } from "../../../_components/ui/button";
import { DenChip } from "../../../_components/ui/chip";
import { DenNotice } from "../../../_components/ui/notice";
import { DenPageHeader } from "../../../_components/ui/page-header";
import { getAiGatewayUsersTeamsRoute, getAiGatewayProvidersRoute, getComputersRoute, getOrgAccessFlags, orgFeatureEnabled, type DenOrgContext } from "../../../_lib/den-org";
import { adminServicesTransport } from "../../../../../components/admin/services/admin-services-transport";
import { useServicesReadiness } from "../../../../../components/services/use-services-readiness";
import { OrgAutomationSettingsSection } from "../../_components/org-automation-settings-section";
import { WorkbotPanel } from "../../_components/team-workbot-panel";
import { EVERYONE_SCOPE } from "../../_components/team-scope";
import { useComputers } from "../computers/computers-data";
import { clearComputerFilters } from "../computers/computers-format";
import { ItemPage } from "../../_components/item-header";
import { useGatewayAccessProviders, type GatewayAccessProvider } from "../../_components/gateway-subject-access-data";
import { useWorkbotReadiness } from "../../_components/workbot-readiness-data";
import { useWorkbotTeamSettings } from "../../_components/workbot-team-settings-data";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { catalog, controlRows, customerNote, type Capability, type ControlRow, type MapInput } from "./control-map";

function grantSummary(providers: GatewayAccessProvider[]): MapInput["grants"] {
  const active = providers.filter(provider => provider.status === "active");
  if (!active.length) return "No active provider";
  return active.some(provider => provider.accessGrants.some(grant =>
    provider.modelGroups.some(group => group.id === grant.modelGroupId && group.status === "active" && group.modelIds.length > 0)
    && provider.credentialSets.some(set => set.id === grant.credentialSetId && set.status === "active"))) ? "Grants configured" : "No model grants";
}

const grid = "grid grid-cols-1 gap-2 sm:grid-cols-[1.4fr_1fr_1fr_0.9fr_1fr] sm:items-center sm:gap-4";

type Action = { label: string; href: string } | { label: string; panel: React.ReactNode };

function MapRow({ item, action }: { item: ControlRow; action?: Action }) {
  const [expanded, setExpanded] = useState(false);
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
  return <details onToggle={event => setExpanded(event.currentTarget.open)} className="group border-b border-[var(--dls-border)]" data-testid={`control-${item.id}`}>
    <summary data-testid={`expand-${item.id}`} className={`${grid} cursor-pointer list-none py-3 text-[13px] hover:bg-[var(--dls-hover)] [&::-webkit-details-marker]:hidden`}>
      <span className="flex items-center gap-2 font-medium"><ChevronRight aria-hidden className="size-4 text-gray-500 transition-transform group-open:rotate-90" />{catalog[item.id].label}</span>
      <span><span className="sm:hidden">Setup: </span>{item.setup}</span>
      <span><span className="sm:hidden">Policy: </span>{item.policy}</span>
      <span><span className="sm:hidden">Health: </span><DenChip tone={item.health === "Ready" ? "success" : ["Misconfigured", "Unreachable"].includes(item.health) ? "warning" : "neutral"}>{item.health}</DenChip></span>
      <span className="text-xs font-medium text-[var(--dls-text-secondary)] sm:text-right">{expanded ? "Hide details" : action?.label ?? "See setup steps"}</span>
    </summary>
    <div className="pb-5 pl-6 pr-3 text-[13px] leading-5 text-[var(--dls-text-secondary)]">
      <div className="max-w-[80ch] space-y-1.5 pt-2">
        <p className="font-medium text-[var(--dls-text-primary)]">{item.impact}</p>
        {item.next.map(line => <p key={line}>{line}</p>)}
        <p className="pt-1"><span className="font-medium text-[var(--dls-text-primary)]">Verify: </span>{catalog[item.id].verify}</p>
      </div>
      {expanded && action && "panel" in action && <div className="mt-4">{action.panel}</div>}
      <div className="mt-3 flex flex-wrap items-center gap-4">
        {action && "href" in action && <DenButton data-testid={`action-${item.id}`} href={action.href} variant="secondary" size="sm">{action.label}</DenButton>}
        <DenButton data-testid={`copy-${item.id}`} variant="ghost" size="sm" onClick={copy} aria-label={`Copy ${catalog[item.id].label} instructions`}><Copy className="size-3.5" aria-hidden />Copy instructions</DenButton>
        <span role="status">{copied}</span>
      </div>
    </div>
  </details>;
}

function WorkspaceMap({ context, id }: { context: DenOrgContext; id: string }) {
  const { orgSlug, refreshOrgData } = useOrgDashboard();
  const [savedPolicy, setSavedPolicy] = useState<MapInput["facts"]["policy"]>();
  const member = context.currentMember;
  const access = getOrgAccessFlags(member.role, member.isOwner, member.permissions);
  const deployment = context.deploymentCapabilities;
  const canReadWorkbot = access.canViewModelsSettings || access.canManageModelsSettings;
  const canReadGateway = access.canViewGatewayProviders || access.canManageGatewayProviders;
  const teams = useWorkbotTeamSettings(id, canReadWorkbot);
  const readiness = useWorkbotReadiness(id, canReadWorkbot);
  const providers = useGatewayAccessProviders(id, deployment.aiGateway && canReadGateway);
  const facts = deployment.controlMap;
  const canCheck = facts?.canCheckServices === true;
  const { state, checkNow, cooldown } = useServicesReadiness(canCheck, adminServicesTransport);
  const services = (canCheck && state.snapshot) || deployment.serviceReadiness;
  const machines = useComputers(id, { ...clearComputerFilters(), kind: "vm" }, access.canViewComputers);
  if (!facts) return <DenNotice tone="neutral" message="This server did not report installation settings for your account." />;
  const view = canReadWorkbot && teams.isSuccess && !teams.isFetching ? teams.data : undefined;
  const needs = canReadWorkbot && readiness.isSuccess && !readiness.isFetching ? readiness.data : undefined;
  const grants = deployment.aiGateway && canReadGateway && providers.isSuccess && !providers.isFetching ? grantSummary(providers.data) : undefined;
  const rows = controlRows({
    facts: { ...facts, policy: savedPolicy ?? facts.policy }, gateway: deployment.aiGateway, workbot: context.capabilities.workbot === true,
    services, grants,
    inventory: access.canViewComputers && machines.isSuccess ? machines.data : undefined,
    workbotPolicy: !view ? undefined : view.teams.some(team => !team.enabled.inherit && team.enabled.value !== view.organization.enabled)
      ? "Team exceptions" : view.organization.enabled ? "Everyone" : "Off",
    needsProvider: needs?.organizationGatewayRequired === undefined ? undefined : needs.organizationGatewayRequired && !needs.hasGatewayProvider,
    computerSetup: orgFeatureEnabled(context, "adminComputerSetup") || orgFeatureEnabled(context, "computerGrants"),
  });
  const actions: Partial<Record<Capability, Action>> = {};
  if (facts.desktopEnabled) actions.desktopAutomations = { label: "Manage policy", panel: <OrgAutomationSettingsSection placement="desktop" canManage={access.canManageSettings} onSaved={setSavedPolicy} /> };
  if (facts.automationRuntime && facts.runnerConfigured) actions.cloudAutomations = { label: "Manage policy", panel: <OrgAutomationSettingsSection placement="cloud" canManage={access.canManageSettings} onSaved={setSavedPolicy} /> };
  if (canReadWorkbot) actions.workbot = { label: "Everyone’s policy", panel: <WorkbotPanel policyOnly scope={EVERYONE_SCOPE} /> };
  if (access.canViewComputers) actions.cloudComputers = { label: "See registered VMs", href: `${getComputersRoute(orgSlug)}?kind=vm` };
  if (access.canViewGatewayProviders && deployment.aiGateway) actions.aiGateway = grants === "Grants configured"
    ? { label: "Review model access", href: getAiGatewayUsersTeamsRoute(orgSlug) }
    : { label: "Review AI providers", href: getAiGatewayProvidersRoute(orgSlug) };
  const last = services?.checkedAt;
  const checking = canCheck && state.pending;
  const summary = checking ? "Checking deployment services…" : last ? `Last service check: ${new Date(last).toLocaleString()}`
    : canCheck ? "No completed service check yet." : "No service check recorded. Only a platform admin can run one.";
  return <div data-testid="control-map">
    <DenPageHeader title="Control map" size="compact" state={<span role="status">{summary}</span>} action={<div className="flex flex-wrap gap-2">
      <DenButton variant="ghost" size="sm" disabled={checking} onClick={() => void refreshOrgData()}><RefreshCw className="size-3.5" aria-hidden />Reload settings</DenButton>
      {canCheck && <DenButton data-testid="check-services" variant="secondary" size="sm" loading={checking} disabled={cooldown || checking} onClick={checkNow}>{cooldown && !checking ? "Checked recently" : "Check services"}</DenButton>}
    </div>} />
    {canCheck && state.message && <DenNotice tone="warning" message={state.message} />}
    <div className="mt-6">
    <div className={`${grid} hidden border-b border-[var(--dls-border)] pb-2 text-xs text-[var(--dls-text-secondary)] sm:grid`}>
      <span className="pl-6">Capability</span><span>Setup</span><span>Policy or options</span><span>Last check</span><span className="text-right">Next step</span>
    </div>
    {rows.map(item => <MapRow key={item.id} item={item} action={actions[item.id]} />)}
    </div>
    <p className="mt-4 text-xs text-[var(--dls-text-secondary)]">Service checks do not verify individual access or billing.</p>
  </div>;
}

export function CapabilitiesScreen() {
  const { orgContext, orgId } = useOrgDashboard();
  const enabled = orgFeatureEnabled(orgContext, "deploymentCapabilitiesView");
  return <ItemPage testId="capabilities-screen" wide>
    {enabled && orgContext && orgId && orgContext.organization.id === orgId && orgContext.deploymentCapabilities.controlMap
      ? <WorkspaceMap key={orgId} context={orgContext} id={orgId} />
      : <DenNotice tone="neutral" icon={LockKeyhole} message={enabled ? "This server did not report installation settings for your account." : "Control map is off for this workspace."} />}
  </ItemPage>;
}
