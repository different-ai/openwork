import { useSessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isStandingChatSessionId } from "@/react-app/domains/agents/agent-chat-mode";
import { useLocation, useNavigate, useParams } from "react-router";
import type { Session } from "@opencode-ai/sdk/v2/client";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import {
  isSessionReferenceInventoryCurrent,
  type SessionMetadataCallbacks,
  type SessionMetadataRuntime,
  type SessionReferenceIdentity,
  type SessionReferenceInventory,
} from "@/components/chat/session-reference";

import {
  publishInspectorOpencodeClient,
  publishInspectorSlice,
  recordInspectorEvent,
} from "@/app/lib/app-inspector";
import {
  resolveWorkspaceListSelectedId,
  workspaceBootstrap,
  workspaceSetRuntimeActive,
  workspaceSetSelected,
  type OpenworkServerInfo,
  type WorkspaceList,
} from "@/app/lib/desktop";
import { readDenSettings } from "@/app/lib/den";
import { createClient, unwrap } from "@/app/lib/opencode";
import { createClientV2 } from "@/app/lib/opencode-v2-adapter";
import { getNativeSession } from "@/app/lib/opencode-session-native";
import { createOpenworkServerClient, OpenworkServerError, type OpenworkServerClient } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import type { WorkspaceConnectionState } from "@/app/types";
import { normalizeDirectoryPath } from "@/app/utils";
import {
  createWorkspaceServerClientResolverState,
  useWorkspaceServerClient,
} from "@/react-app/infra/workspace-server-client";
import { useLocal } from "@/react-app/kernel/local-provider";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import { proxyFailure } from "@/react-app/kernel/sandbox-transition";
import { createDesktopChatPreview } from "./desktop-chat-preview";
import { useBootState } from "./boot-state";
import { useChatProjects } from "./use-chat-projects";
import {
  ensureDesktopLocalOpenworkConnection,
  shouldAttemptDesktopLocalReconnect,
} from "./desktop-local-openwork";
import { cloudWorkspaceConnection, engineChatRouting } from "./cloud-workspace-connection";
import { resolveOpenworkConnection } from "./openwork-connection";
import { createEngineRoutingPoller } from "./engine-routing-poller";
import { createRouteArchiveReconciler, withArchiveTime } from "./route-session-archive";
import { routeSessionUpdate } from "./route-session-update";
import {
  commitRouteWorkspaceSelection,
  createRouteRefreshLifecycle,
  createRouteWorkspaceLoadCoalescer,
  mapRouteWorkspaceLoads,
  planRouteConnectionGap,
  planRouteWorkspaceLoads,
  routeWorkspaceSessionLoadScope,
  routeWorkspaceSelectionCommitter,
} from "./route-refresh-control";
import {
  classifyRouteSessionReadError,
  describeRouteError,
  listRouteSessions,
  mapDesktopWorkspace,
  orderRouteWorkspaces,
  refreshRouteWorkspaceListState,
  stabilizeRouteWorkspaceOrder,
  type RouteSession,
  type RouteWorkspace,
  v2RouteSessionList,
} from "./route-workspaces";
import {
  readActiveWorkspaceId,
  readLastSessionFor,
  readWorkspaceOrderIds,
  writeActiveWorkspaceId,
  writeWorkspaceOrderIds,
} from "./session-memory";
import { remoteThreadKeyFromRouteId } from "@/lib/remote-session-route";
import {
  legacySessionRoute,
  organizationModuleRoute,
  mergeWorkspaceRouteSession,
  preserveWorkspaceRouteSession,
  removeWorkspaceRouteSession,
  sessionIdForLegacyWorkspaceInference,
  automationsRoute,
  dashboardRoute,
  workspaceExtensionsRoute,
  workspaceSessionRoute,
} from "./workspace-routes";

export type UseWorkspaceRouteStateInput = {
  chatHistoryScope?: string | null;
  preservePendingConversationRoute?: boolean;
  developerMode: boolean;
  workspaceRoute?: "session" | "automations" | "dashboard" | "apps" | "activity";
  onServerSettingsChanged: () => void;
  onHostInfo: (info: OpenworkServerInfo | null) => void;
};

type SessionReferenceLoad = {
  scope: string;
  sessionIds: ReadonlySet<string>;
  createdSessionIds?: ReadonlySet<string>;
};

type RuntimeSessionChange = (session: RouteSession | undefined) => RouteSession | undefined;

type ModernRouteSessionResolution =
  | { key: string; status: "loading" }
  | { key: string; status: "not-found" | "error"; message: string };

const ROUTE_REFRESH_STEP_TIMEOUT_MS = 15_000;
const ROUTE_WORKSPACE_ACTIVATION_SETTLE_MS = 750;

function withRouteRefreshTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error(`${label} did not respond within ${ROUTE_REFRESH_STEP_TIMEOUT_MS / 1000}s`)),
      ROUTE_REFRESH_STEP_TIMEOUT_MS,
    );
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function useWorkspaceRouteState(input: UseWorkspaceRouteStateInput) {
  const { developerMode, onServerSettingsChanged, onHostInfo, workspaceRoute = "session" } = input;
  const navigate = useNavigate();
  const location = useLocation();
  const local = useLocal();
  const denAuth = useDenAuth();
  const params = useParams<{ workspaceId?: string; sessionId?: string }>();
  const routeWorkspaceId = params.workspaceId?.trim() || "";
  const routeSessionId = params.sessionId?.trim() || null;
  const remoteThreadKey = remoteThreadKeyFromRouteId(routeSessionId);
  const explicitSessionId = remoteThreadKey ? null : routeSessionId;
  const extensionsRouteActive = /^\/(?:workspace\/[^/]+\/)?extensions(?:\/|$)/.test(location.pathname);
  const extensionsRoutePath = extensionsRouteActive
    ? location.pathname
      .replace(/^\/workspace\/[^/]+\/extensions\/?/, "")
      .replace(/^\/extensions\/?/, "")
      .replace(/^\/+|\/+$/g, "")
    : "";
  const agentThreadRoute = explicitSessionId !== null && isStandingChatSessionId(explicitSessionId);
  const workspaceInferenceSessionId = sessionIdForLegacyWorkspaceInference(routeWorkspaceId, agentThreadRoute ? null : explicitSessionId);
  const legacyWorkspaceInferenceKey = routeWorkspaceId ? "" : workspaceInferenceSessionId;
  const routeWorkspaceIdRef = useRef(routeWorkspaceId);
  routeWorkspaceIdRef.current = routeWorkspaceId;
  const workspaceInferenceSessionIdRef = useRef(workspaceInferenceSessionId);
  workspaceInferenceSessionIdRef.current = workspaceInferenceSessionId;
  const navigateToWorkspaceSession = useCallback((workspaceId: string, sessionId?: string | null, options?: { replace?: boolean }) => {
    const id = workspaceId.trim();
    if (!id) {
      navigate(legacySessionRoute(sessionId), options);
      return;
    }
    navigate(workspaceSessionRoute(id, sessionId), options);
  }, [navigate]);
  const normalizeWorkspaceRoute = useCallback((workspaceId: string, sessionId?: string | null, options?: { replace?: boolean }) => {
    if (organizationModuleRoute(location)) return;
    if (extensionsRouteActive) {
      navigate(workspaceExtensionsRoute(workspaceId, extensionsRoutePath), options);
      return;
    }
    if (workspaceRoute === "activity") {
      if (location.pathname === "/activity") return;
      navigate("/activity", options);
      return;
    }
    if (workspaceRoute === "automations") {
      if (/^\/automations(?:\/|$)/.test(location.pathname)) return;
      navigate(automationsRoute(), options);
      return;
    }
    if (workspaceRoute === "apps") {
      if (/^(?:\/apps|\/dashboard\/apps)(?:\/|$)/.test(location.pathname)) return;
      navigate("/apps", options);
      return;
    }
    if (workspaceRoute === "dashboard") {
      if (/^\/dashboard(?:\/|$)/.test(location.pathname)) return;
      navigate(dashboardRoute(), options);
      return;
    }
    navigateToWorkspaceSession(workspaceId, sessionId, options);
  }, [extensionsRouteActive, extensionsRoutePath, location.pathname, location.search, navigate, navigateToWorkspaceSession, workspaceRoute]);

  const {
    markRouteReady: markBootRouteReady,
    phase: bootPhase,
    routeReady: bootRouteReady,
  } = useBootState();
  const [loading, setLoading] = useState(true);
  const [client, setClient] = useState<OpenworkServerClient | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [cloudEngine, setCloudEngine] = useState(false);
  const [engineRoutingByServer, setEngineRoutingByServer] = useState<Record<string, boolean>>({});
  const engineRoutingByServerRef = useRef(engineRoutingByServer);
  const [engineRoutingPoller] = useState(() => createEngineRoutingPoller({
    publish: (key, routing) => {
      if (engineRoutingByServerRef.current[key] === routing) return;
      const next = { ...engineRoutingByServerRef.current, [key]: routing };
      engineRoutingByServerRef.current = next;
      setEngineRoutingByServer(next);
    },
    onError: (error) => console.warn("[opencode-v2] failed to read chat routing status; retaining the current engine", error),
    schedule: (run, delay) => {
      const timer = window.setTimeout(run, delay);
      return () => window.clearTimeout(timer);
    },
  }));
  const [desktopHistory, setDesktopHistory] = useState(isDesktopRuntime);
  const previewScope = desktopHistory ? input.chatHistoryScope : null;
  const preview = useMemo(() => previewScope ? createDesktopChatPreview(previewScope) : null, [previewScope]);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const [workspaces, setWorkspaces] = useState<RouteWorkspace[]>([]);
  const [workspaceOrderIds, setWorkspaceOrderIds] = useState<string[]>(() => readWorkspaceOrderIds());
  const [sessionInventory, setSessionsByWorkspaceId] = useState<Record<string, RouteSession[]>>({});
  const [archivePreview, setArchivePreview] = useState<{ workspaceId: string; sessionId: string; archived: number } | null>(null);
  const sessionsByWorkspaceId = useMemo(() => {
    if (!archivePreview) return sessionInventory;
    const { workspaceId, sessionId, archived } = archivePreview;
    const sessions = sessionInventory[workspaceId];
    if (!sessions?.some((session) => session.id === sessionId)) return sessionInventory;
    return { ...sessionInventory, [workspaceId]: sessions.map((session) => session.id === sessionId ? withArchiveTime(session, archived) : session) };
  }, [sessionInventory, archivePreview]);
  const [errorsByWorkspaceId, setErrorsByWorkspaceId] = useState<Record<string, string | null>>({});
  const sessionReferenceLoadsRef = useRef(new Map<string, SessionReferenceLoad>());
  const [sessionReferenceRevision, setSessionReferenceRevision] = useState(0);
  const setSessionReferenceLoad = useCallback((workspaceId: string, load?: SessionReferenceLoad) => {
    if (load) sessionReferenceLoadsRef.current.set(workspaceId, load);
    else if (!sessionReferenceLoadsRef.current.delete(workspaceId)) return;
    setSessionReferenceRevision((revision) => revision + 1);
  }, []);
  const [workspaceConnectionOverrides, setWorkspaceConnectionOverrides] = useState<Record<string, WorkspaceConnectionState>>({});
  const [routeError, setRouteError] = useState<string | null>(null);
  const [connectionPending, setConnectionPending] = useState(false);
  const [modernRouteSessionResolution, setModernRouteSessionResolution] = useState<ModernRouteSessionResolution | null>(null);
  const [routeRefreshVersion, setRouteRefreshVersion] = useState(0);
  const [legacySelectedWorkspaceId, setLegacySelectedWorkspaceId] = useState<string>(() => readActiveWorkspaceId() ?? "");
  const selectedWorkspaceId = routeWorkspaceId || legacySelectedWorkspaceId;
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? (selectedWorkspaceId ? null : workspaces[0] ?? null),
    [selectedWorkspaceId, workspaces],
  );
  const [startup, setStartup] = useState(() => {
    if (!location.state?.desktopStartup || location.pathname !== "/session" || location.search || location.hash) return null;
    const sessionId = readLastSessionFor(selectedWorkspaceId)?.trim();
    if (!sessionId || remoteThreadKeyFromRouteId(sessionId) || isStandingChatSessionId(sessionId)) return null;
    return { workspaceId: selectedWorkspaceId, sessionId, key: location.key };
  });
  const normalizedStartupWorkspace = useRef<string | null>(null);
  const workspaceServerClientResolverRef = useRef(
    createWorkspaceServerClientResolverState({ baseUrl: "", token: "" }),
  );
  const updateLocalServer = useCallback((next: { baseUrl: string; token: string; cloudEngine?: boolean }) =>
    workspaceServerClientResolverRef.current.update(next), []);
  const endpointForWorkspace = useCallback(
    (workspace: RouteWorkspace | null | undefined): ResolvedWorkspaceEndpoint | null =>
      workspaceServerClientResolverRef.current.resolve(workspace),
    [],
  );
  const endpointForSessionWorkspace = useCallback((workspace: RouteWorkspace | null | undefined): ResolvedWorkspaceEndpoint | null => {
    const endpoint = endpointForWorkspace(workspace);
    if (!endpoint) return null;
    const routing = engineChatRouting(engineRoutingByServer, endpoint);
    if (routing === undefined) return null;
    return routing === true ? { ...endpoint, opencodeBaseUrl: `${endpoint.mountedBaseUrl}/opencode2` } : endpoint;
  }, [endpointForWorkspace, engineRoutingByServer]);
  const refreshLifecycleRef = useRef(createRouteRefreshLifecycle());
  const workspacesRef = useRef<RouteWorkspace[]>([]);
  workspacesRef.current = workspaces;
  const workspaceOrderIdsRef = useRef(workspaceOrderIds);
  const sessionsByWorkspaceIdRef = useRef<Record<string, RouteSession[]>>({});
  const pendingCreatedSessionIdsRef = useRef<Record<string, Record<string, number>>>({});
  const hydratedRouteSessionIdsRef = useRef<Record<string, string>>({});
  const startupRetryTimerRef = useRef<number | null>(null);
  const [retryingWorkspaceIds, setRetryingWorkspaceIds] = useState<string[]>([]);
  const [failedWorkspaceIds, setFailedWorkspaceIds] = useState<string[]>([]);
  const reconnectAttemptedWorkspaceIdRef = useRef("");
  const backgroundSessionLoadCoalescerRef = useRef(createRouteWorkspaceLoadCoalescer());
  const workspaceSessionLoadScopesRef = useRef(new Map<string, string | null>());
  const loadedWorkspaceIdsRef = useRef(new Set<string>());
  const workspaceListAuthorizedRef = useRef(false);
  const runtimeSessionChangesRef = useRef(new Map<string, Map<string, RuntimeSessionChange>>());
  const archiveChanges = useRef(createRouteArchiveReconciler());
  const previewSessionArchive = useCallback((workspaceId: string, sessionId: string, archived: boolean) => {
    const preview = { workspaceId, sessionId, archived: archived ? Date.now() : 0 };
    setArchivePreview(preview);
    return () => setArchivePreview((current) => current === preview ? null : current);
  }, []);
  const confirmSessionArchive = useCallback((workspaceId: string, sessionId: string, archived: boolean, saved: Pick<RouteSession, "time">) => {
    const current = sessionsByWorkspaceIdRef.current;
    const list = current[workspaceId];
    if (!list) return;
    const archivedAt = archived ? (saved.time.archived || Date.now()) : 0;
    archiveChanges.current.confirm(workspaceId, sessionId, archivedAt, saved.time.updated);
    const apply = (session: RouteSession) => withArchiveTime(session, archivedAt);
    const next = { ...current, [workspaceId]: list.map((session) => session.id === sessionId ? apply(session) : session) };
    sessionsByWorkspaceIdRef.current = next;
    setSessionsByWorkspaceId(next);
  }, []);
  const sessionMetadataGenerationsRef = useRef(new Map<string, number>());
  const sessionMetadataCallbacksRef = useRef(new Map<string, { key: string; callbacks: SessionMetadataCallbacks }>());
  const invalidateSessionInventory = useCallback((workspaceId: string) => {
    backgroundSessionLoadCoalescerRef.current.invalidate(workspaceId);
    loadedWorkspaceIdsRef.current.delete(workspaceId);
    delete pendingCreatedSessionIdsRef.current[workspaceId];
    sessionMetadataGenerationsRef.current.set(workspaceId, (sessionMetadataGenerationsRef.current.get(workspaceId) ?? 0) + 1);
    sessionMetadataCallbacksRef.current.delete(workspaceId);
    runtimeSessionChangesRef.current.delete(workspaceId);
    archiveChanges.current.clear(workspaceId);
    setSessionReferenceLoad(workspaceId);
    setSessionReferenceRevision((revision) => revision + 1);
  }, [setSessionReferenceLoad]);
  const invalidateSessionInventories = useCallback(() => {
    workspaceListAuthorizedRef.current = false;
    for (const workspace of workspacesRef.current) invalidateSessionInventory(workspace.id);
  }, [invalidateSessionInventory]);
  const serverActiveWorkspaceIdRef = useRef("");
  const workspaceSelectionCommitTimerRef = useRef<number | null>(null);
  const commitStableWorkspaceOrder = useCallback((nextWorkspaces: RouteWorkspace[]) => {
    const currentOrderIds = workspaceOrderIdsRef.current;
    const stable = stabilizeRouteWorkspaceOrder(nextWorkspaces, currentOrderIds);
    const orderChanged = stable.orderIds.length !== currentOrderIds.length
      || stable.orderIds.some((id, index) => id !== currentOrderIds[index]);

    if (orderChanged) {
      workspaceOrderIdsRef.current = stable.orderIds;
      setWorkspaceOrderIds(stable.orderIds);
      writeWorkspaceOrderIds(stable.orderIds);
    }

    return stable.workspaces;
  }, []);
  const rememberPendingCreatedSession = useCallback((workspaceId: string, sessionId: string) => {
    const id = sessionId.trim();
    if (!workspaceId || !id) return;
    pendingCreatedSessionIdsRef.current[workspaceId] = {
      ...(pendingCreatedSessionIdsRef.current[workspaceId] ?? {}),
      [id]: Date.now(),
    };
  }, []);
  const mergeFetchedSessionsWithPending = useCallback((workspaceId: string, fetched: RouteSession[], current: RouteSession[]) => {
    const pending = pendingCreatedSessionIdsRef.current[workspaceId];
    let merged = fetched;
    if (pending) {
      const now = Date.now();
      const fetchedIds = new Set(fetched.flatMap((session) => session?.id ? [String(session.id)] : []));
      const pendingIds = Object.keys(pending);

      for (const id of pendingIds) {
        if (fetchedIds.has(id)) {
          delete pending[id];
        }
      }

      const preserved = current.filter((session) => {
        const id = String(session?.id ?? "");
        if (!id || fetchedIds.has(id)) return false;
        const createdAt = pending[id];
        if (typeof createdAt !== "number") return false;
        if (now - createdAt > 30_000) {
          delete pending[id];
          return false;
        }
        return true;
      });

      if (Object.keys(pending).length === 0) {
        delete pendingCreatedSessionIdsRef.current[workspaceId];
      }

      if (preserved.length > 0) merged = [...preserved, ...fetched];
    }

    const hydratedSessionId = hydratedRouteSessionIdsRef.current[workspaceId];
    if (hydratedSessionId && fetched.some((session) => session.id === hydratedSessionId)) {
      delete hydratedRouteSessionIdsRef.current[workspaceId];
      return merged;
    }
    return preserveWorkspaceRouteSession(
      merged,
      current,
      hydratedSessionId,
    );
  }, []);
  const sessionLoadScopeForWorkspace = useCallback((workspace: RouteWorkspace) => {
    const endpoint = endpointForWorkspace(workspace);
    return routeWorkspaceSessionLoadScope(
      workspace,
      endpoint,
      engineChatRouting(engineRoutingByServerRef.current, endpoint),
    );
  }, [endpointForWorkspace]);
  const sessionReferenceWorkspaces = useMemo(() => new Map(workspaces.map((workspace) => [workspace.id, workspace])), [workspaces]);
  const sessionReferenceAccessRef = useRef({
    workspaces: sessionReferenceWorkspaces,
    blocked: true,
    errors: errorsByWorkspaceId,
    connections: workspaceConnectionOverrides,
  });
  sessionReferenceAccessRef.current = {
    workspaces: sessionReferenceWorkspaces,
    blocked: loading || connectionPending || Boolean(routeError) || (!client && !cloudEngine),
    errors: errorsByWorkspaceId,
    connections: workspaceConnectionOverrides,
  };
  const isSessionReferenceWorkspaceCurrent = useCallback((workspaceId: string) => {
    const access = sessionReferenceAccessRef.current;
    const workspace = access.workspaces.get(workspaceId);
    const loaded = sessionReferenceLoadsRef.current.get(workspaceId);
    if (!workspaceListAuthorizedRef.current || !loadedWorkspaceIdsRef.current.has(workspaceId)
      || access.blocked || !workspace || !loaded || access.errors[workspaceId] || !endpointForWorkspace(workspace)) return false;
    const connection = access.connections[workspaceId];
    if (connection && connection.status !== "connected") return false;
    return isSessionReferenceInventoryCurrent(sessionLoadScopeForWorkspace(workspace), loaded.scope);
  }, [endpointForWorkspace, sessionLoadScopeForWorkspace]);
  const startupSelection = startup?.key === location.key
    && startup.workspaceId === selectedWorkspaceId && !input.preservePendingConversationRoute
    && !routeError && !cloudEngine && (!selectedWorkspace || selectedWorkspace.workspaceType === "local")
    ? startup : null;
  const startupSessionPending = Boolean(startupSelection && (loading || connectionPending
    || (selectedWorkspace && retryingWorkspaceIds.includes(selectedWorkspaceId))));
  const restoredSessionId = startupSelection && !startupSessionPending && isSessionReferenceWorkspaceCurrent(selectedWorkspaceId)
    && sessionsByWorkspaceId[selectedWorkspaceId]?.some((session) => session.id === startupSelection.sessionId && !session.time.archived)
    ? startupSelection.sessionId : null;
  const selectedSessionId = explicitSessionId ?? restoredSessionId;
  const isSessionReferenceCurrent = useCallback((reference: SessionReferenceIdentity) => (
    isSessionReferenceWorkspaceCurrent(reference.workspaceId)
      && sessionReferenceLoadsRef.current.get(reference.workspaceId)?.sessionIds.has(reference.sessionId) === true
  ), [isSessionReferenceWorkspaceCurrent]);
  const sessionReferenceInventories = useMemo<SessionReferenceInventory[]>(() => workspaces.map((workspace) => {
    const available = isSessionReferenceWorkspaceCurrent(workspace.id);
    const loaded = sessionReferenceLoadsRef.current.get(workspace.id);
    return {
      workspaceId: workspace.id,
      workspaceTitle: workspace.displayNameResolved,
      available,
      sessions: available
        ? (sessionsByWorkspaceId[workspace.id] ?? []).filter((session) => loaded?.sessionIds.has(session.id))
        : [],
    };
  }), [workspaces, sessionsByWorkspaceId, sessionReferenceRevision, loading, connectionPending, routeError, client, errorsByWorkspaceId, workspaceConnectionOverrides, baseUrl, token, engineRoutingByServer, isSessionReferenceWorkspaceCurrent]);
  const chatHistoryPreview = useMemo(() => {
    if (!preview) return [];
    return workspaces.flatMap(workspace => {
      if (!retryingWorkspaceIds.includes(workspace.id) && !failedWorkspaceIds.includes(workspace.id)) return [];
      if (sessionInventory[workspace.id]?.length) return [];
      return preview.forWorkspace(workspace);
    }).sort((a, b) => b.activity - a.activity);
  }, [preview, workspaces, retryingWorkspaceIds, failedWorkspaceIds, sessionInventory]);
  const loadWorkspaceSessionsInBackground = useCallback(
    async (workspaces: RouteWorkspace[]) => {
      const MAX_ATTEMPTS = 6;
      const backoffMs = (attempt: number) => Math.min(500 * Math.pow(2, attempt), 4_000);

      const loadWorkspace = async (requestedWorkspace: RouteWorkspace, initialAttempt = 0): Promise<void> => {
        const workspace = workspacesRef.current.find((item) => item.id === requestedWorkspace.id);
        if (!workspace || !workspaceListAuthorizedRef.current) return;
        const scope = sessionLoadScopeForWorkspace(workspace);
        if (scope === null) return;
        const endpoint = endpointForWorkspace(workspace);
        const engineV2ChatRouting = engineChatRouting(engineRoutingByServerRef.current, endpoint) === true;
        await backgroundSessionLoadCoalescerRef.current.run(workspace.id, scope, async (isLoadCurrent) => {
          if (!isSessionReferenceInventoryCurrent(scope, sessionReferenceLoadsRef.current.get(workspace.id)?.scope)) {
            setSessionReferenceLoad(workspace.id);
          }
          setFailedWorkspaceIds((current) => current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current);
          const runtimeChanges = new Map<string, RuntimeSessionChange>();
          runtimeSessionChangesRef.current.set(workspace.id, runtimeChanges);
          const isCurrent = () => {
            const currentWorkspace = workspacesRef.current.find((item) => item.id === workspace.id);
            return workspaceListAuthorizedRef.current && isLoadCurrent() && Boolean(currentWorkspace && sessionLoadScopeForWorkspace(currentWorkspace) === scope);
          };
          const fetchWithRetries = async (attempt: number): Promise<void> => {
            if (!isCurrent()) return;
            if (!endpoint) return;
            try {
              const listRevision = archiveChanges.current.revision();
              const fetchedItems = engineV2ChatRouting
                ? await listRouteSessions(endpoint, v2RouteSessionList)
                : await listRouteSessions(endpoint);
              if (!isCurrent()) return;
              const workspaceRoot = normalizeDirectoryPath(workspace.path ?? "");
              let items = workspaceRoot
                ? fetchedItems.filter((session) =>
                    normalizeDirectoryPath(session?.directory ?? "") === workspaceRoot,
                  )
                : fetchedItems;
              items = items.map((session) => archiveChanges.current.reconcile(workspace.id, session, { listRevision }));
              if (runtimeChanges.size > 0) {
                const byId = new Map(items.map((session) => [session.id, session]));
                for (const [sessionId, applyChange] of runtimeChanges) {
                  const session = applyChange(byId.get(sessionId));
                  if (session) byId.set(sessionId, session);
                  else byId.delete(sessionId);
                }
                items = [...byId.values()];
              }
              const current = sessionsByWorkspaceIdRef.current;
              const nextItems = mergeFetchedSessionsWithPending(workspace.id, items, current[workspace.id] ?? []);
              const confirmEmpty = initialAttempt === 0 && !items.length && !nextItems.length && !current[workspace.id]?.length
                && !loadedWorkspaceIdsRef.current.has(workspace.id) && previewRef.current?.forWorkspace(workspace).length;
              if ((!items.length && attempt === 0) || confirmEmpty) {
                window.setTimeout(() => {
                  if (!isCurrent()) return;
                  if (backgroundSessionLoadCoalescerRef.current.isInFlight(workspace.id)) return;
                  void loadWorkspace(workspace, 1);
                }, 3_000);
                if (confirmEmpty) return;
              }
              const next = { ...current, [workspace.id]: nextItems };
              sessionsByWorkspaceIdRef.current = next;
              setSessionsByWorkspaceId(next);
              if (engineV2ChatRouting) useSessionManagementStore.getState().pruneSideChatPromotions(workspace.id,
                new Set(nextItems.flatMap(session => session.openworkSessionLink?.owned ? [session.id] : [])));
              const verifiedCreatedIds = sessionReferenceLoadsRef.current.get(workspace.id)?.createdSessionIds;
              const itemIds = new Set(items.map((session) => session.id));
              const createdSessionIds = new Set(nextItems.flatMap((session) =>
                !itemIds.has(session.id) && verifiedCreatedIds?.has(session.id) ? [session.id] : []));
              setSessionReferenceLoad(workspace.id, { scope, sessionIds: new Set([...itemIds, ...createdSessionIds]), createdSessionIds });
              loadedWorkspaceIdsRef.current.add(workspace.id);
              setErrorsByWorkspaceId((current) => ({ ...current, [workspace.id]: null }));
              setWorkspaceConnectionOverrides((current) => {
                if (current[workspace.id]?.status !== "error") return current;
                const next = { ...current };
                delete next[workspace.id];
                return next;
              });
              setRetryingWorkspaceIds((current) =>
                current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current,
              );
            } catch (error) {
              if (!isCurrent()) return;
              if (attempt + 1 < MAX_ATTEMPTS && classifyRouteSessionReadError(error) === "retryable") {
                await new Promise((r) => window.setTimeout(r, backoffMs(attempt)));
                await fetchWithRetries(attempt + 1);
                return;
              }
              const { status } = proxyFailure(error);
              if (status === 401 || status === 403 || status === 404) previewRef.current?.forget(workspace);
              invalidateSessionInventory(workspace.id);
              setFailedWorkspaceIds((current) => current.includes(workspace.id) ? current : [...current, workspace.id]);
              if (error instanceof Error && "code" in error && error.code === "opencode_config_invalid") {
                setErrorsByWorkspaceId((current) => ({ ...current, [workspace.id]: error.message }));
              }
              setRetryingWorkspaceIds((current) =>
                current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current,
              );
            }
          };
          try {
            await fetchWithRetries(initialAttempt);
          } finally {
            if (runtimeSessionChangesRef.current.get(workspace.id) === runtimeChanges) {
              runtimeSessionChangesRef.current.delete(workspace.id);
            }
          }
        });
      };

      await mapRouteWorkspaceLoads(workspaces, (workspace) => loadWorkspace(workspace));
    },
    [endpointForWorkspace, invalidateSessionInventory, mergeFetchedSessionsWithPending, sessionLoadScopeForWorkspace, setSessionReferenceLoad],
  );
  const refreshRouteStateRef = useRef<(options?: { supersede?: boolean }) => Promise<void>>(async () => undefined);
  const reloadWorkspaceSessions = useCallback(async (workspaceId: string): Promise<void> => {
    const workspace = workspacesRef.current.find((item) => item.id === workspaceId);
    if (!workspace) return;
    const hadInFlightLoad = backgroundSessionLoadCoalescerRef.current.isInFlight(workspaceId);
    loadedWorkspaceIdsRef.current.delete(workspaceId);
    await loadWorkspaceSessionsInBackground([workspace]);
    if (hadInFlightLoad) await loadWorkspaceSessionsInBackground([workspace]);
  }, [loadWorkspaceSessionsInBackground]);
  const retryWorkspaceHistory = useCallback(async (workspaceIds: string[]): Promise<void> => {
    if (!workspaceListAuthorizedRef.current) {
      await refreshRouteStateRef.current({ supersede: true });
      return;
    }
    setFailedWorkspaceIds((current) => current.filter((id) => !workspaceIds.includes(id)));
    setRetryingWorkspaceIds((current) => Array.from(new Set([...current, ...workspaceIds])));
    await loadWorkspaceSessionsInBackground(workspacesRef.current.filter((workspace) => workspaceIds.includes(workspace.id)));
  }, [loadWorkspaceSessionsInBackground]);
  const workspaceSelectionCommitRef = useRef<(workspaceId: string) => Promise<void>>(async () => undefined);
  workspaceSelectionCommitRef.current = async (workspaceId) => {
    await commitRouteWorkspaceSelection({
      workspaceId,
      desktopRuntime: isDesktopRuntime(),
      setDesktopSelected: workspaceSetSelected,
      setDesktopRuntimeActive: workspaceSetRuntimeActive,
      activateWorkspace: async (selectedId) => {
        const workspace = workspacesRef.current.find((item) => item.id === selectedId) ?? null;
        const endpoint = endpointForWorkspace(workspace);
        if (!endpoint) throw new Error(`Workspace endpoint unavailable for ${selectedId}.`);
        if (workspace?.workspaceType === "local" && serverActiveWorkspaceIdRef.current === selectedId) return;
        const registry = client?.baseUrl === endpoint.baseUrl ? client : endpoint.client;
        await registry?.activateWorkspace(endpoint.workspaceId, { persist: true });
        if (workspace?.workspaceType === "local") serverActiveWorkspaceIdRef.current = selectedId;
      },
    });
  };

  const refreshRouteState = useCallback(async (options?: { supersede?: boolean }) => {
    const attempt = refreshLifecycleRef.current.begin(options);
    if (!attempt) return;
    sessionReferenceAccessRef.current.blocked = true;
    setLoading(true);
    setRouteError(null);
    let desktopList: WorkspaceList | null = null;
    let desktopWorkspaces = workspacesRef.current;
    let routeReadyAfterRefresh = true;
    try {
      if (isDesktopRuntime()) {
        try {
          desktopList = await withRouteRefreshTimeout(workspaceBootstrap(), "Desktop workspace bootstrap") as WorkspaceList;
          desktopWorkspaces = (desktopList.workspaces ?? []).map(mapDesktopWorkspace);
          if (attempt.isCurrent() && !workspacesRef.current.length) {
            const localWorkspaces = desktopWorkspaces.filter((workspace) => workspace.workspaceType === "local");
            if (localWorkspaces.length) {
              setWorkspaces(orderRouteWorkspaces(localWorkspaces, workspaceOrderIdsRef.current));
              setRetryingWorkspaceIds(localWorkspaces.map((workspace) => workspace.id));
              setLegacySelectedWorkspaceId((current) => current || resolveWorkspaceListSelectedId(desktopList) || localWorkspaces[0].id);
            }
          }
        } catch (error) {
          const message = describeRouteError(error);
          console.error("[session-route] workspaceBootstrap failed", error);
          recordInspectorEvent("route.workspace_bootstrap.error", {
            route: "session",
            message,
            preservedWorkspaceCount: workspacesRef.current.length,
          });
          desktopWorkspaces = workspacesRef.current;
        }
      }
      if (!attempt.isCurrent()) return;

      const connection = await withRouteRefreshTimeout(
        resolveOpenworkConnection(),
        "OpenWork server connection",
      );
      if (!attempt.isCurrent()) return;
      setDesktopHistory(isDesktopRuntime() && (connection.source === "desktop-runtime" || connection.source === "empty"));
      const cloud = connection.source === "cloud-engine" ? cloudWorkspaceConnection(readDenSettings()) : null;
      const { resolvedHostToken, hostInfo } = connection;
      const normalizedBaseUrl = cloud?.server.baseUrl ?? connection.normalizedBaseUrl;
      const resolvedToken = cloud?.server.token ?? connection.resolvedToken;
      const localServer = { baseUrl: normalizedBaseUrl, token: resolvedToken, cloudEngine: Boolean(cloud) };
      if (!normalizedBaseUrl || !resolvedToken) {
        invalidateSessionInventories();
        const gapPlan = planRouteConnectionGap({ desktopRuntime: isDesktopRuntime() });
        routeReadyAfterRefresh = gapPlan.markRouteReady;
        if (gapPlan.retainExistingState) {
          setConnectionPending(true);
          updateLocalServer({ baseUrl: "", token: "" });
          setClient(null);
          setBaseUrl("");
          setToken("");
          setCloudEngine(false);
          if (workspacesRef.current.length === 0 && desktopWorkspaces.length > 0) {
            const orderedDesktopWorkspaces = commitStableWorkspaceOrder(desktopWorkspaces);
            setWorkspaces(orderedDesktopWorkspaces);
            setLegacySelectedWorkspaceId(
              (current) => current || resolveWorkspaceListSelectedId(desktopList) || orderedDesktopWorkspaces[0]?.id || "",
            );
          }
          return;
        }
        onHostInfo(hostInfo);
        updateLocalServer({ baseUrl: "", token: "" });
        setClient(null);
        setBaseUrl("");
        setToken("");
        setCloudEngine(false);
        const orderedDesktopWorkspaces = commitStableWorkspaceOrder(desktopWorkspaces);
        setWorkspaces(orderedDesktopWorkspaces);
        sessionsByWorkspaceIdRef.current = {};
        setSessionsByWorkspaceId({});
        loadedWorkspaceIdsRef.current = new Set();
        setErrorsByWorkspaceId({});
        setLegacySelectedWorkspaceId(resolveWorkspaceListSelectedId(desktopList) || orderedDesktopWorkspaces[0]?.id || "");
        return;
      }
      updateLocalServer(localServer);

      const openworkClient = cloud ? null : createOpenworkServerClient({
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
        hostToken: resolvedHostToken || undefined,
      });
      const workspaceListState = await refreshRouteWorkspaceListState({
        load: openworkClient
          ? () => withRouteRefreshTimeout(openworkClient.listWorkspaces(), "Workspace list")
          : async () => ({ items: cloud ? [cloud.workspace] : [], activeId: cloud?.workspace.id }),
        desktopWorkspaces,
        previousWorkspaces: workspacesRef.current,
        orderIds: workspaceOrderIdsRef.current,
        retryDelaysMs: [250, 750, 1_500],
      });
      if (!attempt.isCurrent()) return;
      if (!workspaceListState.usable || workspaceListState.error) {
        const { status } = proxyFailure(workspaceListState.error);
        if (status === 401 || status === 403) {
          previewRef.current?.clear();
          setDesktopHistory(false);
        }
        invalidateSessionInventories();
        const message = workspaceListState.error
          ? describeRouteError(workspaceListState.error)
          : "Workspace list response did not include items.";
        console.warn("[session-route] workspace list degraded", workspaceListState.error ?? message);
        recordInspectorEvent("route.workspace_list.degraded", {
          route: "session",
          message,
          preservedWorkspaceCount: workspacesRef.current.length,
        });
        setRouteError(message);
      }
      const nextWorkspaces = commitStableWorkspaceOrder(workspaceListState.workspaces);
      if (workspaceListState.usable && !workspaceListState.error) {
        const nextIds = new Set(nextWorkspaces.map((workspace) => workspace.id));
        for (const workspace of workspacesRef.current) {
          if (!nextIds.has(workspace.id)) invalidateSessionInventory(workspace.id);
        }
        workspaceListAuthorizedRef.current = true;
      }
      serverActiveWorkspaceIdRef.current = workspaceListState.activeId ?? "";

      const alreadyLoadedWorkspaceIds = new Set(loadedWorkspaceIdsRef.current);
      const cachedEntries = nextWorkspaces.map((workspace) => ({
        workspaceId: workspace.id,
        sessions: sessionsByWorkspaceIdRef.current[workspace.id] ?? [],
      }));
      const persistedActiveId = readActiveWorkspaceId();
      let nextWorkspaceId =
        (routeWorkspaceIdRef.current && nextWorkspaces.some((w) => w.id === routeWorkspaceIdRef.current)
          ? routeWorkspaceIdRef.current
          : "") ||
        (persistedActiveId && nextWorkspaces.some((w) => w.id === persistedActiveId)
          ? persistedActiveId
          : "") ||
        resolveWorkspaceListSelectedId(desktopList) ||
        workspaceListState.activeId ||
        nextWorkspaces[0]?.id ||
        "";
      if (workspaceInferenceSessionIdRef.current) {
        const match = cachedEntries.find((entry) =>
          entry.sessions.some((session) => session?.id === workspaceInferenceSessionIdRef.current),
        );
        if (match?.workspaceId) nextWorkspaceId = match.workspaceId;
      }
      const backgroundWorkspaceIds = planRouteWorkspaceLoads(
        nextWorkspaces.map((workspace) => workspace.id),
        nextWorkspaceId,
        alreadyLoadedWorkspaceIds,
      );

      updateLocalServer(localServer);

      setConnectionPending(false);
      setClient(openworkClient);
      setBaseUrl(normalizedBaseUrl);
      setToken(resolvedToken);
      setCloudEngine(localServer.cloudEngine);
      onHostInfo(hostInfo);
      workspacesRef.current = nextWorkspaces;
      setWorkspaces(nextWorkspaces);
      const nextSessionsByWorkspaceId = Object.fromEntries(cachedEntries.map((entry) => [entry.workspaceId, entry.sessions]));
      sessionsByWorkspaceIdRef.current = nextSessionsByWorkspaceId;
      setSessionsByWorkspaceId(nextSessionsByWorkspaceId);
      setErrorsByWorkspaceId((previous) => {
        const next: Record<string, string | null> = {};
        for (const workspace of nextWorkspaces) {
          next[workspace.id] = previous[workspace.id] ?? null;
        }
        return next;
      });
      setRetryingWorkspaceIds(backgroundWorkspaceIds);
      setLegacySelectedWorkspaceId(nextWorkspaceId);
      writeActiveWorkspaceId(nextWorkspaceId || null);
      recordInspectorEvent("route.refresh.complete", {
        workspaces: nextWorkspaces.length,
        selectedWorkspaceId: nextWorkspaceId,
        errors: {},
      });

      const backgroundWorkspaces = nextWorkspaces.filter((workspace) => backgroundWorkspaceIds.includes(workspace.id));
      if (backgroundWorkspaces.length > 0) {
        void loadWorkspaceSessionsInBackground(backgroundWorkspaces);
      }
    } catch (error) {
      if (!attempt.isCurrent()) return;
      const message = describeRouteError(error);
      invalidateSessionInventories();
      console.error("[session-route] refreshRouteState failed", error);
      recordInspectorEvent("route.refresh.error", {
        route: "session",
        message,
        preservedWorkspaceCount: desktopWorkspaces.length,
      });
      setRouteError(message);
      if (desktopWorkspaces.length > 0) {
        const orderedDesktopWorkspaces = commitStableWorkspaceOrder(desktopWorkspaces);
        setWorkspaces(orderedDesktopWorkspaces);
        setLegacySelectedWorkspaceId((current) =>
          current || resolveWorkspaceListSelectedId(desktopList) || orderedDesktopWorkspaces[0]?.id || "",
        );
      }
    } finally {
      attempt.finish();
      if (attempt.isCurrent()) {
        setLoading(false);
        setRouteRefreshVersion((current) => current + 1);
        if (routeReadyAfterRefresh) {
          markBootRouteReady();
        }
      }
    }
  }, [commitStableWorkspaceOrder, invalidateSessionInventories, invalidateSessionInventory, legacyWorkspaceInferenceKey, loadWorkspaceSessionsInBackground, markBootRouteReady, updateLocalServer]);

  refreshRouteStateRef.current = refreshRouteState;

  const previousSessionErrorsRef = useRef(errorsByWorkspaceId);
  useEffect(() => {
    const previous = previousSessionErrorsRef.current;
    previousSessionErrorsRef.current = errorsByWorkspaceId;
    for (const [workspaceId, error] of Object.entries(errorsByWorkspaceId)) {
      if (error && error !== previous[workspaceId]) invalidateSessionInventory(workspaceId);
    }
  }, [errorsByWorkspaceId, invalidateSessionInventory]);

  useEffect(() => {
    const handleAuthorizationChange = () => {
      invalidateSessionInventories();
      void refreshRouteState({ supersede: true });
    };
    window.addEventListener(denSessionUpdatedEvent, handleAuthorizationChange);
    window.addEventListener(denSettingsChangedEvent, handleAuthorizationChange);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, handleAuthorizationChange);
      window.removeEventListener(denSettingsChangedEvent, handleAuthorizationChange);
    };
  }, [invalidateSessionInventories, refreshRouteState]);

  const projects = useChatProjects(workspaces, client, refreshRouteState);
  const routeWorkspaceKnown = Boolean(
    routeWorkspaceId && workspaces.some((workspace) => workspace.id === routeWorkspaceId),
  );
  useEffect(() => {
    if (workspaceSelectionCommitTimerRef.current !== null) {
      window.clearTimeout(workspaceSelectionCommitTimerRef.current);
      workspaceSelectionCommitTimerRef.current = null;
    }
    if (!routeWorkspaceId) return;

    setLegacySelectedWorkspaceId(routeWorkspaceId);
    writeActiveWorkspaceId(routeWorkspaceId);
    if (!routeWorkspaceKnown) return;

    workspaceSelectionCommitTimerRef.current = window.setTimeout(() => {
      workspaceSelectionCommitTimerRef.current = null;
      routeWorkspaceSelectionCommitter.request(
        routeWorkspaceId,
        (workspaceId) => workspaceSelectionCommitRef.current(workspaceId),
      );
    }, ROUTE_WORKSPACE_ACTIVATION_SETTLE_MS);
    const workspace = workspacesRef.current.find((item) => item.id === routeWorkspaceId);
    const startupLoaded = normalizedStartupWorkspace.current === routeWorkspaceId && isSessionReferenceWorkspaceCurrent(routeWorkspaceId);
    normalizedStartupWorkspace.current = null;
    if (workspace && !startupLoaded) {
      if (!loadedWorkspaceIdsRef.current.has(workspace.id)) {
        setRetryingWorkspaceIds((current) => Array.from(new Set([...current, workspace.id])));
      }
      void loadWorkspaceSessionsInBackground([workspace]);
    }
    return () => {
      if (workspaceSelectionCommitTimerRef.current === null) return;
      window.clearTimeout(workspaceSelectionCommitTimerRef.current);
      workspaceSelectionCommitTimerRef.current = null;
    };
  }, [isSessionReferenceWorkspaceCurrent, loadWorkspaceSessionsInBackground, routeWorkspaceId, routeWorkspaceKnown]);
  const createWorkspaceSessionMetadataCallbacks = useCallback((runtime: SessionMetadataRuntime): SessionMetadataCallbacks => {
    const { workspaceId, runtimeWorkspaceId, opencodeBaseUrl, openworkToken } = runtime;
    const workspace = sessionReferenceAccessRef.current.workspaces.get(workspaceId);
    const scope = workspace ? sessionLoadScopeForWorkspace(workspace) : null;
    const generation = sessionMetadataGenerationsRef.current.get(workspaceId) ?? 0;
    const key = JSON.stringify([scope, generation, runtimeWorkspaceId, opencodeBaseUrl, openworkToken]);
    const cached = sessionMetadataCallbacksRef.current.get(workspaceId);
    if (cached?.key === key) return cached.callbacks;
    const isCurrent = (mode: "publish" | "journal" = "publish") => {
      const access = sessionReferenceAccessRef.current;
      const currentWorkspace = access.workspaces.get(workspaceId);
      const journalOnly = mode === "journal" && runtimeSessionChangesRef.current.has(workspaceId);
      const accessFailed = access.errors[workspaceId] || access.connections[workspaceId]?.status === "error";
      if (!workspaceListAuthorizedRef.current || !currentWorkspace || (accessFailed && !journalOnly)
        || generation !== (sessionMetadataGenerationsRef.current.get(workspaceId) ?? 0)
        || scope === null || sessionLoadScopeForWorkspace(currentWorkspace) !== scope) return false;
      const endpoint = endpointForWorkspace(currentWorkspace);
      if (!endpoint || endpoint.workspaceId !== runtimeWorkspaceId || endpoint.token !== openworkToken) return false;
      const v2 = engineChatRouting(engineRoutingByServerRef.current, endpoint) === true;
      return opencodeBaseUrl === (v2 ? `${endpoint.mountedBaseUrl}/opencode2` : endpoint.opencodeBaseUrl);
    };
    const directoryMatches = (directory: string) => {
      return !workspace?.path || normalizeDirectoryPath(directory) === normalizeDirectoryPath(workspace.path);
    };
    const publish = (sessions: RouteSession[]) => {
      const next = { ...sessionsByWorkspaceIdRef.current, [workspaceId]: sessions };
      sessionsByWorkspaceIdRef.current = next;
      setSessionsByWorkspaceId(next);
    };
    const callbacks: SessionMetadataCallbacks = {
      onSessionCreated: (session) => {
        if (!isCurrent() || scope === null || !session.id) return;
        if (!directoryMatches(session.directory)) return;
        const previous = sessionReferenceLoadsRef.current.get(workspaceId);
        const loaded = previous?.scope === scope ? previous : undefined;
        rememberPendingCreatedSession(workspaceId, session.id);
        runtimeSessionChangesRef.current.get(workspaceId)?.set(session.id, () => session);
        publish(mergeWorkspaceRouteSession(sessionsByWorkspaceIdRef.current[workspaceId] ?? [], session));
        setSessionReferenceLoad(workspaceId, {
          scope,
          sessionIds: new Set([...(loaded?.sessionIds ?? []), session.id]),
          createdSessionIds: new Set([...(loaded?.createdSessionIds ?? []), session.id]),
        });
      },
      onSessionUpdated: (update) => {
        if (!isCurrent("journal") || !update.sessionId) return;
        const info = { ...update.info };
        if (typeof info.directory === "string" && !directoryMatches(info.directory)) {
          callbacks.onSessionDeleted(update.sessionId);
          return;
        }
        const apply = routeSessionUpdate(workspaceId, update.sessionId, info, archiveChanges.current);
        const changes = runtimeSessionChangesRef.current.get(workspaceId);
        const previousChange = changes?.get(update.sessionId);
        changes?.set(update.sessionId, (session) => {
          const current = previousChange ? previousChange(session) : session;
          return current ? apply(current) : undefined;
        });
        if (!isCurrent()) return;
        const loaded = sessionReferenceLoadsRef.current.get(workspaceId);
        if (loaded?.scope !== scope || !loaded?.sessionIds.has(update.sessionId)) return;
        const list = sessionsByWorkspaceIdRef.current[workspaceId] ?? [];
        const session = list.find((item) => item.id === update.sessionId);
        if (!session) return;
        const nextSession = apply(session);
        if (JSON.stringify(session) === JSON.stringify(nextSession)) return;
        publish(mergeWorkspaceRouteSession(list, nextSession));
      },
      onSessionDeleted: (sessionId) => {
        if (!isCurrent("journal") || !sessionId) return;
        archiveChanges.current.remove(workspaceId, sessionId);
        runtimeSessionChangesRef.current.get(workspaceId)?.set(sessionId, () => undefined);
        if (!isCurrent()) return;
        delete pendingCreatedSessionIdsRef.current[workspaceId]?.[sessionId];
        if (hydratedRouteSessionIdsRef.current[workspaceId] === sessionId) delete hydratedRouteSessionIdsRef.current[workspaceId];
        const loaded = sessionReferenceLoadsRef.current.get(workspaceId);
        if (!loaded || loaded.scope !== scope || !loaded.sessionIds.has(sessionId)) return;
        const sessionIds = new Set(loaded.sessionIds);
        const createdSessionIds = new Set(loaded.createdSessionIds);
        sessionIds.delete(sessionId);
        createdSessionIds.delete(sessionId);
        setSessionReferenceLoad(workspaceId, { ...loaded, sessionIds, createdSessionIds });
        publish(removeWorkspaceRouteSession(sessionsByWorkspaceIdRef.current[workspaceId] ?? [], sessionId));
      },
    };
    sessionMetadataCallbacksRef.current.set(workspaceId, { key, callbacks });
    return callbacks;
  }, [endpointForWorkspace, rememberPendingCreatedSession, sessionLoadScopeForWorkspace, setSessionReferenceLoad]);

  useEffect(() => {
    workspaceOrderIdsRef.current = workspaceOrderIds;
  }, [workspaceOrderIds]);

  useEffect(() => {
    const activeWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    setWorkspaceConnectionOverrides((current) => {
      let changed = false;
      const next: Record<string, WorkspaceConnectionState> = {};
      for (const [workspaceId, state] of Object.entries(current)) {
        if (activeWorkspaceIds.has(workspaceId)) {
          next[workspaceId] = state;
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [workspaces]);

  useEffect(() => {
    sessionsByWorkspaceIdRef.current = sessionInventory;
    if (preview && workspaceListAuthorizedRef.current && !loading && !routeError && !connectionPending) {
      preview.update(workspaces, sessionInventory, isSessionReferenceWorkspaceCurrent);
    }
  }, [preview, workspaces, sessionInventory, sessionReferenceRevision, loading, routeError, connectionPending, isSessionReferenceWorkspaceCurrent]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        if (cancelled) return;
        await refreshRouteState();
      } finally {
        if (cancelled) return;
      }
    })();

    const handleSettingsChange = () => {
      onServerSettingsChanged();
      void refreshRouteState({ supersede: true });
    };
    window.addEventListener("openwork-server-settings-changed", handleSettingsChange);

    const handleVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;
      void refreshRouteState({ supersede: true });
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      cancelled = true;
      for (const workspace of workspacesRef.current) {
        backgroundSessionLoadCoalescerRef.current.invalidate(workspace.id);
      }
      if (startupRetryTimerRef.current !== null) {
        window.clearTimeout(startupRetryTimerRef.current);
        startupRetryTimerRef.current = null;
      }
      window.removeEventListener("openwork-server-settings-changed", handleSettingsChange);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [refreshRouteState]);

  useEffect(() => {
    const dispose = publishInspectorSlice("route", () => ({
      loading,
      retryingWorkspaceIds,
      baseUrl,
      tokenPresent: token.length > 0,
      connected: Boolean(client),
      connectionPending,
      routeError,
      selectedSessionId,
      selectedWorkspaceId,
      persistedActiveWorkspaceId: readActiveWorkspaceId(),
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        displayNameResolved: workspace.displayNameResolved,
        workspaceType: workspace.workspaceType,
        path: workspace.path,
        sessionCount: (sessionsByWorkspaceId[workspace.id] ?? []).length,
        loading: retryingWorkspaceIds.includes(workspace.id),
        error: errorsByWorkspaceId[workspace.id] ?? null,
      })),
      sessionsByWorkspaceId: Object.fromEntries(
        Object.entries(sessionsByWorkspaceId).map(([wsId, items]) => [
          wsId,
          (items ?? []).map((session) => ({
            id: session?.id ?? null,
            title: session?.title ?? null,
            directory: session?.directory ?? null,
          })),
        ]),
      ),
    }));
    return dispose;
  }, [
    baseUrl,
    client,
    connectionPending,
    errorsByWorkspaceId,
    loading,
    retryingWorkspaceIds,
    selectedSessionId,
    selectedWorkspaceId,
    routeError,
    sessionsByWorkspaceId,
    token,
    workspaces,
  ]);

  useEffect(() => {
    if (input.preservePendingConversationRoute) return;
    if (startupSessionPending) {
      const cancel = () => setStartup(null);
      const timer = window.setTimeout(cancel, ROUTE_REFRESH_STEP_TIMEOUT_MS);
      document.addEventListener("beforeinput", cancel, true);
      return () => {
        window.clearTimeout(timer);
        document.removeEventListener("beforeinput", cancel, true);
      };
    }
    if (loading) return;
    if (routeWorkspaceId && workspaces.length > 0 && !workspaces.some((workspace) => workspace.id === routeWorkspaceId)) {
      if (projects.active && workspaceRoute === "session" && !extensionsRouteActive) return;
      const fallbackWorkspaceId = workspaces.some((workspace) => workspace.id === legacySelectedWorkspaceId)
        ? legacySelectedWorkspaceId
        : workspaces[0]?.id || "";
      if (fallbackWorkspaceId) {
        normalizeWorkspaceRoute(fallbackWorkspaceId, selectedSessionId, { replace: true });
      }
      return;
    }
    if (!routeWorkspaceId && selectedWorkspaceId) {
      if (startupSelection) normalizedStartupWorkspace.current = selectedWorkspaceId;
      normalizeWorkspaceRoute(selectedWorkspaceId, selectedSessionId, { replace: true });
    }
  }, [
    input.preservePendingConversationRoute,
    startupSessionPending,
    startupSelection,
    projects.active,
    workspaceRoute,
    extensionsRouteActive,
    extensionsRoutePath,
    loading,
    legacySelectedWorkspaceId,
    normalizeWorkspaceRoute,
    routeWorkspaceId,
    selectedSessionId,
    selectedWorkspaceId,
    workspaces,
  ]);

  useEffect(() => {
    if (isDesktopRuntime()) return;
    if (loading) return;
    if (workspaces.length > 0) return;
    if (input.preservePendingConversationRoute || local.prefs.hasCompletedOnboarding) return;
    if (denAuth.status === "checking") return;
    if (denAuth.isSignedIn) return;
    navigate("/welcome", { replace: true });
  }, [denAuth.isSignedIn, denAuth.status, input.preservePendingConversationRoute, loading, local.prefs.hasCompletedOnboarding, navigate, workspaces.length]);

  useEffect(() => {
    if (client && !connectionPending) {
      reconnectAttemptedWorkspaceIdRef.current = "";
    }
    if (
      !shouldAttemptDesktopLocalReconnect({
        desktopRuntime: isDesktopRuntime(),
        bootPhase,
        bootRouteReady,
        routeLoading: loading,
        hasClient: Boolean(client),
        connectionPending,
        workspaceType: selectedWorkspace?.workspaceType ?? null,
      })
    ) {
      return;
    }
    if (!selectedWorkspace) return;
    const workspaceId = selectedWorkspace.id?.trim() ?? "";
    if (!workspaceId || reconnectAttemptedWorkspaceIdRef.current === workspaceId) return;
    reconnectAttemptedWorkspaceIdRef.current = workspaceId;

    void ensureDesktopLocalOpenworkConnection({
      route: "session",
      workspace: selectedWorkspace,
      allWorkspaces: workspaces,
    }).catch((error) => {
      const message = error instanceof Error ? error.message : describeRouteError(error);
      setRouteError(message);
      markBootRouteReady();
    });
  }, [bootPhase, bootRouteReady, client, connectionPending, loading, markBootRouteReady, selectedWorkspace, workspaces]);

  const selectedWorkspaceRoot = selectedWorkspace?.path?.trim() || "";
  const selectedWorkspaceEndpoint = useWorkspaceServerClient(selectedWorkspace, { baseUrl, token, cloudEngine });
  const selectedWorkspaceServerToken = selectedWorkspaceEndpoint?.token ?? "";
  const defaultOpencodeBaseUrl = selectedWorkspaceEndpoint?.opencodeBaseUrl ?? "";
  const opencode2BaseUrl = selectedWorkspaceEndpoint ? `${selectedWorkspaceEndpoint.mountedBaseUrl}/opencode2` : "";
  const routingServerUrl = selectedWorkspaceEndpoint?.baseUrl ?? "";
  const routingServerToken = selectedWorkspaceEndpoint?.token ?? "";
  const selectedEngineRouting = engineChatRouting(engineRoutingByServer, selectedWorkspaceEndpoint);
  const engineRoutingReady = Boolean(routingServerUrl) && selectedEngineRouting !== undefined;
  const engineV2ChatRouting = selectedEngineRouting === true;
  useEffect(() => {
    window.addEventListener("openwork-server-settings-changed", engineRoutingPoller.refresh);
    window.addEventListener("openwork-engine-changed", engineRoutingPoller.refresh);
    return () => {
      engineRoutingPoller.dispose();
      window.removeEventListener("openwork-server-settings-changed", engineRoutingPoller.refresh);
      window.removeEventListener("openwork-engine-changed", engineRoutingPoller.refresh);
    };
  }, [engineRoutingPoller]);
  useEffect(() => {
    const sources: Array<{ key: string; read: () => Promise<boolean> }> = [];
    const serverKeys = new Set<string>();
    for (const server of cloudEngine ? [] : [{ baseUrl, token }, { baseUrl: routingServerUrl, token: routingServerToken }]) {
      const key = JSON.stringify([server.baseUrl, server.token]);
      if (!server.baseUrl || serverKeys.has(key)) continue;
      serverKeys.add(key);
      const openworkClient = createOpenworkServerClient(server);
      sources.push({ key, read: async () => {
        try {
          const status = await withRouteRefreshTimeout(openworkClient.getEngineV2PreviewStatus(), "Engine routing status");
          return status.enabled && status.chatRouting;
        } catch (error) {
          if (error instanceof OpenworkServerError && error.status === 404) return false;
          throw error;
        }
      } });
    }
    const knownRouting = Object.entries(engineRoutingByServerRef.current);
    if (knownRouting.some(([key]) => !serverKeys.has(key))) {
      const next = Object.fromEntries(knownRouting.filter(([key]) => serverKeys.has(key)));
      engineRoutingByServerRef.current = next;
      setEngineRoutingByServer(next);
    }
    engineRoutingPoller.reconcile(sources);
  }, [baseUrl, token, cloudEngine, routingServerUrl, routingServerToken, engineRoutingPoller]);
  useEffect(() => {
    const scopes = workspaceSessionLoadScopesRef.current;
    const changed: RouteWorkspace[] = [];
    for (const workspace of workspaces) {
      const scope = sessionLoadScopeForWorkspace(workspace);
      if (scopes.get(workspace.id) === scope) continue;
      if (scopes.has(workspace.id)) {
        sessionMetadataGenerationsRef.current.set(workspace.id, (sessionMetadataGenerationsRef.current.get(workspace.id) ?? 0) + 1);
        sessionMetadataCallbacksRef.current.delete(workspace.id);
        setSessionReferenceRevision((revision) => revision + 1);
        if (scope === null) backgroundSessionLoadCoalescerRef.current.invalidate(workspace.id);
        delete pendingCreatedSessionIdsRef.current[workspace.id];
        delete hydratedRouteSessionIdsRef.current[workspace.id];
      }
      scopes.set(workspace.id, scope);
      if (!isSessionReferenceInventoryCurrent(scope, sessionReferenceLoadsRef.current.get(workspace.id)?.scope)) {
        setSessionReferenceLoad(workspace.id);
      }
      loadedWorkspaceIdsRef.current.delete(workspace.id);
      changed.push(workspace);
    }
    for (const id of scopes.keys()) {
      if (workspaces.some((workspace) => workspace.id === id)) continue;
      scopes.delete(id);
      delete hydratedRouteSessionIdsRef.current[id];
      invalidateSessionInventory(id);
    }
    if (changed.length === 0) return;
    setRetryingWorkspaceIds((current) => Array.from(new Set([...current, ...changed.map((workspace) => workspace.id)])));
    void loadWorkspaceSessionsInBackground(orderRouteWorkspaces(changed, [selectedWorkspaceId]));
  }, [baseUrl, token, cloudEngine, engineRoutingByServer, workspaces, selectedWorkspaceId, invalidateSessionInventory, loadWorkspaceSessionsInBackground, sessionLoadScopeForWorkspace, setSessionReferenceLoad]);
  const opencodeBaseUrl = engineV2ChatRouting ? opencode2BaseUrl : defaultOpencodeBaseUrl;
  const selectedWorkspaceError = errorsByWorkspaceId[selectedWorkspaceId] ?? null;
  const selectedSessionKnown = Boolean(
    selectedSessionId &&
      (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).some((session) => session?.id === selectedSessionId),
  );
  const modernRouteSessionLoadKey = !agentThreadRoute && routeWorkspaceId && selectedSessionId && selectedWorkspace && selectedWorkspaceEndpoint
    ? JSON.stringify([
        routeWorkspaceId,
        selectedSessionId,
        selectedWorkspaceEndpoint.baseUrl,
        selectedWorkspaceEndpoint.workspaceId,
        selectedWorkspaceEndpoint.token,
        routeRefreshVersion,
        engineV2ChatRouting,
        engineRoutingReady,
      ])
    : "";
  const modernRouteSessionLoadPending = Boolean(
    modernRouteSessionLoadKey &&
      !selectedSessionKnown &&
      (modernRouteSessionResolution?.key !== modernRouteSessionLoadKey || modernRouteSessionResolution.status === "loading"),
  );
  const activeModernRouteSessionResolution = modernRouteSessionResolution?.key === modernRouteSessionLoadKey
    ? modernRouteSessionResolution
    : null;
  const selectedWorkspaceIsLoading = retryingWorkspaceIds.includes(selectedWorkspaceId) || modernRouteSessionLoadPending;
  useEffect(() => {
    const stale = Object.entries(hydratedRouteSessionIdsRef.current).filter(
      ([workspaceId, sessionId]) => workspaceId !== selectedWorkspaceId || sessionId !== selectedSessionId,
    );
    if (stale.length === 0) return;
    for (const [workspaceId] of stale) delete hydratedRouteSessionIdsRef.current[workspaceId];
    const displayOnly = stale.filter(([workspaceId, sessionId]) =>
      sessionReferenceLoadsRef.current.get(workspaceId)?.sessionIds.has(sessionId) !== true);
    if (displayOnly.length === 0) return;
    setSessionsByWorkspaceId((current) => {
      let next = current;
      for (const [workspaceId, sessionId] of displayOnly) {
        const items = current[workspaceId] ?? [];
        const filtered = removeWorkspaceRouteSession(items, sessionId);
        if (filtered === items) continue;
        if (next === current) next = { ...current };
        next[workspaceId] = filtered;
      }
      if (next !== current) sessionsByWorkspaceIdRef.current = next;
      return next;
    });
  }, [selectedSessionId, selectedWorkspaceId]);
  useEffect(() => {
    if (!engineRoutingReady || !modernRouteSessionLoadKey || !selectedWorkspaceEndpoint || !selectedSessionId) {
      setModernRouteSessionResolution(null);
      return;
    }
    if (selectedSessionKnown) {
      setModernRouteSessionResolution(null);
      return;
    }
    let cancelled = false;
    setModernRouteSessionResolution({ key: modernRouteSessionLoadKey, status: "loading" });

    const hydrateSelectedSession = async () => {
      const maxAttempts = 6;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (cancelled) return;
        try {
          const session = engineV2ChatRouting
            ? unwrap(await createClientV2(opencode2BaseUrl, selectedWorkspaceRoot || undefined, {
                token: selectedWorkspaceServerToken,
              }).session.get({ sessionID: selectedSessionId }))
            : await getNativeSession(selectedWorkspaceEndpoint, selectedSessionId);
          if (cancelled) return;
          if (session.id !== selectedSessionId) {
            setModernRouteSessionResolution({
              key: modernRouteSessionLoadKey,
              status: "error",
              message: "The server returned a different session.",
            });
            return;
          }
          setSessionsByWorkspaceId((current) => {
            const currentItems = current[selectedWorkspaceId] ?? [];
            if (currentItems.some((session) => session.id === selectedSessionId)) {
              delete hydratedRouteSessionIdsRef.current[selectedWorkspaceId];
              return current;
            }
            if (sessionReferenceLoadsRef.current.get(selectedWorkspaceId)?.sessionIds.has(selectedSessionId) !== true) {
              hydratedRouteSessionIdsRef.current[selectedWorkspaceId] = selectedSessionId;
            }
            const nextItems = mergeWorkspaceRouteSession(currentItems, session);
            const next = { ...current, [selectedWorkspaceId]: nextItems };
            sessionsByWorkspaceIdRef.current = next;
            return next;
          });
          setErrorsByWorkspaceId((current) => ({ ...current, [selectedWorkspaceId]: null }));
          setModernRouteSessionResolution(null);
          return;
        } catch (error) {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : describeRouteError(error);
          const kind = classifyRouteSessionReadError(error);
          if (kind !== "retryable" || attempt + 1 >= maxAttempts) {
            setModernRouteSessionResolution({
              key: modernRouteSessionLoadKey,
              status: kind === "not-found" ? "not-found" : "error",
              message,
            });
            return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, Math.min(500 * Math.pow(2, attempt), 4_000)));
          if (cancelled) return;
        }
      }
    };

    void hydrateSelectedSession();

    return () => {
      cancelled = true;
    };
  }, [modernRouteSessionLoadKey, selectedSessionId, selectedSessionKnown, selectedWorkspaceId]);
  const routeNotFoundMessage = (() => {
    if (loading) return null;
    if ((client || cloudEngine) && !connectionPending && !routeError && routeWorkspaceId && !selectedWorkspace) {
      return "Workspace was not found. Select a new workspace from the sidebar.";
    }
    if (selectedSessionId && !selectedSessionKnown && activeModernRouteSessionResolution?.status === "not-found") {
      return "Session was not found. Select a new session from the sidebar.";
    }
    if (selectedSessionId && !selectedSessionKnown && activeModernRouteSessionResolution?.status === "error") {
      return `Session could not be loaded. ${activeModernRouteSessionResolution.message}`;
    }
    return null;
  })();
  const effectiveLoading = loading;

  const opencodeClient = useMemo(
    () =>
      engineRoutingReady && opencodeBaseUrl && selectedWorkspaceServerToken && !selectedWorkspaceError
        ? engineV2ChatRouting
          ? createClientV2(opencodeBaseUrl, selectedWorkspaceRoot || undefined, {
              token: selectedWorkspaceServerToken,
            })
          : createClient(opencodeBaseUrl, selectedWorkspaceRoot || undefined, {
              token: selectedWorkspaceServerToken,
              mode: "openwork",
            })
        : null,
    [engineRoutingReady, engineV2ChatRouting, opencodeBaseUrl, selectedWorkspaceError, selectedWorkspaceRoot, selectedWorkspaceServerToken],
  );
  useEffect(() => {
    if (!developerMode || !opencodeClient) return;
    return publishInspectorOpencodeClient(opencodeClient);
  }, [developerMode, opencodeClient]);
  const selectedSessionMetadataCallbacks = useMemo(() => createWorkspaceSessionMetadataCallbacks({
    workspaceId: selectedWorkspaceId,
    runtimeWorkspaceId: selectedWorkspaceEndpoint?.workspaceId ?? "",
    opencodeBaseUrl,
    openworkToken: selectedWorkspaceServerToken,
  }), [createWorkspaceSessionMetadataCallbacks, selectedWorkspaceId, selectedWorkspaceEndpoint?.workspaceId, opencodeBaseUrl, selectedWorkspaceServerToken, sessionReferenceRevision]);

  return {
    navigateToWorkspaceSession,
    projects,
    routeWorkspaceId,
    selectedSessionId,
    startupSessionPending,
    remoteThreadKey,
    loading,
    effectiveLoading,
    connectionPending,
    client,
    cloudEngine,
    baseUrl,
    token,
    workspaces,
    setWorkspaces,
    workspacesRef,
    workspaceOrderIds,
    setWorkspaceOrderIds,
    workspaceOrderIdsRef,
    sessionsByWorkspaceId,
    sessionReferenceInventories,
    chatHistoryPreview,
    isSessionReferenceCurrent,
    setSessionsByWorkspaceId,
    previewSessionArchive,
    confirmSessionArchive,
    sessionsByWorkspaceIdRef,
    errorsByWorkspaceId,
    setErrorsByWorkspaceId,
    workspaceConnectionOverrides,
    routeError,
    setRouteError,
    legacySelectedWorkspaceId,
    setLegacySelectedWorkspaceId,
    retryingWorkspaceIds,
    setRetryingWorkspaceIds,
    failedWorkspaceIds,
    retryWorkspaceHistory,
    startupRetryTimerRef,
    selectedWorkspaceId,
    selectedWorkspace,
    selectedWorkspaceRoot,
    selectedWorkspaceEndpoint,
    selectedWorkspaceServerToken,
    opencodeBaseUrl,
    engineRoutingReady,
    opencodeClient,
    selectedWorkspaceIsLoading,
    selectedWorkspaceError,
    routeNotFoundMessage,
    endpointForWorkspace,
    endpointForSessionWorkspace,
    refreshRouteState,
    reloadWorkspaceSessions,
    loadWorkspaceSessionsInBackground,
    rememberPendingCreatedSession,
    createWorkspaceSessionMetadataCallbacks,
    handleRuntimeSessionCreated: selectedSessionMetadataCallbacks.onSessionCreated,
    handleRuntimeSessionUpdated: selectedSessionMetadataCallbacks.onSessionUpdated,
    handleRuntimeSessionDeleted: selectedSessionMetadataCallbacks.onSessionDeleted,
  };
}
