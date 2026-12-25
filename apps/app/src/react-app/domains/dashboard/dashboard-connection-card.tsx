import { ConnectionCard } from "@/components/chat/connection-card";
import type { ConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity";
import type { ChatToolReconnectCallbacks } from "@/components/tools/use-chat-tool-reconnect";
import { createDenClient, readDenSettings } from "@/app/lib/den";
import { openDesktopUrl } from "@/app/lib/desktop";
import { isChatMcpReconnectScopeCurrent, waitForFreshMcpAuthorization } from "../session/surface/mcp-chat-reconnect";
import { t } from "@/i18n";

export function DashboardConnectionCard({ toolName, toolCallId, output, onConnected, subject, connectorIdentities }: {
  toolName: string;
  subject?: string;
  connectorIdentities?: ConnectorToolIdentity[];
  toolCallId: string;
  output: unknown;
  onConnected: () => void;
}) {
  const callbacks: ChatToolReconnectCallbacks = {
    onReconnect: async (target, onProgress) => {
      const settings = readDenSettings();
      const token = settings.authToken?.trim() ?? "";
      const organizationId = settings.activeOrgId?.trim() ?? "";
      if (!token || !organizationId) throw new Error(t("dashboard.sign_in_to_openwork_to_connect_your"));
      const scope = { baseUrl: settings.baseUrl, token, organizationId };
      const isCurrent = () => {
        const current = readDenSettings();
        return isChatMcpReconnectScopeCurrent(scope, {
          baseUrl: current.baseUrl, token: current.authToken?.trim() ?? "", organizationId: current.activeOrgId?.trim() ?? "",
        }) && current.apiBaseUrl === settings.apiBaseUrl;
      };
      const assertCurrent = () => { if (!isCurrent()) throw new Error(t("dashboard.your_openwork_account_changed_try_connecting")); };
      const client = createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token });
      const connections = await client.listMcpConnections(organizationId, "usable");
      assertCurrent();
      const available = connections.find((item) => item.id === target.connectionId);
      if (!available || available.authType !== "oauth" || available.credentialMode !== "per_member") {
        throw new Error(t("dashboard.is_no_longer_available_to_connect", { connection_name: target.connectionName }));
      }
      onProgress({ phase: "opening" });
      const result = await client.startMcpConnectionConnect(organizationId, target.connectionId);
      assertCurrent();
      if (result.status !== "connected") {
        if (!result.authorizeUrl) throw new Error(t("dashboard.could_not_start_sign_in"));
        await openDesktopUrl(result.authorizeUrl);
        assertCurrent();
        onProgress({ phase: "authorization_opened", authorizeUrl: result.authorizeUrl });
        await waitForFreshMcpAuthorization({ connectionId: target.connectionId, connectionName: target.connectionName,
          previousConnectedAt: available.connectedAt, listConnections: () => client.listMcpConnections(organizationId, "usable"), isScopeCurrent: isCurrent });
      }
      assertCurrent();
      onConnected();
      return "connected";
    },
    onReopenAuthorization: async (_target, url) => { await openDesktopUrl(url); },
  };
  return <ConnectionCard part={{ type: "dynamic-tool", toolName, toolCallId, state: "output-available", input: {}, output }}
    callbacks={callbacks} subject={subject} connectorIdentities={connectorIdentities} />;
}
