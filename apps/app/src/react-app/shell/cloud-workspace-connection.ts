import type { DenSettings } from "@/app/lib/den";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { CLOUD_ENGINE_PATH, cloudEngineBaseUrl, cloudEngineScope } from "@/react-app/kernel/cloud-engine";
import type { RouteWorkspace } from "./route-workspaces";
import { t } from "@/i18n";

const ENGINE_MOUNT_SUFFIX = "/opencode2";

export type CloudWorkspaceConnection = {
  server: { baseUrl: string; token: string; cloudEngine: true };
  workspace: RouteWorkspace;
};

export function cloudWorkspaceConnection(settings: DenSettings): CloudWorkspaceConnection | null {
  const token = settings.authToken?.trim() ?? "";
  const organizationId = settings.activeOrgId?.trim() ?? "";
  if (!token || !organizationId || !CLOUD_ENGINE_PATH.endsWith(ENGINE_MOUNT_SUFFIX)) return null;
  const engineBaseUrl = cloudEngineBaseUrl(settings);
  return {
    server: { baseUrl: engineBaseUrl.slice(0, -ENGINE_MOUNT_SUFFIX.length), token, cloudEngine: true },
    workspace: {
      id: cloudEngineScope(organizationId),
      name: t("settings.group_cloud"),
      displayName: t("settings.group_cloud"),
      displayNameResolved: t("settings.group_cloud"),
      path: "",
      preset: "starter",
      workspaceType: "local",
    },
  };
}

export function engineChatRouting(
  routingByServer: Record<string, boolean>,
  endpoint: Pick<ResolvedWorkspaceEndpoint, "baseUrl" | "token" | "client"> | null | undefined,
): boolean | undefined {
  if (endpoint && !endpoint.client) return true;
  return routingByServer[JSON.stringify([endpoint?.baseUrl, endpoint?.token])];
}
