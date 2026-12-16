import { getOrgAccessFlags, orgFeatureEnabled, parseOrgContextPayload, type DenOrgContext } from "../../../apps/den-web/app/(den)/_lib/den-org"
import type { DenOrgMode } from "../../../apps/den-web/app/(den)/_lib/runtime-config"
import { canOpenAdminRoute } from "../../../apps/den-web/app/(den)/dashboard/_lib/admin-route-access"
import { buildDashboardNavSections } from "../../../apps/den-web/app/(den)/dashboard/_lib/dashboard-navigation"
import { desktopPolicyScreenRemoved } from "../../../apps/den-web/app/(den)/dashboard/_lib/desktop-policy-screen-rollout"
import { workbotSettingsInTeams } from "../../../apps/den-web/app/(den)/dashboard/_lib/workbot-settings-rollout"

export function permissions(context: DenOrgContext) {
  const member = context.currentMember
  return getOrgAccessFlags(member.role, member.isOwner, member.permissions)
}

export function mayOpen(context: DenOrgContext, path: string) {
  const access = permissions(context)
  const section = path.split("/")[2]
  switch (section) {
    case "audit-logs": return access.canViewAuditLogs && context.capabilities.auditLogs
    case "auth-security": return access.canViewScim || access.canViewSso
    case "cloud-coding": return orgFeatureEnabled(context, "cloudCoding")
    case "agents": if (!orgFeatureEnabled(context, "personalAgents")) return false
      break
    case "capabilities": if (!orgFeatureEnabled(context, "deploymentCapabilitiesView")) return false
      break
    case "deployments": if (!orgFeatureEnabled(context, "managedDeployments")) return false
      break
    case "secrets": if (!orgFeatureEnabled(context, "orgSecrets")) return false
      break
    case "tool-tester": if (!context.capabilities.mcpConnections) return false
  }
  return canOpenAdminRoute(path, access, context.canManageDeploymentServices)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function organizationAccess(raw: unknown) {
  const context = parseOrgContextPayload(raw)
  if (!isRecord(raw) || !context?.currentMember.permissions || !orgFeatureEnabled(context, "organizationSetting")) return null
  const orgMode: DenOrgMode = raw.orgMode === "multi_org" || raw.orgMode === "single_org" ? raw.orgMode
    : context.deploymentCapabilities.deployment === "cloud" ? "multi_org" : "single_org"
  const entitlements = isRecord(raw.entitlements) ? raw.entitlements : {}
  context.entitlements = {
    sso: entitlements.sso === true,
    scim: entitlements.scim === true,
    desktopPolicies: entitlements.desktopPolicies === true,
    orgControls: entitlements.orgControls === true,
    analytics: entitlements.analytics === true,
    auditLogs: entitlements.auditLogs === true,
  }
  context.capabilities.workflows = isRecord(raw.capabilities) && raw.capabilities.workflows === true
  const sections = buildDashboardNavSections({
    orgSlug: context.organization.slug,
    organizationId: context.organization.id,
    access: permissions(context),
    capabilities: context.capabilities,
    orgMode,
    runtimeConfigLoaded: true,
    managedDeployments: orgFeatureEnabled(context, "managedDeployments"),
    personalAgents: orgFeatureEnabled(context, "personalAgents"),
    cloudCoding: orgFeatureEnabled(context, "cloudCoding"),
    orgSecrets: orgFeatureEnabled(context, "orgSecrets"),
    orgSettingsNavigation: orgFeatureEnabled(context, "orgSettingsNavigation"),
    workbotSettingsPage: orgFeatureEnabled(context, "workbotSettingsPage"),
    capabilitiesView: orgFeatureEnabled(context, "deploymentCapabilitiesView"),
    canManageDeploymentServices: context.canManageDeploymentServices,
    desktopPolicyScreenRemoved: desktopPolicyScreenRemoved(context),
    workbotSettingsInTeams: workbotSettingsInTeams(context),
    workbotAdminPane: orgFeatureEnabled(context, "workbotAdminPane"),
  }).filter(section => section.label !== "Work")
  const links = sections.flatMap(section => section.items.flatMap(item => item.children ?? [item]))
  const home = links.find(link => link.href === "/dashboard/org-settings") ?? links.find(link => mayOpen(context, link.href))
  if (!home) return null
  const publicApiUrl = typeof raw.publicApiUrl === "string" ? raw.publicApiUrl : undefined
  return { sections, context, orgMode, publicApiUrl, home: home.href, allowed: (href: string) => mayOpen(context, href.split(/[?#]/)[0]) }
}

export type OrganizationAccess = NonNullable<ReturnType<typeof organizationAccess>>
