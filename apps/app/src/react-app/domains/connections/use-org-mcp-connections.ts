import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { setPreferences, permissionKey } from "@/react-app/kernel/mcp-app-media";
import { useCallback, useEffect, useRef, useState } from "react";
import { featureAnalytics } from "@/app/lib/analytics";

import { createDenClient, readDenSettings, type DenClient, type DenExternalMcpConnection } from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { openDesktopUrl } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";
import {
  loadOrgMcpConnections,
  readCachedOrgMcpConnections,
  readCloudInventoryScope,
} from "./cloud-inventory-cache";
import { connectPollOutcome, type ConnectionSignInProblem } from "./connection-sign-in-problem";
import { connectionNeedsReconnect, isNativeProviderConnectionId } from "./native-provider-connections";
import { openMemberApiKeyDialog } from "./member-api-key-dialog";

const CONNECT_POLL_INTERVAL_MS = 2_000;
const connectionsAddedEvent = "openwork-org-connections-added";

export function announceAddedConnections() {
  window.dispatchEvent(new Event(connectionsAddedEvent));
}

const CONNECT_TIMEOUT_MS = 90_000;

export type OrgMcpConnectFailure =
  | "missing_context"
  | "missing_authorization_url"
  | "timeout";

export function orgMcpConnectFailureMessage(failure: OrgMcpConnectFailure): string {
  switch (failure) {
    case "missing_context":
      return "Sign in to OpenWork Cloud and select an organization before connecting.";
    case "missing_authorization_url":
      return "The connection did not return a sign-in URL. Check its OAuth configuration and try again.";
    case "timeout":
      return "Sign-in did not complete. Check the provider window for an OAuth error, then verify the provider redirect URI and try again.";
  }
}

async function openAuthorizationUrl(url: string) {
  if (isDesktopRuntime()) {
    await openDesktopUrl(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

async function disconnectMemberAccount(
  client: DenClient,
  orgId: string,
  connection: Pick<DenExternalMcpConnection, "id" | "nativeProviderKey">,
): Promise<void> {
  const identity = getVerifiedDenIdentity();
  if (identity?.organizationId === orgId) setPreferences(permissionKey(identity, connection.id), {});
  if (isNativeProviderConnectionId(connection.id, connection.nativeProviderKey)) {
    await client.disconnectOauthProviderAccount(orgId, connection.id);
    return;
  }
  await client.disconnectMyMcpConnectionAccount(orgId, connection.id);
}

export type OrgMcpConnectionReady = {
  isCurrent: () => boolean;
  complete: (connection: DenExternalMcpConnection) => void;
};

export type OrgMcpConnectOptions = {
  forceFreshAuthorization?: boolean;
  onReady?: OrgMcpConnectionReady | null;
  verifyOnly?: boolean;
};

export type OrgMcpConnectFailureDetail = ConnectionSignInProblem & { connectionId: string };

export type OrgMcpConnectionCardState = {
  connected: boolean;
  descriptionKey:
    | "mcp.org_connection_desc_shared"
    | "mcp.org_connection_desc_per_member_connected"
    | "mcp.org_connection_desc_per_member_reconnect"
    | "mcp.org_connection_desc_per_member";
  actionLabelKey:
    | "mcp.org_connection_managed_label"
    | "mcp.org_connection_connected_label"
    | "mcp.org_connection_reconnect_action"
    | "mcp.org_connection_connect_action";
};

export type OrgMcpPollScope = {
  generation: number;
  organizationId: string;
};

export function isOrgMcpPollScopeCurrent(
  scope: OrgMcpPollScope,
  currentGeneration: number,
  activeOrganizationId: string,
): boolean {
  return scope.generation === currentGeneration && scope.organizationId === activeOrganizationId;
}

export function resolveOrgMcpConnectionCardState(
  connection: Pick<DenExternalMcpConnection, "credentialMode" | "connected" | "connectedForMe" | "needsReconnect" | "missingFeatures">
    & Partial<Pick<DenExternalMcpConnection, "authType" | "credentialHealth">>,
): OrgMcpConnectionCardState {
  if (connection.credentialMode === "shared") {
    return {
      connected: connection.connected,
      descriptionKey: "mcp.org_connection_desc_shared",
      actionLabelKey: "mcp.org_connection_managed_label",
    };
  }

  if (connection.connectedForMe && connectionNeedsReconnect(connection)) {
    return {
      connected: false,
      descriptionKey: "mcp.org_connection_desc_per_member_reconnect",
      actionLabelKey: "mcp.org_connection_reconnect_action",
    };
  }

  if (connection.connectedForMe) {
    return {
      connected: true,
      descriptionKey: "mcp.org_connection_desc_per_member_connected",
      actionLabelKey: "mcp.org_connection_connected_label",
    };
  }

  return {
    connected: false,
    descriptionKey: "mcp.org_connection_desc_per_member",
    actionLabelKey: "mcp.org_connection_connect_action",
  };
}

export function useOrgMcpConnections() {
  const prefetched = readCloudInventoryScope();
  const [connections, setConnectionsState] = useState<DenExternalMcpConnection[]>(
    () => (prefetched ? readCachedOrgMcpConnections(prefetched) ?? [] : []),
  );
  const connectionsRef = useRef(connections);
  const setConnections = useCallback((nextConnections: DenExternalMcpConnection[]) => {
    connectionsRef.current = nextConnections;
    setConnectionsState(nextConnections);
  }, []);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(connections.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [connectFailure, setConnectFailure] = useState<OrgMcpConnectFailureDetail | null>(null);
  const pollRef = useRef<number | null>(null);
  const pollGenerationRef = useRef(0);
  const refreshRunRef = useRef(0);

  const stopPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const isActionScopeCurrent = useCallback((scope: OrgMcpPollScope) => {
    const activeOrganizationId = readDenSettings().activeOrgId?.trim() ?? "";
    return isOrgMcpPollScopeCurrent(
      scope,
      pollGenerationRef.current,
      activeOrganizationId,
    );
  }, []);

  const refresh = useCallback(async (expectedScope?: OrgMcpPollScope) => {
    const run = refreshRunRef.current + 1;
    refreshRunRef.current = run;
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!token || !orgId) {
      setConnections([]);
      setError(null);
      setLoading(false);
      setLoaded(true);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const client = createDenClient({ baseUrl: settings.baseUrl, token });
      const result = await loadOrgMcpConnections({
        client,
        scope: { baseUrl: settings.baseUrl, organizationId: orgId },
        maxAgeMs: 0,
      });
      if (
        refreshRunRef.current !== run
        || (expectedScope && !isActionScopeCurrent(expectedScope))
      ) return;
      setConnections(result);
      return result;
    } catch (fetchError) {
      if (
        refreshRunRef.current !== run
        || (expectedScope && !isActionScopeCurrent(expectedScope))
      ) return;
      setError(fetchError instanceof Error ? fetchError.message : "Failed to load organization MCP connections.");
    } finally {
      if (
        refreshRunRef.current === run
        && (!expectedScope || isActionScopeCurrent(expectedScope))
      ) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [isActionScopeCurrent, setConnections]);

  const connect = useCallback(async (connectionId: string, options?: OrgMcpConnectOptions) => {
    if (options?.onReady && !options.onReady.isCurrent()) return;
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!token || !orgId) {
      setError(orgMcpConnectFailureMessage("missing_context"));
      return;
    }

    const previous = connectionsRef.current.find((entry) => entry.id === connectionId);
    stopPolling();
    const pollScope: OrgMcpPollScope = {
      generation: pollGenerationRef.current,
      organizationId: orgId,
    };
    const reportReady = (connection: DenExternalMcpConnection | undefined) => {
      if (!connection || !options?.onReady) return;
      const current = readDenSettings();
      if (current.baseUrl !== settings.baseUrl || current.authToken?.trim() !== token || current.activeOrgId?.trim() !== orgId) return;
      options.onReady.complete(connection);
    };

    if (options?.verifyOnly) {
      setConnectingId(null);
      try {
        const client = createDenClient({ baseUrl: settings.baseUrl, token });
        const list = () => client.listMcpConnections(orgId, "usable");
        let match = (await list()).find(entry => entry.id === connectionId);
        if (!match || !isActionScopeCurrent(pollScope) || !options.onReady?.isCurrent()) return;
        if (match.readiness?.status !== "ready") {
          await client.checkMcpConnection(orgId, connectionId);
          if (!isActionScopeCurrent(pollScope)) return;
          match = (await list()).find(entry => entry.id === connectionId);
        }
        if (isActionScopeCurrent(pollScope) && match?.readiness?.status === "ready") reportReady(match);
      } catch {
      }
      return;
    }

    if (previous?.authType === "apikey" && previous.credentialMode === "per_member") {
      setConnectingId(null);
      const saved = await openMemberApiKeyDialog(connectionId, { connectionName: previous.name, replacing: previous.connectedForMe === true });
      if (!isActionScopeCurrent(pollScope)) return;
      if (saved) featureAnalytics.connectionSignInSucceeded({ connector_kind: "custom" });
      const refreshed = await refresh(pollScope);
      if (saved && isActionScopeCurrent(pollScope)) reportReady(refreshed?.find(entry => entry.id === connectionId));
      return;
    }

    setDisconnectingId(null);
    setConnectingId(connectionId);
    setError(null);
    setConnectFailure(null);
    try {
      const client = createDenClient({ baseUrl: settings.baseUrl, token });
      const baseline = (await client.listMcpConnections(orgId, "usable")).find((entry) => entry.id === connectionId);
      if (!isActionScopeCurrent(pollScope) || (options?.onReady && !options.onReady.isCurrent())) {
        if (isActionScopeCurrent(pollScope)) setConnectingId(null);
        return;
      }
      const previousConnectedAt = baseline?.connectedAt ?? null;
      const attempt = { startedAt: Date.now(), previousCheckedAt: baseline?.readiness?.checkedAt ?? null };
      const legacyReconnect = options?.forceFreshAuthorization === true
        && baseline?.credentialMode === "per_member" && baseline.connectedForMe && baseline.reauthorizeSupported !== true;
      if (legacyReconnect) {
        await disconnectMemberAccount(client, orgId, baseline);
        if (!isActionScopeCurrent(pollScope)) return;
      }
      const result = await client.startMcpConnectionConnect(orgId, connectionId);
      if (!isActionScopeCurrent(pollScope)) return;
      if (result.status === "connected") {
        if (!baseline?.connectedForMe) featureAnalytics.connectionSignInSucceeded({ connector_kind: "custom" });
        const refreshed = await refresh(pollScope);
        if (!isActionScopeCurrent(pollScope)) return;
        setConnectingId(null);
        reportReady(refreshed?.find(entry => entry.id === connectionId));
        return;
      }
      if (!result.authorizeUrl) {
        setError(orgMcpConnectFailureMessage("missing_authorization_url"));
        setConnectingId(null);
        return;
      }

      if (options?.onReady && !options.onReady.isCurrent()) {
        setConnectingId(null);
        return;
      }
      await openAuthorizationUrl(result.authorizeUrl);

      if (!isActionScopeCurrent(pollScope)) return;
      const startedAt = Date.now();
      pollRef.current = window.setInterval(async () => {
        if (!isActionScopeCurrent(pollScope)) return;
        if (Date.now() - startedAt >= CONNECT_TIMEOUT_MS) {
          featureAnalytics.connectionSignInFailed({ connector_kind: "custom" });
          stopPolling();
          setError(orgMcpConnectFailureMessage("timeout"));
          setConnectingId(null);
          return;
        }
        const refreshedSettings = readDenSettings();
        const refreshedToken = refreshedSettings.authToken?.trim() ?? "";
        const refreshedOrgId = refreshedSettings.activeOrgId?.trim() ?? "";
        if (!refreshedToken || !isOrgMcpPollScopeCurrent(
          pollScope,
          pollGenerationRef.current,
          refreshedOrgId,
        )) {
          stopPolling();
          setConnectingId(null);
          return;
        }
        try {
          const pollClient = createDenClient({
            baseUrl: refreshedSettings.baseUrl,
            token: refreshedToken,
          });
          const polled = await pollClient.listMcpConnections(pollScope.organizationId, "usable");
          if (!isActionScopeCurrent(pollScope)) return;
          setConnections(polled);
          const match = polled.find((entry) => entry.id === connectionId);
          const outcome = connectPollOutcome(match, attempt, {
            previousConnectedAt,
            reconnectPending: match ? connectionNeedsReconnect(match) : false,
          });
          if (outcome.kind === "connected") {
            featureAnalytics.connectionSignInSucceeded({ connector_kind: "custom" });
            stopPolling();
            setConnectingId(null);
            reportReady(match);
          } else if (outcome.kind === "failed") {
            featureAnalytics.connectionSignInFailed({ connector_kind: "custom" });
            stopPolling();
            setError(outcome.problem.reason);
            setConnectFailure({ ...outcome.problem, connectionId });
            setConnectingId(null);
          }
        } catch {
        }
      }, CONNECT_POLL_INTERVAL_MS);
    } catch (connectError) {
      if (!isActionScopeCurrent(pollScope)) return;
      featureAnalytics.connectionSignInFailed({ connector_kind: "custom" });
      setError(connectError instanceof Error ? connectError.message : "Failed to start the connection.");
      setConnectingId(null);
    }
  }, [isActionScopeCurrent, refresh, setConnections, stopPolling]);

  const disconnect = useCallback(async (connectionId: string) => {
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!token || !orgId) return;

    stopPolling();
    const actionScope: OrgMcpPollScope = {
      generation: pollGenerationRef.current,
      organizationId: orgId,
    };
    setConnectingId(null);
    setDisconnectingId(connectionId);
    setError(null);
    setConnectFailure(null);
    try {
      const client = createDenClient({ baseUrl: settings.baseUrl, token });
      const connection = connectionsRef.current.find((entry) => entry.id === connectionId);
      await disconnectMemberAccount(client, orgId, connection ?? { id: connectionId });
      if (!isActionScopeCurrent(actionScope)) return;
      await refresh(actionScope);
      if (!isActionScopeCurrent(actionScope)) return;
    } catch (disconnectError) {
      if (!isActionScopeCurrent(actionScope)) return;
      setError(disconnectError instanceof Error ? disconnectError.message : "Failed to disconnect the account.");
    } finally {
      if (isActionScopeCurrent(actionScope)) setDisconnectingId(null);
    }
  }, [isActionScopeCurrent, refresh, stopPolling]);

  useEffect(() => {
    void refresh();
    const handleSettingsChanged = () => {
      stopPolling();
      setConnections([]);
      setError(null);
      setLoaded(false);
      setConnectingId(null);
      setDisconnectingId(null);
      setConnectFailure(null);
      void refresh();
    };
    const handleAdded = () => { void refresh(); };
    window.addEventListener(denSettingsChangedEvent, handleSettingsChanged);
    window.addEventListener(connectionsAddedEvent, handleAdded);
    return () => {
      refreshRunRef.current += 1;
      stopPolling();
      window.removeEventListener(denSettingsChangedEvent, handleSettingsChanged);
      window.removeEventListener(connectionsAddedEvent, handleAdded);
    };
  }, [refresh, setConnections, stopPolling]);

  return { connections, loading, loaded, error, connectFailure, connectingId, disconnectingId, refresh, connect, disconnect };
}
