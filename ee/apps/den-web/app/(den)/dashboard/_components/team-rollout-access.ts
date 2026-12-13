import { getOrgAccessFlags, orgFeatureEnabled, type DenOrgContext } from "../../_lib/den-org";

export function rolloutAccess(context: DenOrgContext | null): "hidden" | "locked" | "allowed" {
  if (!context || !orgFeatureEnabled(context, "teamRolloutReadiness")) return "hidden";
  if (context.deploymentCapabilities.version !== 1 || context.deploymentCapabilities.aiGateway !== true) return "hidden";

  const { role, isOwner, permissions } = context.currentMember;
  if (!permissions) return "locked";
  const access = getOrgAccessFlags(role, isOwner, permissions);
  return access.canViewTeams && access.canViewGatewayProviders ? "allowed" : "locked";
}
