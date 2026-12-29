"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { connectorAccountReady } from "./connector-detail";
import { type ConnectorRoute, routeSignInMethod } from "./connector-route";
import type { DiscoveryCheck } from "./connector-discovery-stream";
import { type ConnectorSignInMethod, connectorSignInMethod, oauthClientSecretRequired, oauthRequestFieldsForTarget } from "./connector-sign-in-method";
import { libraryQueryKeys } from "./library-data";
import { credentialModeForAuth, personalApiKeyStatus, usesMemberApiKey } from "./member-api-key";
import { hasFreshMcpAuthorization, pollMcpAuthorization } from "./mcp-account-authorization-state";
import { navigateMcpAuthorization, openMcpAuthorizationTab, showMcpAuthorizationFailure, watchMcpAuthorization } from "./mcp-authorization-url";
import {
  apiKeyAuthSchemeInput,
  DEFAULT_API_KEY_AUTH_SCHEME,
  type CreateMcpConnectionInput,
  type ExternalMcpApiKeyAuthScheme,
  type ExternalMcpConnection,
  type ExternalMcpPreset,
  type ExternalMcpTool,
  type McpRequirementsDiscovery,
  McpOAuthStartError,
  mcpConnectionQueryKeys,
  useCreateMcpConnection,
  useDeleteMcpConnection,
  useDiscoverMcpConnectionRequirements,
  useMcpConnections,
  useMcpConnectionTools,
  useStartMcpConnectionOAuth,
  useUpdateMcpConnection,
} from "./mcp-connections-data";
import type { SetupCheck } from "./setup-checks";

export type ConnectorTarget = {
  name: string;
  url: string;
  description: string;
  preset?: Pick<ExternalMcpPreset, "authType" | "requiresOAuthClient" | "defaultOAuthClientId">
    & Partial<Pick<ExternalMcpPreset, "presetId" | "defaultOAuthScopes" | "optionalOAuthScopes" | "oauthCallbackUrl">>
    | null;
  requestedScopes?: readonly string[];
};

const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 90_000;

export function toolTitle(tool: Pick<ExternalMcpTool, "name" | "title" | "annotations">): string {
  const raw = tool.title ?? tool.annotations?.title ?? tool.name.replace(/[_-]+/g, " ");
  const words = raw.trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : tool.name;
}

export function toolSummary(tool: Pick<ExternalMcpTool, "description">): string {
  const text = (tool.description ?? "").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const sentence = text.match(/^.*?[.!?](\s|$)/)?.[0]?.trim() ?? text;
  return sentence.length > 90 ? `${sentence.slice(0, 87).trimEnd()}...` : sentence;
}

export function toolsSentence(tools: readonly Pick<ExternalMcpTool, "name" | "title" | "annotations">[]): string {
  if (tools.length === 0) return "Nothing to do yet.";
  const examples = tools.slice(0, 2).map((tool) => toolTitle(tool).toLowerCase());
  const count = tools.length === 1 ? "1 thing" : `${tools.length} things`;
  return `${count}, like ${examples.join(" and ")}.`;
}

type SignInState =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "failed"; message: string };

export type ConnectorSetupMode = "admin" | "member";

export type OAuthAppInput = { clientId: string; clientSecret: string; manualOAuthEndpoints?: { authorizationEndpoint: string; tokenEndpoint: string } };

export type ReviewedOAuth = { route: ConnectorRoute; oauthApp: OAuthAppInput | null };

export function reviewedOAuthFields({ route, oauthApp }: ReviewedOAuth) {
  return {
    requestHeaders: route.requestHeaders,
    requestedScopes: route.requestedScopes,
    ...(route.requestSelectedScopesOnly ? { requestSelectedScopesOnly: true } : {}),
    ...(oauthApp ? {
      oauthClient: { clientId: oauthApp.clientId.trim(), ...(oauthApp.clientSecret.trim() ? { clientSecret: oauthApp.clientSecret.trim() } : {}) },
      ...(oauthApp.manualOAuthEndpoints ? { manualOAuthEndpoints: oauthApp.manualOAuthEndpoints } : {}),
    } : {}),
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function useConnectorSetup({ target, initialConnectionId, onConnectionCreated, mode = "member", route = null, routeRequired = false, liveDiscovery = false }: {
  target: ConnectorTarget | null;
  initialConnectionId: string | null;
  onConnectionCreated?: (connectionId: string) => void;
  mode?: ConnectorSetupMode;
  route?: ConnectorRoute | null;
  routeRequired?: boolean;
  liveDiscovery?: boolean;
}) {
  const queryClient = useQueryClient();
  const { orgId, orgContext } = useOrgDashboard();
  const { mutateAsync: discoverRequirements } = useDiscoverMcpConnectionRequirements();
  const createConnection = useCreateMcpConnection();
  const updateConnection = useUpdateMcpConnection();
  const deleteConnection = useDeleteMcpConnection();
  const startOAuth = useStartMcpConnectionOAuth();
  const usable = useMcpConnections("usable");
  const [discovery, setDiscovery] = useState<McpRequirementsDiscovery | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discoveryPending, setDiscoveryPending] = useState(true);
  const discoveryIdentity = useRef<string | null>(null);
  const [discoveryChecks, setDiscoveryChecks] = useState<DiscoveryCheck[]>([]);
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [connectionId, setConnectionId] = useState<string | null>(initialConnectionId);
  const [createdHere, setCreatedHere] = useState(false);
  const [signIn, setSignIn] = useState<SignInState>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [skipError, setSkipError] = useState<string | null>(null);
  const pollTimer = useRef<(() => void) | null>(null);
  const autoCreated = useRef(false);
  const authorizationAttempt = useRef(0);
  const setupSuspended = useRef(false);
  const authorizationTab = useRef<Window | null>(null);
  const submittedConfiguration = useRef<{ route: ConnectorRoute; oauthApp: OAuthAppInput | null } | null>(null);
  const [hasSubmittedConfiguration, setHasSubmittedConfiguration] = useState(false);

  const connection: ExternalMcpConnection | null = usable.data?.find((entry) => entry.id === connectionId) ?? null;
  const findDone = !discoveryPending && discovery !== null && discovery.status !== "unreachable" && (discovery.status !== "unsupported" || route !== null);
  const awaitingRoute = routeRequired && route === null;
  const method: ConnectorSignInMethod | null = !findDone || !discovery || awaitingRoute
    ? null
    : route ? routeSignInMethod(route) : connectorSignInMethod(discovery, target?.preset);
  const [probeHeaders, setProbeHeaders] = useState<ConnectorRoute["requestHeaders"] | undefined>();
  const routeHeaders = route?.requestHeaders ?? probeHeaders;
  const requestHeaders = useMemo(() => routeHeaders ?? [], [routeHeaders]);
  const signedIn = Boolean(connection && (connection.authType === "none" || (connectorAccountReady(connection)
    && (connection.authType !== "oauth" || signIn.kind === "idle"))));
  const apiKeyConfigured = connection?.authType === "apikey";
  const usesIndividualKeys = Boolean(connection && usesMemberApiKey(connection));
  const tools = useMcpConnectionTools(connectionId ?? "", signedIn && !usesIndividualKeys);

  const discoveryUrl = target?.url;
  useEffect(() => {
    if (!discoveryUrl || !orgId) return;
    const controller = new AbortController();
    let current = true;
    const identity = `${orgId}\n${discoveryUrl}`;
    if (discoveryIdentity.current !== identity) setDiscovery(null);
    discoveryIdentity.current = identity;
    setDiscoveryPending(true);
    setDiscoveryError(null);
    setDiscoveryChecks([]);
    void discoverRequirements({
      url: discoveryUrl,
      requestHeaders,
      signal: controller.signal,
      ...(liveDiscovery ? { onCheck: (check: DiscoveryCheck) => {
        if (!current) return;
        setDiscoveryChecks((checks) => [...checks.filter((entry) => entry.id !== check.id), check]);
      } } : {}),
    }).then((result) => { if (current) { setDiscovery(result); setDiscoveryPending(false); } })
      .catch((error: unknown) => {
        if (!current) return;
        setDiscoveryPending(false);
        setDiscoveryError(errorMessage(error, "OpenWork could not reach it."));
        setDiscoveryChecks((checks) => checks.map((check) => check.status === "running"
          ? { ...check, status: "failed", code: "unavailable" } : check));
      });
    return () => { current = false; controller.abort(); };
  }, [discoverRequirements, discoveryUrl, orgId, requestHeaders, liveDiscovery, discoveryAttempt]);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) pollTimer.current();
    pollTimer.current = null;
  }, []);
  useEffect(() => () => {
    authorizationAttempt.current++;
    authorizationTab.current?.close();
    stopPolling();
  }, [stopPolling]);

  const createForMe = useCallback(async (auth: Pick<CreateMcpConnectionInput, "authType"> & Partial<Pick<CreateMcpConnectionInput, "apiKey" | "apiKeyAuthScheme" | "credentialMode" | "oauthClient" | "manualOAuthEndpoints" | "requestHeaders" | "requestedScopes" | "requestSelectedScopesOnly">>, active?: () => boolean) => {
    if (!target || !orgContext) throw new Error("Your organization is still loading. Try again in a moment.");
    const generation = authorizationAttempt.current;
    const current = () => !setupSuspended.current && authorizationAttempt.current === generation && (!active || active());
    const created = await createConnection.mutateAsync({
      name: target.name,
      url: target.url,
      authType: auth.authType,
      credentialMode: credentialModeForAuth(
        auth.authType,
        auth.credentialMode ?? (auth.authType === "oauth" ? "per_member" : "shared"),
      ),
      ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
      ...apiKeyAuthSchemeInput(auth.authType, auth.apiKeyAuthScheme ?? DEFAULT_API_KEY_AUTH_SCHEME),
      ...(auth.oauthClient ? { oauthClient: auth.oauthClient } : {}),
      ...(auth.authType === "oauth" ? oauthRequestFieldsForTarget(discovery, target) : {}),
      ...(auth.authType === "oauth" && auth.requestedScopes !== undefined ? { requestedScopes: auth.requestedScopes } : {}),
      ...(auth.authType === "oauth" && auth.requestSelectedScopesOnly ? { requestSelectedScopesOnly: true } : {}),
      ...(auth.manualOAuthEndpoints ? { manualOAuthEndpoints: auth.manualOAuthEndpoints } : {}),
      ...((auth.requestHeaders ?? requestHeaders).length > 0 ? { requestHeaders: auth.requestHeaders ?? requestHeaders } : {}),
      access: { orgWide: false, memberIds: [orgContext.currentMember.id], teamIds: [] },
    });
    if (!current()) {
      await deleteConnection.mutateAsync(created.id);
      throw new Error("This unfinished connection was canceled.");
    }
    setConnectionId(created.id);
    setCreatedHere(true);
    onConnectionCreated?.(created.id);
    await Promise.all([
      usable.refetch(),
      queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items }),
    ]);
    return created.id;
  }, [createConnection, deleteConnection, discovery, onConnectionCreated, orgContext, queryClient, requestHeaders, target, usable]);

  useEffect(() => {
    if (routeRequired && route === null) {
      setupSuspended.current = false;
      autoCreated.current = false;
    }
  }, [routeRequired, route]);

  useEffect(() => {
    if (setupSuspended.current || method !== "none" || connectionId || autoCreated.current) return;
    autoCreated.current = true;
    const generation = authorizationAttempt.current;
    createForMe({ authType: "none" }).catch((error: unknown) => {
      if (!setupSuspended.current && authorizationAttempt.current === generation) setSignIn({ kind: "failed", message: errorMessage(error, "Could not add it.") });
    });
  }, [method, connectionId, createForMe]);

  const saveApiKey = useCallback(async (apiKey: string, apiKeyAuthScheme: ExternalMcpApiKeyAuthScheme) => {
    const key = apiKey.trim();
    if (!key) {
      setSaveError("Paste the key first.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await createForMe({ authType: "apikey", credentialMode: "shared", apiKey: key, apiKeyAuthScheme });
    } catch (error) {
      setSaveError(errorMessage(error, "The key did not save."));
    } finally {
      setSaving(false);
    }
  }, [createForMe]);

  const savePerMemberApiKeys = useCallback(async (apiKeyAuthScheme: ExternalMcpApiKeyAuthScheme) => {
    setSaving(true);
    setSaveError(null);
    try {
      await createForMe({ authType: "apikey", credentialMode: "per_member", apiKeyAuthScheme });
    } catch {
      setSaveError("The connection did not save. Try again.");
    } finally {
      setSaving(false);
    }
  }, [createForMe]);

  const saveOAuthApp = useCallback(async (input: OAuthAppInput) => {
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    if (!clientId) {
      setSaveError("Paste the client ID first.");
      return;
    }
    if (!input.manualOAuthEndpoints && !clientSecret && oauthClientSecretRequired(discovery)) {
      setSaveError(`${target?.name ?? "This server"} needs the client secret too.`);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const oauthClient = { clientId, ...(clientSecret ? { clientSecret } : {}) };
    try {
      const latest = connection ? (await usable.refetch()).data?.find((entry) => entry.id === connection.id) ?? connection : null;
      if (latest && latest.authType === "oauth" && latest.updatedAt) {
        await updateConnection.mutateAsync({
          connectionId: latest.id,
          expectedUpdatedAt: latest.updatedAt,
          name: latest.name,
          url: latest.url,
          authType: "oauth",
          credentialMode: latest.credentialMode,
          exposeDirectly: latest.exposeDirectly,
          oauthClient,
          ...(input.manualOAuthEndpoints ? { manualOAuthEndpoints: input.manualOAuthEndpoints } : {}),
          access: latest.access ?? { orgWide: false, memberIds: orgContext ? [orgContext.currentMember.id] : [], teamIds: [] },
        });
        await usable.refetch();
      } else {
        await createForMe({ authType: "oauth", oauthClient, ...(input.manualOAuthEndpoints ? { manualOAuthEndpoints: input.manualOAuthEndpoints } : {}) });
      }
      setSignIn({ kind: "idle" });
    } catch (error) {
      setSaveError(errorMessage(error, "The OAuth app did not save."));
    } finally {
      setSaving(false);
    }
  }, [connection, createForMe, discovery, orgContext, target?.name, updateConnection, usable]);

  const startSignIn = useCallback(async (configuration?: { route: ConnectorRoute; oauthApp: OAuthAppInput | null }) => {
    if (!target) return;
    if (configuration) {
      submittedConfiguration.current = configuration;
      setHasSubmittedConfiguration(true);
    }
    const reviewed = configuration ?? submittedConfiguration.current;
    const attempt = ++authorizationAttempt.current;
    const active = () => authorizationAttempt.current === attempt;
    stopPolling();
    authorizationTab.current?.close();
    setSignIn({ kind: "waiting" });
    let tab: Window | null = null;
    let id = connectionId;
    try {
      tab = openMcpAuthorizationTab({ connectionId: id ?? "", connectionName: target.name });
      authorizationTab.current = tab;
      id = id ?? await createForMe({
        authType: "oauth",
        ...(reviewed ? reviewedOAuthFields(reviewed) : {}),
      }, active);
      if (!active()) { tab?.close(); return; }
      const previousConnectedAt = (await usable.refetch({ throwOnError: true })).data
        ?.find((entry) => entry.id === id)?.connectedAt ?? null;
      if (!active()) { tab?.close(); return; }
      const result = await startOAuth.mutateAsync(id);
      if (!active()) { tab?.close(); return; }
      if (result.status === "connected") {
        tab?.close();
        await usable.refetch();
        if (active()) setSignIn({ kind: "idle" });
        return;
      }
      if (!result.authorizeUrl) throw new Error(`${target.name} did not send a sign-in page.`);
      navigateMcpAuthorization(tab, result.authorizeUrl);
      const openedTab = tab;
      const pollId = id;
      const startedAt = Date.now();
      pollTimer.current = watchMcpAuthorization(async () => {
        if (!active()) return;
        const outcome = await pollMcpAuthorization({
          authorizationWindow: openedTab,
          readConnected: async () => {
            const current = (await usable.refetch()).data?.find((entry) => entry.id === pollId);
            return Boolean(current && hasFreshMcpAuthorization(current, previousConnectedAt) && connectorAccountReady(current));
          },
          startedAt,
          timeoutMs: POLL_TIMEOUT_MS,
        });
        if (!active() || outcome === "pending") return;
        stopPolling();
        if (outcome === "connected") {
          setSignIn({ kind: "idle" });
          void queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items });
        } else {
          setSignIn({ kind: "failed", message: "Sign-in did not finish. Try again." });
        }
      }, POLL_INTERVAL_MS);
    } catch (error) {
      if (!active()) { tab?.close(); return; }
      const message = errorMessage(error, "Sign-in did not start.");
      showMcpAuthorizationFailure(tab, {
        connectionId: id ?? "",
        connectionName: target.name,
        message,
        ...(error instanceof McpOAuthStartError ? { details: error.details } : {}),
      });
      setSignIn({ kind: "failed", message });
    }
  }, [connectionId, createForMe, queryClient, startOAuth, stopPolling, target, usable]);

  const restartSetup = useCallback(async (): Promise<boolean> => {
    setupSuspended.current = true;
    submittedConfiguration.current = null;
    setHasSubmittedConfiguration(false);
    authorizationAttempt.current++;
    authorizationTab.current?.close();
    stopPolling();
    setSaving(true);
    setSaveError(null);
    try {
      if (connectionId) {
        if (!createdHere) throw new Error("This saved connection must be edited from its settings.");
        await deleteConnection.mutateAsync(connectionId);
      }
      setConnectionId(null);
      setCreatedHere(false);
      setSignIn({ kind: "idle" });
      setSkipped(false);
      await queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items });
      return true;
    } catch (error) {
      setupSuspended.current = false;
      setSaveError(errorMessage(error, "Could not reopen setup. Try again."));
      return false;
    } finally { setSaving(false); }
  }, [connectionId, createdHere, deleteConnection, queryClient, stopPolling]);

  const discard = useCallback(async () => {
    setupSuspended.current = true;
    submittedConfiguration.current = null;
    setHasSubmittedConfiguration(false);
    authorizationAttempt.current++;
    authorizationTab.current?.close();
    stopPolling();
    if (connectionId && createdHere) {
      await deleteConnection.mutateAsync(connectionId).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items });
    }
  }, [connectionId, createdHere, deleteConnection, queryClient, stopPolling]);

  const skipChecks = useCallback(async () => {
    stopPolling();
    setSkipping(true);
    setSkipError(null);
    try {
      if (!connectionId) {
        await createForMe({ authType: method === "sign_in" || method === "oauth_app" ? "oauth" : "none" });
      }
      setSignIn({ kind: "idle" });
      setSkipped(true);
    } catch (error) {
      setSkipError(errorMessage(error, "Could not add it."));
    } finally {
      setSkipping(false);
    }
  }, [connectionId, createForMe, method, stopPolling]);

  const name = target?.name ?? "it";
  const findFailed = discoveryError !== null || (discovery !== null && !findDone);
  const needsAdminInput = method === "api_key" || method === "oauth_app";
  const adminInputSaved = needsAdminInput && connection !== null;
  const blocked = needsAdminInput && mode === "member" && !connection;
  const methodFailed = method === "unsupported";
  const methodDone = method === "none" || method === "sign_in" || adminInputSaved;
  const usesKey = method === "api_key" || apiKeyConfigured;
  const canSignIn = !signedIn && signIn.kind !== "waiting" && (method === "sign_in" || (method === "oauth_app" && (connection !== null || hasSubmittedConfiguration)));
  const toolList = tools.data?.tools ?? [];

  const methodDescription = (() => {
    if (methodFailed) return `OpenWork could not tell how to sign in to ${name}.`;
    if (method === "none") return "No sign-in needed.";
    if (method === "sign_in") return `You sign in with your own ${name} account.`;
    if (method === "api_key") {
      if (adminInputSaved) return usesIndividualKeys ? "Individual keys enabled." : "Key added. Everyone uses it.";
      return mode === "member" ? `An admin adds the key for ${name}.` : `${name} needs a key.`;
    }
    if (method === "oauth_app") {
      if (adminInputSaved) return "OAuth app added.";
      return mode === "member" ? `An admin adds the OAuth app for ${name}.` : `${name} needs your OAuth app.`;
    }
    return findDone ? "Checking now." : "Waits for the first check.";
  })();

  const signInDescription = (() => {
    if (signedIn) {
      if (connection?.authType === "none") return "Nothing to sign in to.";
      if (connection?.authType === "apikey") return usesIndividualKeys ? "Each person can now add their own key in My Library." : "Uses the key you added.";
      return connection?.externalAccountId ? `As ${connection.externalAccountId}.` : "You are signed in.";
    }
    if (usesIndividualKeys) return "Each person adds their own key.";
    if (signIn.kind === "failed") return signIn.message;
    if (signIn.kind === "waiting") return `${name} opened in a new tab. Come back here when you are done.`;
    if (canSignIn) return `${name} opens in a new tab. Come back here when you are done.`;
    if (usesKey && connection) return "Checking the key.";
    return "Waits for the checks above.";
  })();

  const checks: SetupCheck[] = [
    {
      id: "find",
      title: `Finds ${name}`,
      description: findFailed ? `OpenWork could not reach ${name}. Check the address and try again.` : findDone ? `${name} answered.` : "Looking for it now.",
      status: findFailed ? "failed" : findDone ? "done" : "running",
    },
    {
      id: "sign-in-method",
      title: "Knows how you sign in",
      description: methodDescription,
      status: methodFailed ? "failed" : methodDone ? "done" : blocked ? "blocked" : needsAdminInput ? "current" : findDone ? "running" : "waiting",
    },
    {
      id: "sign-in",
      title: usesIndividualKeys
        ? "Individual keys enabled"
        : signedIn
        ? usesKey ? `Connected to ${name}` : `Signed in to ${name}`
        : usesKey ? `Connect to ${name}` : `Sign in to ${name}`,
      description: signInDescription,
      status: usesIndividualKeys
        ? "done"
        : signedIn
        ? "done"
        : signIn.kind === "failed" ? "failed"
          : signIn.kind === "waiting" || (usesKey && connection) || (method === "none" && !connection) ? "running"
            : canSignIn ? "current" : "waiting",
    },
    {
      id: "tools",
      title: usesIndividualKeys ? "Ready for first use" : "Has things your AI can do",
      description: usesIndividualKeys
        ? "Tools appear after each person adds a working key."
        : tools.error
        ? "OpenWork could not read what it can do. Try again later."
        : tools.data ? toolsSentence(toolList) : signedIn ? "Reading them now." : usesKey ? "They show up once the key works." : "They show up after you sign in.",
      status: usesIndividualKeys ? "done" : tools.error ? "failed" : tools.data ? "done" : signedIn ? "running" : "waiting",
    },
  ];

  const doneCount = checks.filter((check) => check.status === "done").length;
  const anyFailed = checks.some((check) => check.status === "failed");
  const stepNumber = Math.min(checks.findIndex((check) => check.status !== "done") + 1 || checks.length, checks.length);

  return {
    checks,
    allDone: doneCount === checks.length,
    stepNumber,
    connection,
    connectionId,
    tools: toolList,
    retryTools: tools.refetch,
    method,
    needsInput: needsAdminInput && mode === "admin" && !connection,
    discovery,
    discoveryChecks,
    discoveryFailed: discoveryError !== null,
    retryDiscovery: (headers?: ConnectorRoute["requestHeaders"]) => {
      if (headers) setProbeHeaders(headers);
      setDiscoveryAttempt((attempt) => attempt + 1);
    },
    discovering: discoveryPending,
    unreachable: discoveryError !== null || discovery?.status === "unreachable",
    secretRequired: oauthClientSecretRequired(discovery),
    saving,
    saveError,
    saveApiKey,
    savePerMemberApiKeys,
    saveOAuthApp,
    canSignIn,
    signedIn,
    signingIn: signIn.kind === "waiting",
    signInError: signIn.kind === "failed" ? signIn.message : null,
    signInFailed: signIn.kind === "failed" && (method === "sign_in" || connection?.authType === "oauth"),
    startSignIn,
    restartSetup,
    canEditSetup: !connectionId || createdHere,
    connectionProblem: signIn.kind === "failed" ? signIn.message : saveError,
    discard,
    canSkip: mode === "admin" && anyFailed && !skipped,
    skipped,
    skipping,
    skipError,
    skipChecks,
  };
}

export function useMemberSignIn() {
  const queryClient = useQueryClient();
  const startOAuth = useStartMcpConnectionOAuth();
  const usable = useMcpConnections("usable");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const [apiKeyTarget, setApiKeyTarget] = useState<{ id: string; name: string } | null>(null);
  const timer = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    if (timer.current) timer.current();
  }, []);

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items }),
    queryClient.invalidateQueries({ queryKey: mcpConnectionQueryKeys.all }),
  ]);

  async function signIn(item: {
    id: string;
    name: string;
    authType?: ExternalMcpConnection["authType"];
    credentialMode?: ExternalMcpConnection["credentialMode"];
  }) {
    const connection = usable.data?.find((entry) => entry.id === item.id);
    const authType = item.authType ?? connection?.authType;
    const credentialMode = item.credentialMode ?? connection?.credentialMode;
    if (authType === "apikey" && credentialMode === "per_member") {
      if (timer.current) timer.current();
      setPendingId(null);
      setFailure(null);
      setApiKeyTarget({ id: item.id, name: item.name });
      return;
    }
    if (timer.current) timer.current();
    setPendingId(item.id);
    setFailure(null);
    let tab: Window | null = null;
    try {
      tab = openMcpAuthorizationTab({ connectionId: item.id, connectionName: item.name });
      const previousConnectedAt = (await usable.refetch({ throwOnError: true })).data
        ?.find((entry) => entry.id === item.id)?.connectedAt ?? null;
      const result = await startOAuth.mutateAsync(item.id);
      if (result.status === "connected") {
        tab?.close();
        setPendingId(null);
        await refresh();
        return;
      }
      if (!result.authorizeUrl) throw new Error(`${item.name} did not send a sign-in page.`);
      navigateMcpAuthorization(tab, result.authorizeUrl);
      const openedTab = tab;
      const startedAt = Date.now();
      const stop = watchMcpAuthorization(async () => {
        const outcome = await pollMcpAuthorization({
          authorizationWindow: openedTab,
          readConnected: async () => {
            const status = (await usable.refetch()).data?.find(entry => entry.id === item.id);
            return Boolean(status && hasFreshMcpAuthorization(status, previousConnectedAt) && connectorAccountReady(status));
          },
          startedAt,
          timeoutMs: POLL_TIMEOUT_MS,
        });
        if (outcome === "pending" || timer.current !== stop) return;
        stop();
        timer.current = null;
        setPendingId(null);
        if (outcome === "connected") await refresh();
        else setFailure({ id: item.id, message: "Sign-in did not finish. Try again." });
      }, POLL_INTERVAL_MS);
      timer.current = stop;
    } catch (error) {
      const message = errorMessage(error, "Sign-in did not start.");
      showMcpAuthorizationFailure(tab, {
        connectionId: item.id,
        connectionName: item.name,
        message,
        ...(error instanceof McpOAuthStartError ? { details: error.details } : {}),
      });
      setFailure({ id: item.id, message });
      setPendingId(null);
    }
  }

  function apiKeyStatus(connectionId: string) {
    const connection = usable.data?.find((entry) => entry.id === connectionId);
    return connection ? personalApiKeyStatus(connection) : null;
  }

  return {
    apiKeyStatus,
    apiKeyTarget,
    closeApiKey: () => setApiKeyTarget(null),
    failure,
    pendingId,
    signIn,
  };
}
