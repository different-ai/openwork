"use client";

import { dashboardLocation } from "../../../_lib/dashboard-host";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Laptop } from "lucide-react";
import { DashboardPageTemplate } from "../../../_components/ui/dashboard-page-template";
import { computerSettingsRoute, getComputersRoute, getOrgAccessFlags, orgFeatureEnabled } from "../../../_lib/den-org";
import { ComputerRulesSection } from "./computer-rules-section";
import { SandboxLinkSection } from "./sandbox-link-section";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { RowListSkeleton } from "./computer-rows";
import { ComputersScreen } from "./computers-screen";
import { OrganizationInventoryScreen } from "./inventory-admin-screen";

function scrollToSandboxes(node: HTMLDivElement | null) {
  if (node && dashboardLocation().hash === "#sandboxes") node.scrollIntoView({ block: "start" });
}

export function ComputersInventoryRoute() {
  const { orgId, orgContext, orgSlug } = useOrgDashboard();
  const settings = useSearchParams().get("tab") === "settings";
  if (!orgId || !orgContext || orgId !== orgContext.organization.id) return <div aria-busy="true" aria-label="Computers"><DenSkeleton className="mb-8 h-6 w-32" /><RowListSkeleton rows={5} /></div>;
  if (!orgFeatureEnabled(orgContext, "computers")) return <ComputersScreen />;
  const { currentMember, organization } = orgContext;
  const access = getOrgAccessFlags(currentMember.role, currentMember.isOwner, currentMember.permissions);
  if (!access.canViewComputers) return <ComputersScreen />;
  const dedicatedSettings = computerSettingsRoute(orgContext, access);
  if (dedicatedSettings && settings) {
    return <DashboardPageTemplate key={`${orgId}:${currentMember.id}`} icon={Laptop} title="Computer settings" description={null} measure>
      <Link href={getComputersRoute(orgSlug)} className="text-[13px] underline underline-offset-2">Back to computers</Link>
      <ComputerRulesSection orgId={orgId} canEdit={access.canManageSettings} />
      {orgFeatureEnabled(orgContext, "sandboxLink") ? (
        <div id="sandboxes" tabIndex={-1} className="scroll-mt-6" ref={scrollToSandboxes}>
          <SandboxLinkSection orgId={orgId} canView={access.canViewComputers} canManage={access.canManageSettings} />
        </div>
      ) : null}
    </DashboardPageTemplate>;
  }
  return <OrganizationInventoryScreen dedicatedSettings={dedicatedSettings} key={`${orgId}:${currentMember.id}`} scope={{ orgId, memberId: currentMember.id, admin: true, orgName: organization.name }}
    orgSlug={orgSlug} canDisconnect={access.canDisconnectComputers} />;
}
