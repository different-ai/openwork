import { useMemo } from "react";
import { MCP_APP_LAUNCH_TOOL_NAME, parseMcpAppResourceUri } from "@openwork/types/mcp-app";
import { DenApiError, type DenClient } from "@/app/lib/den";
import { mcpAppSandbox, OpenworkServerError } from "@/app/lib/openwork-server";
import { useHostedWebRuntime } from "@/react-app/kernel/hosted-web-runtime";
import type { McpAppOrigin } from "@/components/chat/mcp-app-origin";
import { t } from "@/i18n";

async function request<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (cause) {
    if (cause instanceof DenApiError) throw new OpenworkServerError(cause.status, cause.code, cause.message, cause.details);
    throw cause;
  }
}

export function cloudArtifactHost(den: Pick<DenClient, "resolveCloudArtifact" | "callCloudArtifact">, orgId: string, baseUrl: string): Pick<McpAppOrigin, "client" | "workspaceId"> {
  const workspaceId = `cloud:${orgId}`;
  const launches = new Map<string, { serverName: string; resourceUri: string; appId: string; revisionId: string }>();
  return {
    workspaceId,
    client: {
      baseUrl,
      mcpAppSandbox: (app, origin) => mcpAppSandbox(baseUrl, app, origin, false),
      async resolveMcpApp(scope, _, launch, context, options) {
        const ref = launch && parseMcpAppResourceUri(launch.resourceUri);
        if (scope !== workspaceId || context?.sessionId !== null || !ref || !launch
          || launch.connectionId !== ref.appId || launch.toolName !== MCP_APP_LAUNCH_TOOL_NAME) return { app: null };
        const page = await request(den.resolveCloudArtifact(orgId, ref.appId, ref.revisionId, options?.signal));
        options?.signal?.throwIfAborted();
        const app = { ...page, toolName: launch.toolName, resourceUri: launch.resourceUri, prefersBorder: true };
        if (context.readOnly) return { app };
        const launchId = crypto.randomUUID();
        launches.set(launchId, { ...ref, serverName: page.serverName, resourceUri: launch.resourceUri });
        return { app: { ...app, launchId } };
      },
      async callMcpAppTool(scope, payload, options) {
        const launch = payload.launchId && launches.get(payload.launchId);
        if (scope !== workspaceId || !launch || payload.sessionId !== null || launch.serverName !== payload.serverName
          || launch.resourceUri !== payload.resourceUri || payload.expectedResourceDigest !== undefined) {
          throw new OpenworkServerError(422, "stale_launch_context", t("app.reopen_this_artifact_to_use_its_actions"));
        }
        const { name, arguments: args, approved, checkOnly } = payload;
        return request(den.callCloudArtifact(orgId, launch.appId, launch.revisionId, { name, arguments: args, approved, checkOnly }, options?.signal));
      },
      async releaseMcpApp(scope, id) {
        return { released: scope === workspaceId && launches.delete(id) };
      },
    },
  };
}

export function useCloudArtifactHost({ client, orgId, identityVerified }: {
  client: DenClient | null; orgId?: string | null; identityVerified: boolean;
}) {
  const runtime = useHostedWebRuntime();
  return useMemo(() => runtime === "cloud" && identityVerified && client && orgId
    ? cloudArtifactHost(client, orgId, window.location.origin) : null, [runtime, client, orgId, identityVerified]);
}
