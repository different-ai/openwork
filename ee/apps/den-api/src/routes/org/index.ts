import type { Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { delegatedRoute } from "../../middleware/index.js"
import { registerOrgActivityRoutes } from "./activity.js"
import { registerOrgAgentPermissionRoutes } from "./agent-permissions.js"
import { registerOrgExtensionRoutes } from "./extensions.js"
import { registerOrgModuleRoutes } from "./modules.js"
import { registerOrgDefaultModelRoutes } from "./default-model.js"
import { registerOrgModelPreferenceRoutes } from "./model-preferences.js"
import { registerOrgAutoRouterRoutes } from "./auto-router.js"
import { registerOrgPromptRoutes } from "./prompts.js"
import { registerOrgApiKeyRoutes } from "./api-keys.js"
import { registerManagedDeploymentConfigurationRoutes } from "./managed-deployment-configuration.js"
import { registerManagedDeploymentRoutes } from "./managed-deployments.js"
import { registerOrgAuditRoutes } from "./audit.js"
import { registerOrgBillingRoutes } from "./billing.js"
import { registerOrgBrandAssetRoutes } from "./brand-assets.js"
import { registerOrgWorkflowRunRoutes } from "./codemode-runs.js"
import { registerOrgWorkflowRoutes } from "./codemode-scripts.js"
import { LEGACY_ORG_PROXY_HEADER } from "../../middleware/user-organizations.js"
import type { OrgRouteVariables } from "./shared.js"
import { registerCloudCodingRoutes } from "./cloud-coding.js"
import { registerCloudCodingApprovalRoutes } from "./cloud-coding-approvals.js"
import { registerDriveRoutes } from "./drive.js"
import { registerOrgCoreRoutes } from "./core.js"
import { registerOrgConfigBlobRoutes } from "./config-blobs.js"
import { registerOrgServiceReadinessRoutes } from "./service-readiness.js"
import { registerOrgMcpAppCatalogRoutes } from "./mcp-app-catalog.js"
import { registerOrgMcpAppStorageRoutes } from "./mcp-app-storage.js"
import { registerDeleteOrganizationRoutes } from "./delete-organization.js"
import { registerOrgDiagnosticsRoutes } from "./diagnostics.js"
import { registerOrgDesktopPolicyRoutes } from "./desktop-policies.js"
import { registerOrgInventoryRevisionRoutes } from "./inventory-revision.js"
import { registerOrgFeatureUsageRoutes } from "./feature-usage.js"
import { registerOrgInvitationRoutes } from "./invitations.js"
import { registerOrgSandboxJoinRoutes } from "./sandbox-join.js"
import { registerGoogleWorkspaceRoutes } from "./google-workspace.js"
import { registerOrgInstallLinkRoutes } from "./install-links.js"
import { registerOrgInferenceProviderRoutes } from "./inference-providers.js"
import { registerOrgInferenceRoutes } from "./inference.js"
import { registerModelsAnalyticsRoutes } from "./models-analytics.js"
import { registerLibraryUsageRoutes } from "./library-usage.js"
import { registerOrgHeadlessSessionRoutes } from "./headless-sessions.js"
import { registerOrgWorkbotUsageRoutes } from "./workbot-usage.js"
import { registerComputerInventoryRoutes } from "./computer-inventory.js"
import { registerOrgComputerRulesRoutes } from "./computer-rules.js"
import { registerComputerSourceRoutes } from "./computer-sources.js"
import { registerOrgComputerRoutes } from "./computers.js"
import { registerOrgOpencodeConfigRoutes } from "./opencode-configs.js"
import { registerOrgMemberComputerRoutes } from "./member-computers.js"
import { registerOrgRemoteDeviceRoutes } from "./remote-devices.js"
import { registerOrgLlmProviderRoutes } from "./llm-providers.js"
import { registerOrgMemberRoutes } from "./members.js"
import { registerOrgPermissionRoutes } from "./permissions.js"
import { registerConnectorAccessRequestRoutes } from "./connector-access-requests.js"
import { registerMcpConnectionRoutes } from "./mcp-connections.js"
import { registerMicrosoft365Routes } from "./microsoft-365.js"
import { registerSlackUploadRoutes } from "./slack-uploads.js"
import { registerOAuthProviderRoutes } from "./oauth-providers.js"
import { registerPluginArchRoutes } from "./plugin-system/routes.js"
import { registerOrgScimRoutes } from "./scim.js"
import { registerOrgSsoRoutes } from "./sso.js"
import { registerOrgResourceRoutes } from "./resources.js"
import { registerOrgTeamRoutes } from "./teams.js"
import { registerOrgWebOriginRoutes } from "./web-origins.js"
import { registerOrgSandboxLinkRoutes } from "./sandbox-link.js"
import { registerOrgWorkbotReadinessRoutes } from "./workbot-readiness.js"
import { registerOrgWorkbotSettingsRoutes } from "./workbot-settings.js"
import { registerOrgWorkbotTeamSettingsRoutes } from "./workbot-team-settings.js"
import { registerGatewayIpNotifications } from "./gateway-ip-notifications.js"
import { registerOrgAutomationSettingsRoutes } from "./automation-settings.js"
import { registerOrgRemoteSessionSettingsRoutes } from "./remote-session-settings.js"
import { registerOrgGatewayApiKeyRoutes } from "./gateway-api-keys.js"
import { registerMyOrgSecretRoutes } from "./my-secrets.js"
import { registerOrgSecretRoutes } from "./secrets.js"

const LEGACY_ORG_PATH_PREFIX = "/v1/orgs/"

function extractLegacyOrgProxyTarget(pathname: string) {
  if (!pathname.startsWith(LEGACY_ORG_PATH_PREFIX)) {
    return null
  }

  const remainder = pathname.slice(LEGACY_ORG_PATH_PREFIX.length)
  const slashIndex = remainder.indexOf("/")
  if (slashIndex <= 0) {
    return null
  }

  const organizationId = remainder.slice(0, slashIndex)
  if (!organizationId.startsWith("org_")) {
    return null
  }

  const targetPath = `/v1${remainder.slice(slashIndex)}`
  if (targetPath === pathname) {
    return null
  }

  return { organizationId, targetPath }
}

export function registerOrgRoutes<T extends { Variables: OrgRouteVariables & RequestIdVariables }>(app: Hono<T>) {
  registerOrgCoreRoutes(app)
  registerDriveRoutes(app)
  registerCloudCodingRoutes(app)
  registerCloudCodingApprovalRoutes(app)
  registerOrgServiceReadinessRoutes(app)
  registerOrgDiagnosticsRoutes(app)
  registerOrgActivityRoutes(app)
  registerOrgInventoryRevisionRoutes(app)
  registerOrgFeatureUsageRoutes(app)
  registerManagedDeploymentRoutes(app)
  registerManagedDeploymentConfigurationRoutes(app)
  registerDeleteOrganizationRoutes(app)
  registerOrgApiKeyRoutes(app)
  registerOrgAuditRoutes(app)
  registerOrgBillingRoutes(app)
  registerOrgBrandAssetRoutes(app)
  registerOrgWorkflowRunRoutes(app)
  registerOrgWorkflowRoutes(app)
  registerOrgMcpAppCatalogRoutes(app)
  registerOrgMcpAppStorageRoutes(app)
  registerOrgDesktopPolicyRoutes(app)
  registerOrgConfigBlobRoutes(app)
  registerOrgAgentPermissionRoutes(app)
  registerOrgModuleRoutes(app)
  registerOrgExtensionRoutes(app)
  registerOrgInferenceRoutes(app)
  registerModelsAnalyticsRoutes(app)
  registerLibraryUsageRoutes(app)
  registerOrgHeadlessSessionRoutes(app)
  registerOrgWorkbotUsageRoutes(app)
  registerComputerInventoryRoutes(app)
  registerOrgComputerRulesRoutes(app)
  registerComputerSourceRoutes(app)
  registerOrgComputerRoutes(app)
  registerOrgOpencodeConfigRoutes(app)
  registerOrgMemberComputerRoutes(app)
  registerOrgRemoteDeviceRoutes(app)
  registerOrgScimRoutes(app)
  registerOrgSsoRoutes(app)
  registerOrgInvitationRoutes(app)
  registerOrgSandboxJoinRoutes(app)
  registerOrgInstallLinkRoutes(app)
  registerOrgLlmProviderRoutes(app)
  registerOrgInferenceProviderRoutes(app)
  registerOrgGatewayApiKeyRoutes(app)
  registerOrgMemberRoutes(app)
  registerOrgPermissionRoutes(app)
  registerOAuthProviderRoutes(app)
  registerGoogleWorkspaceRoutes(app)
  registerMicrosoft365Routes(app)
  registerSlackUploadRoutes(app)
  registerConnectorAccessRequestRoutes(app)
  registerMcpConnectionRoutes(app)
  registerPluginArchRoutes(app)
  registerOrgResourceRoutes(app)
  registerOrgTeamRoutes(app)
  registerOrgWebOriginRoutes(app)
  registerOrgWorkbotSettingsRoutes(app)
  registerOrgSandboxLinkRoutes(app)
  registerOrgWorkbotTeamSettingsRoutes(app)
  registerGatewayIpNotifications(app)
  registerOrgAutomationSettingsRoutes(app)
  registerOrgRemoteSessionSettingsRoutes(app)
  registerOrgWorkbotReadinessRoutes(app)
  registerOrgDefaultModelRoutes(app)
  registerOrgModelPreferenceRoutes(app)
  registerOrgAutoRouterRoutes(app)
  registerOrgPromptRoutes(app)
  registerOrgSecretRoutes(app)
  registerMyOrgSecretRoutes(app)

  app.all("/v1/orgs/:orgId/*", delegatedRoute, async (c) => {
    const url = new URL(c.req.raw.url)
    const target = extractLegacyOrgProxyTarget(url.pathname)
    if (!target) {
      return c.json({ error: "not_found" }, 404)
    }

    const proxiedUrl = new URL(url)
    proxiedUrl.pathname = target.targetPath

    const headers = new Headers(c.req.raw.headers)
    headers.set(LEGACY_ORG_PROXY_HEADER, target.organizationId)

    const proxiedRequest = new Request(new Request(proxiedUrl, c.req.raw), { headers })

    return app.fetch(proxiedRequest)
  })
}
