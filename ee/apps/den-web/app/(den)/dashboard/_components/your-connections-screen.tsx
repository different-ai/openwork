"use client";

import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, Check, Loader2, Plug, Wrench } from "lucide-react";
import { buttonVariants, DenButton } from "../../_components/ui/button";
import { DashboardPageTemplate } from "../../_components/ui/dashboard-page-template";
import { getLibraryConnectorRoute, getMcpConnectionRoute, getOrgAccessFlags, getToolTesterRoute } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { useDenFlow } from "../../_providers/den-flow-provider";
import { McpConnectionAppSetup } from "./mcp-connection-app-setup";
import { ConnectorLogo } from "./item-logo";
import {
  PluginMcpSetupDialog,
  type PluginMcpSetupTarget,
} from "./marketplace-detail-screen";
import type { MarketplacePluginCloudReadinessConnection } from "./marketplace-data";
import { formatRequiredBy, sortConnectionsForFocus, trustedConnectionFocusId } from "./mcp-connection-display";
import { marketplaceConnectionNeedsAdminSetup, marketplaceConnectionSetupTarget } from "./mcp-connection-setup";
import { personalApiKeyStatus, personalApiKeyStatusLabel, usesMemberApiKey } from "./member-api-key";
import { ItemMenu, ItemRow } from "./item-list";
import { connectorReadinessState, connectorReadinessNote } from "./connector-readiness";
import { useCheckMcpConnection } from "./mcp-connections-data";
import { MemberApiKeyDialog, type MemberApiKeyTarget } from "./member-api-key-dialog";
import { MICROSOFT_365_DISPLAY_SCOPES } from "./microsoft-365-permissions";
import {
  canDisconnectMyConnectionAccount,
  type ExternalMcpConnection,
  isNativeProviderConnectionId,
  useDisconnectMyProviderAccount,
  useMcpConnections,
  useMcpConnectionPresets,
} from "./mcp-connections-data";
import { usePlugin } from "./plugin-data";
import { useMcpAccountAuthorization } from "./use-mcp-account-authorization";

export function YourConnectionsScreen() {
  const { data: connections = [], isLoading, error, refetch } = useMcpConnections("usable");
  const { data: presets = [] } = useMcpConnectionPresets();
  const { orgContext, orgSlug } = useOrgDashboard();
  const searchParams = useSearchParams();
  const access = getOrgAccessFlags(
    orgContext?.currentMember.role ?? "member",
    orgContext?.currentMember.isOwner ?? false,
    orgContext?.currentMember.permissions,
  );
  const authorization = useMcpAccountAuthorization();
  const disconnectProvider = useDisconnectMyProviderAccount();
  const [setupTarget, setSetupTarget] = useState<PluginMcpSetupTarget | null>(null);
  const [apiKeyTarget, setApiKeyTarget] = useState<MemberApiKeyTarget | null>(null);
  const [rowError, setRowError] = useState<{ connectionId: string; message: string } | null>(null);
  const focusedRowRef = useRef<HTMLDivElement | null>(null);
  const focusConnectionId = trustedConnectionFocusId(connections, searchParams.get("connectionId"));
  const visibleConnections = useMemo(
    () => sortConnectionsForFocus(connections, focusConnectionId),
    [connections, focusConnectionId],
  );

  useEffect(() => {
    if (!focusConnectionId || !focusedRowRef.current) return;
    focusedRowRef.current.scrollIntoView({ block: "center" });
    focusedRowRef.current.focus({ preventScroll: true });
  }, [focusConnectionId, visibleConnections.length]);

  async function handleDisconnectMyAccount(connection: ExternalMcpConnection) {
    setRowError(null);
    try {
      await disconnectProvider.mutateAsync(connection);
      void refetch();
    } catch (disconnectError) {
      setRowError({
        connectionId: connection.id,
        message: disconnectError instanceof Error ? disconnectError.message : "Failed to disconnect account.",
      });
    }
  }

  function handleConnect(connection: ExternalMcpConnection) {
    if (usesMemberApiKey(connection)) {
      setApiKeyTarget({ id: connection.id, name: connection.name, replacing: personalApiKeyStatus(connection) !== "missing" });
      return;
    }
    void authorization.connect(connection.id);
  }

  return (
    <DashboardPageTemplate
      icon={Plug}
      title="Your Connections"
      description="Tools your organization has made available to you. Connect your own account where needed; workspace admins can test tools directly, and your AI coworker uses them with your permissions."
    >
      {error ? (
        <div role="alert" className="mb-6 border-y border-[var(--den-list-line)] py-4 text-[13px] text-[var(--ow-danger)]">
          {error instanceof Error ? error.message : "Failed to load your connections."}
        </div>
      ) : null}

      {isLoading ? (
        <div className="border-y border-[var(--den-list-line)] py-4 text-[13px] text-[var(--dls-text-secondary)]">
          Loading your connections…
        </div>
      ) : connections.length === 0 ? (
        <div className="border-y border-[var(--den-list-line)] py-4 text-[13px] text-[var(--dls-text-secondary)]">
          Nothing has been shared with you yet. Ask a workspace admin to add an MCP connection.
        </div>
      ) : (
        <div className="divide-y divide-[var(--den-list-line)] border-y border-[var(--den-list-line)]">
          {visibleConnections.map((connection) => {
            const needsAdminSetup = marketplaceConnectionNeedsAdminSetup(connection, presets);
            const setupTarget = marketplaceConnectionSetupTarget(connection, presets, access.canManageConnections);
            return <YourConnectionRow
              key={connection.id}
              connection={connection}
              canManageConnections={access.canManageConnections}
              needsAdminSetup={needsAdminSetup}
              setupTarget={setupTarget}
              presets={presets}
              onSetup={setSetupTarget}
              highlighted={focusConnectionId === connection.id}
              rowRef={focusConnectionId === connection.id ? focusedRowRef : undefined}
              polling={authorization.pollingConnectionId === connection.id}
              connecting={authorization.connectingConnectionId === connection.id}
              disconnecting={disconnectProvider.isPending && disconnectProvider.variables?.id === connection.id}
              errorMessage={
                rowError?.connectionId === connection.id
                  ? rowError.message
                  : authorization.error?.connectionId === connection.id
                    ? authorization.error.message
                    : null
              }
              onConnect={() => handleConnect(connection)}
              onDisconnect={() => void handleDisconnectMyAccount(connection)}
              toolTesterRoute={getToolTesterRoute(orgSlug)}
            />;
          })}
        </div>
      )}
      <PluginMcpSetupDialog
        target={setupTarget}
        presets={presets}
        onClose={() => {
          setSetupTarget(null);
          void refetch();
        }}
      />
      <MemberApiKeyDialog
        target={apiKeyTarget}
        onClose={() => setApiKeyTarget(null)}
        onSaved={() => void refetch()}
      />
    </DashboardPageTemplate>
  );
}

function YourConnectionRow({
  connection,
  canManageConnections,
  needsAdminSetup,
  setupTarget,
  presets,
  onSetup,
  polling,
  connecting,
  disconnecting,
  errorMessage,
  highlighted,
  rowRef,
  onConnect,
  onDisconnect,
  toolTesterRoute,
}: {
  connection: ExternalMcpConnection;
  canManageConnections: boolean;
  needsAdminSetup: boolean;
  setupTarget: { connectionId: string; pluginId: string } | null;
  presets: ReturnType<typeof useMcpConnectionPresets>["data"];
  onSetup: (target: PluginMcpSetupTarget) => void;
  highlighted: boolean;
  rowRef?: Ref<HTMLDivElement>;
  polling: boolean;
  connecting: boolean;
  disconnecting: boolean;
  errorMessage: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  toolTesterRoute: string;
}) {
  const { runtimeConfig, runtimeConfigLoaded } = useDenFlow();
  const { orgContext, orgSlug } = useOrgDashboard();
  const isPerMember = connection.credentialMode === "per_member";
  const apiKeyStatus = personalApiKeyStatus(connection);
  const needsAdminRecovery = !needsAdminSetup
    && connection.needsReconnect === true
    && connection.reconnectActionOwner === "organization_admin";
  const needsReconnect = !needsAdminSetup
    && !needsAdminRecovery
    && (connection.needsReconnect === true || apiKeyStatus === "reconnect_required");
  const needsMyConnect = !needsAdminSetup && !needsAdminRecovery && isPerMember && !connection.connectedForMe;
  const needsAdminConnect = !needsAdminSetup && !needsAdminRecovery && canManageConnections && !isPerMember && connection.authType === "oauth" && !connection.connectedForMe;
  const canDisconnect = !needsAdminSetup && canDisconnectMyConnectionAccount(connection);
  const keyInMenu = canDisconnect && apiKeyStatus !== null && apiKeyStatus !== "missing";
  const isNativeProvider = isNativeProviderConnectionId(connection.id, connection.nativeProviderKey);
  const canTestTools = !needsAdminSetup && !needsAdminRecovery && canManageConnections
    && !isNativeProvider && connection.connectedForMe && !needsReconnect;
  const microsoftScopes = (connection.nativeProviderKey === "microsoft-365" || connection.id === "microsoft-365")
    ? (connection.grantedScopes ?? []).filter((scope) => MICROSOFT_365_DISPLAY_SCOPES.has(scope))
    : [];
  const requiredByLabel = formatRequiredBy(connection.requiredBy);
  const checkConnection = useCheckMcpConnection();
  const readinessView = { checking: checkConnection.isPending };
  const state = connectorReadinessState(connection, readinessView);
  const adminSignIn = state === "Sign in" && !isPerMember;
  const note = connectorReadinessNote(connection, readinessView);
  if (state && apiKeyStatus && state !== "Set up" && !needsAdminSetup && !needsAdminRecovery) {
    const adding = apiKeyStatus === "missing";
    return (
      <div data-connector-row={connection.name} ref={rowRef}>
        <ItemRow href={getLibraryConnectorRoute(orgSlug, connection.id)} logo={<ConnectorLogo name={connection.name} url={connection.url} size="sm" />} title={connection.name}
          description={apiKeyStatus === "ready" || apiKeyStatus === "saved_unverified" ? note : undefined}
          status={personalApiKeyStatusLabel(apiKeyStatus)} statusOnNarrow wideAction wrapDescription
          action={<DenButton size="xs" variant="secondary" onClick={onConnect} data-testid={adding ? `connect-my-mcp-account-${connection.id}` : `replace-my-mcp-key-${connection.id}`}>{adding ? "Add key" : "Replace key"}</DenButton>}
        />
      </div>
    );
  }
  if (state) return (
    <div data-connector-row={connection.name} ref={rowRef}>
      <ItemRow href={getLibraryConnectorRoute(orgSlug, connection.id)} logo={<ConnectorLogo name={connection.name} url={connection.url} size="sm" />} title={connection.name}
        description={checkConnection.error ? "Could not check this connection. Try again."
          : !canManageConnections && (state === "Couldn't verify" || state === "Not checked") ? `${note ?? ""} An admin can check it.`.trim()
          : !canManageConnections && adminSignIn ? `${note ?? ""} An admin can reconnect it.`.trim()
          : note}
        status={state} statusOnNarrow wideAction wrapDescription={state === "Couldn't verify" || state === "Sign in" || state === "Not checked"}
        action={state === "Sign in" ? (adminSignIn
            ? <DenButton size="xs" variant="secondary" disabled={!canManageConnections} title={!canManageConnections ? "An admin can reconnect this connection." : undefined} href={canManageConnections ? getMcpConnectionRoute(orgSlug, connection.id) : undefined}>Reconnect</DenButton>
            : <DenButton size="xs" variant="secondary" onClick={onConnect} data-testid={`connect-my-mcp-account-${connection.id}`}>Sign in</DenButton>)
          : state === "Set up" ? <DenButton size="xs" variant="secondary" disabled={!canManageConnections} title={!canManageConnections ? "An admin can finish setup." : undefined} href={canManageConnections ? getMcpConnectionRoute(orgSlug, connection.id) : undefined}>Set up</DenButton>
          : <DenButton size="xs" variant="secondary" loading={state === "Checking…"} disabled={!canManageConnections || state === "Checking…"} title={!canManageConnections ? "An admin can check this connection." : undefined} onClick={() => checkConnection.mutate(connection.id)}>{state === "Not checked" ? "Check now" : "Check again"}</DenButton>}
      />
    </div>
  );

  return (
    <div
      ref={rowRef}
      tabIndex={highlighted ? -1 : undefined}
      className={`outline-hidden transition ${highlighted ? "bg-blue-50/70 ring-2 ring-inset ring-blue-200" : ""}`}
    >
      <div className="flex min-h-12 flex-col gap-3 py-1.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ConnectorLogo name={connection.name} url={connection.url} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-[13px] font-medium leading-5 text-[var(--dls-text-primary)]">{connection.name}</p>
              {needsAdminSetup ? (
                <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  Waiting for an admin to finish setup
                </span>
              ) : needsAdminRecovery ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  <AlertTriangle className="h-3 w-3" />
                  Admin review required
                </span>
              ) : needsReconnect ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  <AlertTriangle className="h-3 w-3" />
                  {apiKeyStatus === "reconnect_required" ? personalApiKeyStatusLabel(apiKeyStatus) : "Reconnect required"}
                </span>
              ) : apiKeyStatus === "saved_unverified" ? (
                <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">
                  {personalApiKeyStatusLabel(apiKeyStatus)}
                </span>
              ) : connection.connectedForMe ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                  <Check className="h-3 w-3" />
                  {apiKeyStatus === "ready" ? personalApiKeyStatusLabel(apiKeyStatus) : isPerMember ? "Connected as you" : "Org account connected"}
                </span>
              ) : polling ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Waiting for authorization…
                </span>
              ) : needsMyConnect ? (
                <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  {apiKeyStatus === "missing" ? personalApiKeyStatusLabel(apiKeyStatus) : "Connect your account"}
                </span>
              ) : needsAdminConnect ? (
                <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  Connect the org account
                </span>
              ) : (
                <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-500">
                  Waiting for an admin to connect
                </span>
              )}
            </div>
            <p className="truncate text-[12px] leading-4 text-[var(--dls-text-secondary)]">{connection.url}</p>
            {requiredByLabel ? (
              <p className="mt-1 text-[12px] font-medium text-gray-700">{requiredByLabel}</p>
            ) : null}
            {isNativeProvider && (connection.tenantId || connection.externalAccountId) ? (
              <p className="mt-1 text-[11px] text-gray-500">
                {connection.tenantId ? (
                  <>Tenant <span className="font-mono text-gray-700">{connection.tenantId}</span>{connection.externalAccountId ? <> · {connection.externalAccountId}</> : null}</>
                ) : (
                  <span className="font-mono text-gray-700">{connection.externalAccountId}</span>
                )}
              </p>
            ) : null}
            {microsoftScopes.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Approved Microsoft 365 capabilities">
                {microsoftScopes.map((scope) => (
                  <span key={scope} className="rounded-full bg-blue-50 px-2 py-0.5 font-mono text-[10px] text-blue-700">{scope}</span>
                ))}
              </div>
            ) : null}
            {needsAdminRecovery ? (
              <p className="mt-1 text-[12px] text-amber-700">
                A workspace admin must review this provider&apos;s OAuth settings before anyone reconnects.
              </p>
            ) : null}
            {errorMessage ? <p className="mt-1 text-[12px] text-red-600">{errorMessage}</p> : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {setupTarget ? (
            <MarketplaceConfigureButton
              connection={connection}
              target={setupTarget}
              onSetup={onSetup}
            />
          ) : null}
          {needsAdminRecovery && canManageConnections ? (
            <Link href="/dashboard/mcp-connections" className={buttonVariants({ variant: "primary", size: "sm" })}>
              Review OAuth
            </Link>
          ) : null}
          {canTestTools ? (
            <Link
              href={`${toolTesterRoute}?connectionId=${encodeURIComponent(connection.id)}`}
              className={buttonVariants({ variant: "secondary", size: "sm", className: "h-8 w-8 !px-0" })}
              aria-label={`Test tools for ${connection.name}`}
              title={`Test tools for ${connection.name}`}
              data-testid={`test-mcp-tools-${connection.id}`}
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          ) : null}
          {canDisconnect && !keyInMenu ? (
            <DenButton variant="destructive" size="sm" loading={disconnecting} onClick={onDisconnect} data-testid={`disconnect-my-mcp-account-${connection.id}`}>
              Disconnect
            </DenButton>
          ) : null}
          {!needsReconnect && (apiKeyStatus === "saved_unverified" || apiKeyStatus === "ready") ? (
            <DenButton variant="secondary" size="sm" loading={connecting} onClick={onConnect} data-testid={`replace-my-mcp-key-${connection.id}`}>
              Replace key
            </DenButton>
          ) : null}
          {needsReconnect || needsMyConnect || needsAdminConnect ? (
            <DenButton variant="primary" size="sm" loading={connecting || polling} onClick={onConnect} data-testid={`connect-my-mcp-account-${connection.id}`}>
              {apiKeyStatus === "reconnect_required" ? "Replace key" : apiKeyStatus === "missing" ? "Add key" : needsReconnect ? "Reconnect" : "Connect"}
            </DenButton>
          ) : null}
          {keyInMenu ? (
            <ItemMenu
              label={`More for ${connection.name}`}
              entries={[{
                label: "Remove key",
                destructive: true,
                onSelect: onDisconnect,
                confirm: { title: `Remove your ${connection.name} key?`, description: "You can add a key again at any time.", action: "Remove key" },
              }]}
            />
          ) : null}
        </div>
      </div>
      <McpConnectionAppSetup
        connection={connection}
        publicApiUrl={runtimeConfigLoaded ? runtimeConfig.denApiUrl : ""}
        enabled={orgContext?.capabilities.mcpConnections === true}
        className="mb-4"
      />
    </div>
  );
}

function normalizeConnectionUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    return `${url.protocol.toLowerCase()}//${url.host}${pathname}${url.search}`;
  } catch {
    return null;
  }
}

function MarketplaceConfigureButton({
  connection,
  onSetup,
  target,
}: {
  connection: ExternalMcpConnection;
  onSetup: (target: PluginMcpSetupTarget) => void;
  target: { connectionId: string; pluginId: string };
}) {
  const pluginQuery = usePlugin(target.pluginId);

  if (pluginQuery.isLoading) {
    return <DenButton variant="primary" size="sm" disabled>Configure</DenButton>;
  }

  const plugin = pluginQuery.data;
  const connectionUrl = normalizeConnectionUrl(connection.url);
  const pluginMcp = plugin?.mcps.find((mcp) => (
    Boolean(mcp.configObjectId)
    && normalizeConnectionUrl(mcp.url) === connectionUrl
  ));
  if (!plugin || !pluginMcp?.configObjectId) return null;

  return (
    <DenButton
      variant="primary"
      size="sm"
      onClick={() => onSetup({
        plugin: { id: plugin.id, name: plugin.name },
        connection: {
          authType: connection.authType,
          authTypeMismatch: connection.authTypeMismatch,
          configObjectId: pluginMcp.configObjectId!,
          connectedForMe: connection.connectedForMe,
          credentialMode: connection.credentialMode,
          id: connection.id,
          name: connection.name,
          oauthClientConfigured: connection.oauthClientConfigured,
          oauthClientRequired: connection.oauthClientRequired,
          requiredAuthType: connection.requiredAuthType ?? undefined,
          serverName: pluginMcp.serverName ?? pluginMcp.name,
          url: connection.url,
        } satisfies MarketplacePluginCloudReadinessConnection,
      })}
    >
      Configure
    </DenButton>
  );
}
