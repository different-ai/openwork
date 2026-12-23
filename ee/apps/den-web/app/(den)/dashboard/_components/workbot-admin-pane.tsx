"use client";

import { dashboardLocation } from "../../_lib/dashboard-host";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { ServiceReadinessNotice } from "../../_components/service-readiness-notice";
import { DashboardPageTemplate } from "../../_components/ui/dashboard-page-template";
import { DenNotice } from "../../_components/ui/notice";
import { getWorkbotSettingsRoute } from "../../_lib/den-org";
import { markFeatureUsed } from "../../_lib/feature-usage";
import { workbotSettingsInTeams } from "../_lib/workbot-settings-rollout";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { LinkButton } from "./item-list";
import { teamScopeOf } from "./team-scope";
import { WorkbotPanel } from "./team-workbot-panel";
import { AGENT_HEALTH_ANCHOR } from "./workbot-agent-scope";
import { WorkbotDraftGuard } from "./workbot-draft-guard";
import { WorkbotScopePicker } from "./workbot-scope-picker";
import { useWorkbotTeamSettings } from "./workbot-team-settings-data";

export function WorkbotAdminPane({ legacy }: { legacy: ReactNode }) {
  const { orgContext, orgId, orgSlug } = useOrgDashboard();
  const router = useRouter();
  const searchParams = useSearchParams();
  const everyoneHref = getWorkbotSettingsRoute(orgSlug);
  const scoped = workbotSettingsInTeams(orgContext);
  const teamIds = searchParams.getAll("team");
  const requestedTeam = teamIds.length === 1 ? teamIds[0] : undefined;
  const team = scoped && requestedTeam?.trim()
    ? orgContext?.teams.find(({ id }) => id === requestedTeam)
    : undefined;
  const summary = useWorkbotTeamSettings(orgId ?? "", Boolean(team && orgId));
  const invalidTeam = teamIds.length > 0 && (!team || (summary.isSuccess && !summary.data.teams.some((row) => row.teamId === team.id)));
  const showEveryone = scoped && teamIds.length === 0;
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scoped && !invalidTeam) markFeatureUsed("workbotAdminPane");
  }, [scoped, invalidTeam]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!showEveryone || !panel || dashboardLocation().hash !== `#${AGENT_HEALTH_ANCHOR}`) return;

    const scrollToHealth = () => {
      const health = panel.querySelector(`#${AGENT_HEALTH_ANCHOR}`);
      if (!health) return false;
      if (dashboardLocation().hash === `#${AGENT_HEALTH_ANCHOR}`) health.scrollIntoView({ block: "start" });
      return true;
    };
    if (scrollToHealth()) return;
    const observer = new MutationObserver(() => {
      if (scrollToHealth()) observer.disconnect();
    });
    observer.observe(panel, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [orgId, showEveryone]);

  if (!scoped && !invalidTeam) return legacy;

  const teamId = team?.id ?? null;
  return (
    <div data-testid="workbot-settings-screen">
      <DashboardPageTemplate title="Workbot settings" description={null} measure>
        {invalidTeam ? (
          <DenNotice
            tone="warning"
            message="This team isn't available. It may have been removed, or you may not have access."
            action={<LinkButton href={everyoneHref} replace size="sm">Open Everyone’s settings</LinkButton>}
          />
        ) : (
          <div className="grid gap-4">
            <ServiceReadinessNotice capabilities={orgContext?.deploymentCapabilities} />
            <WorkbotDraftGuard key={orgId}>
              {(guard) => (
                <>
                  <WorkbotScopePicker teamId={teamId} onChange={(nextTeamId) => {
                    if (nextTeamId === teamId) return;
                    const href = nextTeamId === null ? everyoneHref : `${everyoneHref}?team=${encodeURIComponent(nextTeamId)}`;
                    guard(() => router.push(href, { scroll: false }));
                  }} />
                  <div ref={panelRef} className="[&_[data-section=workbot-proactive-health]]:scroll-mt-32">
                    <WorkbotPanel key={teamId === null ? "everyone" : `team:${teamId}`} scope={teamScopeOf(team ?? null)} standalone />
                  </div>
                </>
              )}
            </WorkbotDraftGuard>
          </div>
        )}
      </DashboardPageTemplate>
    </div>
  );
}
