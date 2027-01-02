import type { Session } from "@opencode-ai/sdk/v2/client";

import { describeOpencodeConfigError } from "@openwork/types/opencode-config-error";
import { createClient, unwrap } from "@/app/lib/opencode";
import { createClientV2, isCloudEngineBaseUrl, isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import { sessionWorkHeld } from "@/app/lib/opencode-interruption";
import { deleteNativeSession } from "@/app/lib/opencode-session-native";
import { OpenworkServerError, type OpenworkWorkspaceInfo } from "@/app/lib/openwork-server";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import type { WorkspaceInfo } from "@/app/lib/desktop-types";
import type { ModelRef, WorkspaceSessionGroup } from "@/app/types";
import type { SessionLink } from "@openwork/types/session-link";
import {
  normalizeDirectoryPath,
  normalizeSessionStatus,
  safeStringify,
} from "@/app/utils";
import { t } from "@/i18n";
import { proxyFailure } from "@/react-app/kernel/sandbox-transition";

export type RouteWorkspace = OpenworkWorkspaceInfo & {
  displayNameResolved: string;
};

export type RouteSession = Session & {
  status?: unknown;
  state?: unknown;
  runStatus?: unknown;
  slug?: string | null;
  openworkSessionLink?: SessionLink | null;
};

type RouteSessionListResult = { nextCursor?: string | null } & (
  | { data: RouteSession[]; error?: undefined; request: Request; response: Response }
  | { data?: undefined; error: unknown; request: Request; response: Response });
export type RouteSessionListTransport = (input: {
  endpoint: ResolvedWorkspaceEndpoint;
  limit: number;
  cursor?: string;
}) => Promise<RouteSessionListResult>;

const nativeRouteSessionList: RouteSessionListTransport = async ({ endpoint, limit }) => {
  const client = createClient(endpoint.opencodeBaseUrl, undefined, {
    mode: "openwork",
    token: endpoint.token,
  });
  return client.session.list({ limit });
};

const v2RouteClient = (endpoint: ResolvedWorkspaceEndpoint) =>
  createClientV2(`${endpoint.mountedBaseUrl}/opencode2`, undefined, { token: endpoint.token });

export const v2RouteSessionList: RouteSessionListTransport = async ({ endpoint, limit, cursor }) =>
  v2RouteClient(endpoint).listSessionsPage({ limit, cursor });

export async function routeSessionEndpoint(endpoint: ResolvedWorkspaceEndpoint): Promise<ResolvedWorkspaceEndpoint> {
  if (!endpoint.client) return endpoint;
  const status = await endpoint.client.getEngineV2PreviewStatus().catch((error: unknown) => {
    if (error instanceof OpenworkServerError && error.status === 404) return null;
    throw error;
  });
  return status?.enabled && status.chatRouting
    ? { ...endpoint, opencodeBaseUrl: `${endpoint.mountedBaseUrl}/opencode2` }
    : endpoint;
}

export async function createRouteSessionOnEngine(
  endpoint: ResolvedWorkspaceEndpoint,
  directory?: string,
  link?: SessionLink,
  options?: { requireSideChatLink?: boolean; cloudModel?: ModelRef | null },
): Promise<{ session: Session; endpoint: ResolvedWorkspaceEndpoint }> {
  const native = await routeSessionEndpoint(endpoint);
  if (options?.requireSideChatLink) {
    if (link?.kind !== "side" || !isOpencodeV2BaseUrl(native.opencodeBaseUrl)) {
      throw new Error(t("session_management.side_chat_engine_unsupported"));
    }
    if (sessionWorkHeld(native.opencodeBaseUrl, link.parentID)) throw new Error(t("session_management.side_chat_parent_unavailable"));
  }
  if (isOpencodeV2BaseUrl(native.opencodeBaseUrl)) {
    const client = createClientV2(native.opencodeBaseUrl, directory, { token: native.token });
    const model = !link && isCloudEngineBaseUrl(native.opencodeBaseUrl) ? options?.cloudModel : null;
    return { session: unwrap(await client.session.create({ directory, ...(link ? { link } : {}),
      ...(model ? { model: { providerID: model.providerID, id: model.modelID } } : {}) })), endpoint: native };
  }
  const client = createClient(native.opencodeBaseUrl, directory, { token: native.token, mode: "openwork" });
  return { session: unwrap(await client.session.create({ directory })), endpoint: native };
}

export async function createRouteSession(endpoint: ResolvedWorkspaceEndpoint, directory?: string): Promise<Session> {
  return (await createRouteSessionOnEngine(endpoint, directory)).session;
}

export async function deleteRouteSession(endpoint: ResolvedWorkspaceEndpoint, sessionId: string): Promise<boolean> {
  return deleteNativeSession(await routeSessionEndpoint(endpoint), sessionId);
}

function openworkConfigErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error) || error.code !== "opencode_config_invalid") return null;
  return "message" in error && typeof error.message === "string" && error.message.trim() ? error.message : null;
}

export async function listRouteSessions(
  endpoint: ResolvedWorkspaceEndpoint,
  transport: RouteSessionListTransport = nativeRouteSessionList,
): Promise<RouteSession[]> {
  if (transport === v2RouteSessionList && !endpoint.client) {
    const client = v2RouteClient(endpoint);
    if (client.archivedSessions === "separate") {
      const [active, archived] = await Promise.all([
        listRouteSessionPages(endpoint, transport),
        listRouteSessionPages(endpoint, ({ limit, cursor }) => client.listSessionsPage({ limit, cursor, archived: true })),
      ]);
      return [...new Map([...archived, ...active].map((session) => [session.id, session])).values()];
    }
  }
  return listRouteSessionPages(endpoint, transport);
}

async function listRouteSessionPages(endpoint: ResolvedWorkspaceEndpoint, transport: RouteSessionListTransport): Promise<RouteSession[]> {
  let limit = 200;
  let cursor: string | undefined;
  const cursors = new Set<string>();
  const sessions = new Map<string, RouteSession>();
  for (;;) {
    const result = await transport({ endpoint, limit, ...(cursor === undefined ? {} : { cursor }) });
    let items: RouteSession[];
    try {
      items = unwrap(result);
    } catch (thrown) {
      const configMessage = describeOpencodeConfigError(result.error) ?? openworkConfigErrorMessage(result.error);
      const error = configMessage
        ? Object.assign(new Error(configMessage), { code: "opencode_config_invalid" })
        : thrown;
      if (error instanceof Error) {
        Object.assign(error, { status: result.response.status });
        if (!configMessage && result.error && typeof result.error === "object" && "code" in result.error && typeof result.error.code === "string") {
          Object.assign(error, { code: result.error.code });
        }
      }
      throw error;
    }
    if (result.nextCursor !== undefined) {
      for (const session of items) {
        if (!sessions.has(session.id)) sessions.set(session.id, session);
      }
      if (result.nextCursor === null) return [...sessions.values()];
      if (cursors.has(result.nextCursor)) throw new Error("Session list cursor did not advance.");
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    } else {
      if (items.length < limit) return items;
      limit *= 2;
    }
  }
}

export function mapDesktopWorkspace(workspace: WorkspaceInfo): RouteWorkspace {
  return {
    ...workspace,
    displayNameResolved:
      workspace.displayName?.trim() ||
      workspace.name?.trim() ||
      workspace.path?.trim() ||
      t("session.workspace_fallback"),
  };
}

export function workspaceLabel(workspace: OpenworkWorkspaceInfo) {
  return (
    workspace.displayName?.trim() ||
    workspace.name?.trim() ||
    workspace.path?.trim() ||
    t("session.workspace_fallback")
  );
}

export function folderNameFromPath(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "workspace";
}

export function isTransientStartupError(message: string | null | undefined) {
  const value = (message ?? "").toLowerCase();
  return (
    value.includes("timed out") ||
    value.includes("failed to fetch") ||
    value.includes("connection") ||
    value.includes("not ready")
  );
}

export function describeRouteError(error: unknown) {
  const { message } = proxyFailure(error);
  if (message) return message;
  if (error instanceof Error) {
    return error.message;
  }
  const serialized = safeStringify(error);
  return serialized && serialized !== "{}" ? serialized : t("app.unknown_error");
}

export function classifyRouteSessionReadError(error: unknown): "not-found" | "retryable" | "error" {
  const { code, status } = proxyFailure(error);
  if (code === "session_not_found") return "not-found";
  if (
    code === "opencode_unconfigured" ||
    code === "opencode_engine_unreachable" ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    isTransientStartupError(describeRouteError(error))
  ) {
    return "retryable";
  }
  return "error";
}

export async function withTransientEngineRetry<T>(input: {
  load: () => Promise<T>;
  retryDelaysMs?: readonly number[];
  wait?: (delayMs: number) => Promise<void>;
  onRetry?: (attempt: number, error: unknown) => void;
}): Promise<T> {
  const retryDelaysMs = input.retryDelaysMs ?? [];
  const wait = input.wait ?? ((delayMs: number) => new Promise<void>((resolve) => {
    window.setTimeout(resolve, delayMs);
  }));

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await input.load();
    } catch (error) {
      const retryDelayMs = retryDelaysMs[attempt];
      if (retryDelayMs === undefined || classifyRouteSessionReadError(error) !== "retryable") {
        throw error;
      }
      input.onRetry?.(attempt + 1, error);
      await wait(retryDelayMs);
    }
  }
}

export const readRouteSessionsWithRetry = withTransientEngineRetry;

export const TASK_CREATE_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];

export type TaskCreateFailure = {
  kind: "not_responding" | "unavailable";
  title: string;
  description: string;
};

export function describeTaskCreateFailure(error: unknown, attempts: number): TaskCreateFailure {
  const message = describeRouteError(error);
  if (classifyRouteSessionReadError(error) === "retryable") {
    return {
      kind: "not_responding",
      title: t("session.engine_not_responding_title"),
      description: t("session.engine_not_responding_detail", { attempts: String(attempts) }),
    };
  }
  return { kind: "unavailable", title: t("session.engine_unavailable_title"), description: message };
}

export type TaskCreateRetryNotice = { title: string; description: string };

export function describeTaskCreateRetry(input: {
  developerMode: boolean;
  attempt: number;
  attempts: number;
}): TaskCreateRetryNotice {
  if (input.developerMode) {
    return {
      title: t("session.engine_catching_up_title"),
      description: t("session.engine_catching_up_detail", { attempt: input.attempt, total: input.attempts }),
    };
  }
  return {
    title: t("session.still_loading_title"),
    description: t("session.still_loading_detail"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOpenworkWorkspaceArray(value: unknown): value is OpenworkWorkspaceInfo[] {
  return Array.isArray(value);
}

function routeListActiveId(list: unknown) {
  if (!isRecord(list)) return null;
  return typeof list.activeId === "string" ? list.activeId.trim() || null : null;
}

export type RouteWorkspaceListState = {
  activeId: string | null;
  error: unknown | null;
  usable: boolean;
  workspaces: RouteWorkspace[];
};

export function resolveRouteWorkspaceListState(input: {
  list: unknown;
  desktopWorkspaces: RouteWorkspace[];
  previousWorkspaces: RouteWorkspace[];
  orderIds: string[];
}): RouteWorkspaceListState {
  const serverItems = isRecord(input.list) && isOpenworkWorkspaceArray(input.list.items) ? input.list.items : null;
  const workspaces = serverItems
    ? mergeRouteWorkspaces(serverItems, input.desktopWorkspaces)
    : input.previousWorkspaces.length > 0
      ? input.previousWorkspaces
      : input.desktopWorkspaces;

  return {
    activeId: routeListActiveId(input.list),
    error: null,
    usable: serverItems !== null,
    workspaces: orderRouteWorkspaces(workspaces, input.orderIds),
  };
}

export async function refreshRouteWorkspaceListState(input: {
  load: () => Promise<unknown>;
  desktopWorkspaces: RouteWorkspace[];
  previousWorkspaces: RouteWorkspace[];
  orderIds: string[];
  retryDelaysMs?: readonly number[];
  wait?: (delayMs: number) => Promise<void>;
}): Promise<RouteWorkspaceListState> {
  const retryDelaysMs = input.retryDelaysMs ?? [];
  const wait = input.wait ?? ((delayMs: number) => new Promise<void>((resolve) => {
    window.setTimeout(resolve, delayMs);
  }));

  for (let attempt = 0; ; attempt += 1) {
    try {
      return resolveRouteWorkspaceListState({
        list: await input.load(),
        desktopWorkspaces: input.desktopWorkspaces,
        previousWorkspaces: input.previousWorkspaces,
        orderIds: input.orderIds,
      });
    } catch (error) {
      const retryDelayMs = retryDelaysMs[attempt];
      if (retryDelayMs !== undefined && isTransientStartupError(describeRouteError(error))) {
        await wait(retryDelayMs);
        continue;
      }
      const state = resolveRouteWorkspaceListState({
        list: null,
        desktopWorkspaces: input.desktopWorkspaces,
        previousWorkspaces: input.previousWorkspaces,
        orderIds: input.orderIds,
      });
      return { ...state, error };
    }
  }
}

export function describeWorkspaceCreateError(error: unknown) {
  const message = describeRouteError(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("operation timed out") ||
    lower.includes("os error 60") ||
    lower.includes("etimedout")
  ) {
    return `${message}\n\nOpenWork could not read the workspace config before the filesystem timed out. This often happens when the folder is still syncing from iCloud Drive or another remote folder. Wait for the folder to finish downloading, move the workspace to a local folder, or try again.`;
  }
  return message;
}

export function mergeRouteWorkspaces(
  serverWorkspaces: unknown,
  desktopWorkspaces: RouteWorkspace[],
): RouteWorkspace[] {
  const serverWorkspaceList = isOpenworkWorkspaceArray(serverWorkspaces) ? serverWorkspaces : [];
  const desktopById = new Map(desktopWorkspaces.map((workspace) => [workspace.id, workspace]));
  const desktopByPath = new Map(
    desktopWorkspaces.flatMap((workspace) => {
      const path = normalizeDirectoryPath(workspace.path ?? "");
      return path ? [[path, workspace] as const] : [];
    }),
  );

  const mergedServer = serverWorkspaceList.map((workspace) => {
    const match =
      desktopById.get(workspace.id) ??
      desktopByPath.get(normalizeDirectoryPath(workspace.path ?? ""));
    const merged = match
      ? {
          ...workspace,
          ...(match.chatHome && workspace.workspaceType === "local" && normalizeDirectoryPath(match.path) === normalizeDirectoryPath(workspace.path)
            ? { chatHome: true, firstLaunchChatHome: match.firstLaunchChatHome } : {}),
          displayName: workspace.displayName?.trim()
            ? workspace.displayName
            : match.displayName,
          name: match.name?.trim() ? match.name : workspace.name,
        }
      : workspace;
    return {
      ...merged,
      displayNameResolved: workspaceLabel(merged),
    };
  });

  const mergedIds = new Set(mergedServer.map((workspace) => workspace.id));
  const mergedPaths = new Set(
    mergedServer.flatMap((workspace) => {
      const path = normalizeDirectoryPath(workspace.path ?? "");
      return path ? [path] : [];
    }),
  );

  const missingDesktop = desktopWorkspaces.filter((workspace) => {
    if (workspace.chatHome) return false;
    if (mergedIds.has(workspace.id)) return false;
    const normalizedPath = normalizeDirectoryPath(workspace.path ?? "");
    if (normalizedPath && mergedPaths.has(normalizedPath)) return false;
    return true;
  });

  return [...mergedServer, ...missingDesktop];
}

export function orderRouteWorkspaces(workspaces: RouteWorkspace[], orderIds: string[]): RouteWorkspace[] {
  if (orderIds.length === 0) return workspaces;

  const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const ordered: RouteWorkspace[] = [];
  const usedIds = new Set<string>();

  for (const id of orderIds) {
    const workspace = workspaceById.get(id);
    if (!workspace || usedIds.has(id)) continue;
    ordered.push(workspace);
    usedIds.add(id);
  }

  for (const workspace of workspaces) {
    if (usedIds.has(workspace.id)) continue;
    ordered.push(workspace);
  }

  return ordered;
}

export function stabilizeRouteWorkspaceOrder(
  workspaces: RouteWorkspace[],
  orderIds: string[],
): { orderIds: string[]; workspaces: RouteWorkspace[] } {
  const stableOrderIds: string[] = [];
  const seenIds = new Set<string>();

  for (const value of orderIds) {
    const id = value.trim();
    if (!id || seenIds.has(id)) continue;
    stableOrderIds.push(id);
    seenIds.add(id);
  }

  for (const workspace of workspaces) {
    const id = workspace.id.trim();
    if (!id || seenIds.has(id)) continue;
    stableOrderIds.push(id);
    seenIds.add(id);
  }

  return {
    orderIds: stableOrderIds,
    workspaces: orderRouteWorkspaces(workspaces, stableOrderIds),
  };
}

export function toSessionGroups(
  workspaces: RouteWorkspace[],
  sessionsByWorkspaceId: Record<string, RouteSession[]>,
  errorsByWorkspaceId: Record<string, string | null>,
  loadingWorkspaceIds: ReadonlySet<string>,
  failedWorkspaceIds: ReadonlySet<string> = new Set(),
): WorkspaceSessionGroup[] {
  return workspaces.map((workspace) => ({
    workspace,
    sessions: sessionsByWorkspaceId[workspace.id] ?? [],
    status: loadingWorkspaceIds.has(workspace.id)
      ? "loading"
      : errorsByWorkspaceId[workspace.id] || (failedWorkspaceIds.has(workspace.id) && !sessionsByWorkspaceId[workspace.id]?.length)
        ? "error"
        : "ready",
    error: errorsByWorkspaceId[workspace.id],
  }));
}

export function isActiveSessionStatus(status: unknown) {
  return status === "running" || status === "retry" || status === "busy" || status === "streaming";
}

export function getSessionStatus(session: RouteSession | null | undefined) {
  const status = session?.status ?? session?.state ?? session?.runStatus ?? null;
  return typeof status === "string" ? status : normalizeSessionStatus(status);
}
