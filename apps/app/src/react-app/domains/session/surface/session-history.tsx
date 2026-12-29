import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CancelledError, hashKey, QueryObserver, queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { TaskRecovery } from "@/components/chat/task-recovery";
import { Skeleton } from "@/components/ui/skeleton";
import { hasFencedCodeBlock, readHighlightedMarkdownHtml, renderHighlightedMarkdownHtml } from "@/components/markdown/markdown-primitive";
import { whenIdle } from "@/react-app/infra/when-idle";
import type { UIMessage } from "ai";
import { applyHistorySourceChanges, mergeHistoryWindow, projectHistoryRead, reconcileHistoryRead, type LatestSessionHistory } from "./session-render-state";
import { snapshotToUIMessages } from "../sync/usechat-adapter";
import type { OpenworkSessionHistory } from "@/app/lib/openwork-server";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types";
import { sessionHistoryCredential, snapshotKey } from "../sync/session-sync";
import { composerAutoSendScopeKey } from "./composer-auto-send";
import { getSessionScrollState, useSessionScrollStore, type SessionScrollState } from "./scroll-store";
import { HISTORY_RETENTION_MS, readSessionHistoryPage, useSessionHistoryPages } from "./session-history-pages";
import { t } from "@/i18n";

export type OpeningHistoryWindow = { limit?: number; before?: string; messageIds?: readonly string[] };

export function sessionHistoryRuntimeOwner(input: {
  draftScope: string | null;
  opencodeBaseUrl: string;
  runtimeWorkspaceId: string;
}) {
  return hashKey([input.draftScope, input.opencodeBaseUrl, input.runtimeWorkspaceId]);
}

export function sessionHistoryIdentity(input: {
  draftScope: string | null;
  opencodeBaseUrl: string;
  runtimeWorkspaceId: string;
  sessionId: string;
}) {
  return {
    owner: composerAutoSendScopeKey({ ...input, workspaceId: input.runtimeWorkspaceId }),
    runtimeOwner: sessionHistoryRuntimeOwner(input),
    snapshotQueryKey: snapshotKey(input.runtimeWorkspaceId, input.sessionId),
  };
}

export function openingHistoryWindow(saved: SessionScrollState): OpeningHistoryWindow {
  if (saved.mode !== "manual" || !saved.anchor) return { limit: 24 };
  const page = saved.geometry?.page;
  if (page) return { limit: page.limit, ...(page.before === null ? {} : { before: page.before }) };
  const nearby = saved.geometry?.messageIds ?? [];
  const ids = nearby.includes(saved.anchor.messageId) ? nearby : [saved.anchor.messageId];
  const nativeIds = ids.map((id) => {
    const messageId = id.endsWith(":steps") ? id.slice(0, -":steps".length) : id;
    return messageId.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)
      ? messageId.slice(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX.length) : messageId;
  }).filter(Boolean);
  return { messageIds: [...new Set(nativeIds)].slice(0, 24) };
}

type OpeningHistoryInput = {
  owner: string;
  runtimeOwner?: string;
  sessionId: string;
  authToken?: string | null;
  ignoreCached?: boolean;
  metadataQueryKey?: readonly unknown[];
  snapshotQueryKey: readonly unknown[];
  readSnapshot: (signal: AbortSignal, window?: OpeningHistoryWindow, options?: { desktopTransport: "main" }) => Promise<OpenworkSessionHistory>;
  readOpening?: (signal: AbortSignal, window: OpeningHistoryWindow) => Promise<OpenworkSessionHistory>;
};

const hydratingTranscripts = new WeakSet<object>();
const EMPTY_HISTORY: UIMessage[] = [];
export const LATEST_HISTORY_WINDOW = 24;
const MAX_VIEWPORT_SIZE = 32 * 1024 * 1024;
const MAX_WARM_SIZE = 96 * 1024 * 1024;
const WARM_REPLIES = 6;

type HistoryRecord = OpenworkSessionHistory["messages"][number];

function recordSignature(record: HistoryRecord): string {
  return JSON.stringify([record.info, record.parts.map((part) =>
    "url" in part && typeof part.url === "string" ? { ...part, url: part.url.length } : part)]);
}

export function latestConfirmsFullHistory(
  full: OpenworkSessionHistory,
  latest: Pick<OpenworkSessionHistory, "session" | "messages">,
): boolean {
  if (full.session.id !== latest.session.id || full.messages.length < latest.messages.length) return false;
  if (full.pagination && (full.pagination.before !== undefined || full.pagination.nextCursor !== null)) return false;
  if ((full.session.revert?.messageID ?? null) !== (latest.session.revert?.messageID ?? null)) return false;
  if (full.session.time.updated !== latest.session.time.updated
    || Boolean(full.session.time.archived) !== Boolean(latest.session.time.archived)) return false;
  if (latest.messages.length < LATEST_HISTORY_WINDOW && full.messages.length !== latest.messages.length) return false;
  const tail = full.messages.slice(full.messages.length - latest.messages.length);
  const latestById = new Map(latest.messages.map((record) => [record.info.id, record]));
  if (latestById.size !== tail.length) return false;
  return tail.every((record) => {
    const match = latestById.get(record.info.id);
    return match !== undefined && recordSignature(match) === recordSignature(record);
  });
}

async function readLatestHistory<T>(read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  const deadline = new AbortController();
  const readSignal = AbortSignal.any([signal, deadline.signal]);
  let rejectAborted: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => { rejectAborted = reject; });
  const onAbort = () => rejectAborted(readSignal.reason);
  readSignal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => deadline.abort(new Error(t("session.latest_history_read_timed_out"))), 2_000);
  try {
    return await Promise.race([read(readSignal), aborted]);
  } finally {
    clearTimeout(timer);
    readSignal.removeEventListener("abort", onAbort);
  }
}

type OpeningCompletion = {
  runtimeOwner?: string;
  snapshotHash: string;
  workspaceHash: string;
  authToken: string | null;
  identity: string;
  background: boolean;
  retained: boolean;
  cancel: () => void;
  dispose: () => void;
};
const openingCompletions = new WeakMap<QueryClient, Map<string, OpeningCompletion>>();
type RuntimeAuthority = { owner: string; authToken: string | null };
const openingRuntimeOwners = new WeakMap<QueryClient, Map<object, readonly RuntimeAuthority[]>>();

export function useSessionHistoryRuntimeOwners(owners: readonly { owner: string; authToken?: string | null }[]) {
  const client = useQueryClient();
  const registration = useMemo(() => ({}), [client]);
  const previous = useRef<readonly RuntimeAuthority[]>([]);
  if (previous.current.length !== owners.length || owners.some((owner, index) =>
    owner.owner !== previous.current[index].owner || (owner.authToken ?? null) !== previous.current[index].authToken)) {
    previous.current = owners.map(({ owner, authToken }) => ({ owner, authToken: authToken ?? null }));
  }
  const identities = previous.current;
  useLayoutEffect(() => {
    let registrations = openingRuntimeOwners.get(client);
    if (!registrations) { registrations = new Map(); openingRuntimeOwners.set(client, registrations); }
    const active = registrations;
    const revoke = () => {
      const allowed = [...active.values()].flat();
      for (const entry of openingCompletions.get(client)?.values() ?? []) {
        if (entry.runtimeOwner && !allowed.some((authority) => authority.owner === entry.runtimeOwner && authority.authToken === entry.authToken)) entry.cancel();
      }
    };
    active.set(registration, identities);
    revoke();
    return () => {
      active.delete(registration);
      queueMicrotask(revoke);
    };
  }, [client, registration, identities]);
}

function retainOpeningHistory(client: QueryClient, input: OpeningHistoryInput, queryKey: readonly unknown[], readKey: readonly unknown[], signal: AbortSignal) {
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey, exact: true });
  if (!query) throw new CancelledError();
  let entries = openingCompletions.get(client);
  if (!entries) { entries = new Map(); openingCompletions.set(client, entries); }
  const records = entries;
  const snapshotHash = hashKey(input.snapshotQueryKey);
  const readHash = hashKey(readKey);
  const workspaceHash = hashKey(input.snapshotQueryKey.slice(0, -1));
  const authToken = input.authToken ?? null;
  const identity = input.owner;
  const authorities = openingRuntimeOwners.get(client);
  if (input.runtimeOwner && authorities !== undefined
    && ![...authorities.values()].some((allowed) => allowed.some((authority) => authority.owner === input.runtimeOwner && authority.authToken === authToken))) {
    throw new Error(t("session.conversation_history_is_unavailable_for_this"));
  }
  records.get(query.queryHash)?.dispose();
  for (const entry of records.values()) {
    if (input.runtimeOwner && entry.runtimeOwner && authorities !== undefined) {
      if (entry.runtimeOwner === input.runtimeOwner && entry.authToken !== authToken) entry.cancel();
    } else if (entry.snapshotHash === snapshotHash && entry.identity !== identity
      || entry.workspaceHash === workspaceHash && entry.authToken !== authToken) entry.cancel();
  }
  const observer = new QueryObserver(client, { ...query.options, queryKey, enabled: false, gcTime: HISTORY_RETENTION_MS });
  let release = observer.subscribe(() => {});
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const finish = () => {
    entry.retained = false;
    entry.background = false;
    clearTimeout(timer);
    const stop = release;
    release = () => {};
    stop();
  };
  const entry: OpeningCompletion = {
    runtimeOwner: input.runtimeOwner, snapshotHash, workspaceHash, authToken, identity, background: false, retained: true,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      signal.removeEventListener("abort", finish);
      records.delete(query.queryHash);
      finish();
    },
    cancel: () => {
      entry.dispose();
      void client.cancelQueries({ queryKey, exact: true });
      client.removeQueries({ queryKey: readKey, exact: true });
      void client.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
    },
  };
  const update = () => {
    if (!entry.retained || disposed) return;
    const background = query.getObserversCount() === 1;
    if (background === entry.background) return;
    entry.background = background;
    clearTimeout(timer);
    if (!background) return;
    records.delete(query.queryHash);
    records.set(query.queryHash, entry);
    queueMicrotask(() => {
      const abandoned = [...records.values()].filter((record) => record.retained && record.background);
      for (const other of abandoned.slice(0, -1)) other.cancel();
    });
    timer = setTimeout(entry.cancel, 5_000);
  };
  records.set(query.queryHash, entry);
  signal.addEventListener("abort", finish, { once: true });
  unsubscribe = cache.subscribe((event) => {
    if (event.query === query) {
      if (event.type === "removed") { entry.dispose(); return; }
      if (event.type === "observerAdded" || event.type === "observerRemoved") update();
      if (event.type === "updated" && (event.action.type === "success" || event.action.type === "error")) finish();
    }
    const reset = event.type === "updated" && event.action.type === "setState" && event.action.state === event.query.resetState;
    if ((event.query === query || event.query.queryHash === snapshotHash || event.query.queryHash === readHash)
      && (event.type === "removed" || reset || event.type === "updated" && event.action.type === "invalidate")) {
      const restart = event.type !== "removed" && (reset || entry.retained) && query.isActive();
      entry.cancel();
      if (restart) queueMicrotask(() => {
        if (cache.find({ queryKey, exact: true }) === query && query.isActive() && query.state.fetchStatus !== "fetching") {
          void client.refetchQueries({ queryKey, exact: true });
        }
      });
    }
  });
  update();
}

function canRecoverSavedOpening(window: OpeningHistoryWindow, error: unknown) {
  if (!window.messageIds || !(error instanceof Error)) return false;
  if ("code" in error && error.code === "session_not_found") return false;
  return "code" in error && error.code === "message_not_found"
    || "status" in error && (error.status === 404 || error.status === 405 || error.status === 501)
    || error.message === "Native single-message reads are unavailable.";
}

export function openingSessionHistoryOptions(input: OpeningHistoryInput, saved = getSessionScrollState(
  useSessionScrollStore.getState().sessions, input.sessionId, input.owner,
), cache?: QueryClient) {
  const credential = sessionHistoryCredential(input.authToken);
  const window = openingHistoryWindow(saved);
  const readKey = ["react-session-latest", ...input.snapshotQueryKey, input.owner, credential, "opening-read", window];
  return queryOptions({
    queryKey: ["react-session-opening", input.owner, credential, window],
    queryFn: async ({ signal, client, queryKey }): Promise<{ snapshot: OpenworkSessionHistory | null; baseline: UIMessage[] }> => {
      const baseline = client.getQueryData<LatestSessionHistory>([
        "react-session-latest", ...input.snapshotQueryKey, input.owner, credential, "pages",
      ])?.messages ?? EMPTY_HISTORY;
      if (input.ignoreCached) await Promise.resolve();
      signal.throwIfAborted();
      retainOpeningHistory(client, input, queryKey, readKey, signal);
      let readWindow = window;
      const read = () => readSessionHistoryPage(client, {
        queryKey: readKey,
        signal, sessionId: input.sessionId, read: (signal) => (input.readOpening ?? input.readSnapshot)(signal, readWindow),
      });
      let snapshot = await read().catch((error: unknown) => {
        signal.throwIfAborted();
        if (error instanceof CancelledError) return read();
        if (canRecoverSavedOpening(window, error)) {
          readWindow = { limit: LATEST_HISTORY_WINDOW };
          return read();
        }
        throw error;
      });
      signal.throwIfAborted();
      if (readWindow.messageIds?.length && snapshot.messages.length === 0) {
        readWindow = { limit: LATEST_HISTORY_WINDOW };
        snapshot = await read();
        signal.throwIfAborted();
      }
      if (snapshot.session.id !== input.sessionId || snapshot.messages.some(({ info, parts }) =>
        info.sessionID !== input.sessionId || parts.some((part) => part.sessionID !== input.sessionId || part.messageID !== info.id))) {
        throw new Error(t("session.conversation_history_belongs_to_another"));
      }
      if (snapshot.pagination && (!Number.isInteger(snapshot.pagination.limit) || snapshot.pagination.limit <= 0
        || snapshot.pagination.nextCursor !== null && typeof snapshot.pagination.nextCursor !== "string"
        || (snapshot.pagination.before ?? null) !== (readWindow.before ?? null)
        || snapshot.pagination.nextCursor !== null && snapshot.pagination.nextCursor === snapshot.pagination.before)) {
        throw new Error(t("session.conversation_pagination_did_not_advance"));
      }
      return { snapshot, baseline };
    },
    staleTime: (query) => query.state.data?.snapshot && (!cache
      || cache.getQueryData<{ snapshot?: OpenworkSessionHistory }>(readKey)?.snapshot === query.state.data.snapshot) ? 2_000 : 0,
    structuralSharing: false,
    gcTime: HISTORY_RETENTION_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: "always",
  });
}

export function prefetchOpeningSessionHistory(client: QueryClient, input: OpeningHistoryInput) {
  if (client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey)?.session.id === input.sessionId) return;
  if (client.isFetching({ queryKey: ["react-session-opening"] })) return;
  const options = openingSessionHistoryOptions(input, undefined, client);
  void client.prefetchQuery(options);
  const query = client.getQueryCache().find({ queryKey: options.queryKey, exact: true });
  const request = query?.promise;
  return () => {
    if (query && query.promise === request && query.state.fetchStatus === "fetching"
      && query.getObserversCount() === (openingCompletions.get(client)?.get(query.queryHash)?.retained ? 1 : 0)) {
      void query.cancel({ revert: true });
    }
  };
}

async function warmHighlightedReplies(snapshot: OpenworkSessionHistory, signal: AbortSignal) {
  const replies = snapshot.messages.slice(-WARM_REPLIES).flatMap(({ info, parts }) => info.role === "assistant"
    ? parts.flatMap((part) => part.type === "text" && hasFencedCodeBlock(part.text) ? [part.text] : []) : []);
  for (const text of replies) {
    if (readHighlightedMarkdownHtml(text) !== undefined) continue;
    await whenIdle(signal);
    await renderHighlightedMarkdownHtml(text);
  }
}

export async function warmOpeningSessionHistories(
  client: QueryClient,
  conversations: readonly { input: OpeningHistoryInput; updated: number }[],
  signal: AbortSignal,
) {
  let budget = MAX_WARM_SIZE;
  for (const { input, updated } of conversations) {
    if (budget <= 0) return;
    await whenIdle(signal);
    signal.throwIfAborted();
    if (client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey)?.session.id === input.sessionId) continue;
    const options = openingSessionHistoryOptions(input, undefined, client);
    const cached = client.getQueryState(options.queryKey);
    const current = cached?.data?.snapshot && cached.data.snapshot.session.time.updated >= updated
      && Date.now() - cached.dataUpdatedAt < HISTORY_RETENTION_MS / 2;
    if (!current) await client.prefetchQuery(options);
    const snapshot = client.getQueryData(options.queryKey)?.snapshot;
    if (!snapshot) continue;
    budget -= viewportSize(snapshot) ?? MAX_WARM_SIZE;
    await warmHighlightedReplies(snapshot, signal);
  }
}

type SessionPrefetch = () => void | (() => void);

export function createSessionPrefetchIntent() {
  let current: { row: SessionPrefetch; timer?: ReturnType<typeof setTimeout>; abort?: ReturnType<SessionPrefetch> } | undefined;
  let quietUntil = 0;

  function release(row?: SessionPrefetch, adopted = false) {
    if (!current || row && current.row !== row) return;
    const { timer, abort } = current;
    current = undefined;
    clearTimeout(timer);
    if (!adopted) abort?.();
  }

  function request(row: SessionPrefetch, immediate = false) {
    if (current?.row === row && (!immediate || current.timer === undefined)) return;
    release();
    current = { row };
    const start = () => {
      if (current?.row !== row) return;
      current.timer = undefined;
      current.abort = row();
    };
    if (immediate) start();
    else current.timer = setTimeout(start, Math.max(65, quietUntil - Date.now()));
  }

  return {
    request,
    cancel: (row?: SessionPrefetch) => release(row),
    commit: (row: SessionPrefetch) => release(undefined, current?.row === row),
    scroll: () => {
      quietUntil = Date.now() + 100;
      const pending = current?.timer !== undefined ? current.row : undefined;
      release();
      if (pending) request(pending);
    },
  };
}

export type SessionPrefetchIntent = ReturnType<typeof createSessionPrefetchIntent>;

export function useSessionPrefetchIntent(prefetch: SessionPrefetch, intent?: SessionPrefetchIntent) {
  useEffect(() => () => intent?.cancel(prefetch), [intent, prefetch]);
  return () => intent?.commit(prefetch);
}

type CachedPage = { snapshot?: OpenworkSessionHistory; messages: UIMessage[] };

type RecentViewport = {
  snapshot: WeakRef<OpenworkSessionHistory>;
  transcript: WeakRef<UIMessage[]>;
  metadataVersion: number;
};
const recentViewports = new WeakMap<QueryClient, Map<string, RecentViewport>>();
const MAX_RECENT_VIEWPORTS = 200;

function viewportSize(snapshot: OpenworkSessionHistory): number | null {
  let remaining = MAX_VIEWPORT_SIZE;
  function fits(value: unknown, depth: number): boolean {
    remaining -= typeof value === "string" ? value.length + 2 : 8;
    if (remaining < 0 || depth > 32) return false;
    if (!value || typeof value !== "object") return true;
    if (Array.isArray(value)) return value.every((item) => fits(item, depth + 1));
    for (const [key, item] of Object.entries(value)) {
      remaining -= key.length;
      if (!fits(item, depth + 1)) return false;
    }
    return true;
  }
  return fits(snapshot, 0) ? MAX_VIEWPORT_SIZE - remaining : null;
}

function isLatestViewport(snapshot: OpenworkSessionHistory) {
  return Boolean(snapshot.pagination) && snapshot.pagination?.before === undefined && !snapshot.session.revert
    && !snapshot.session.time.archived && snapshot.messages.length > 0 && snapshot.messages.length <= LATEST_HISTORY_WINDOW;
}

function rememberViewport(client: QueryClient, input: OpeningHistoryInput & { transcriptQueryKey?: readonly unknown[] }, snapshot: OpenworkSessionHistory) {
  if (!input.transcriptQueryKey || !isLatestViewport(snapshot)) return;
  const transcript = client.getQueryData<UIMessage[]>(input.transcriptQueryKey);
  if (!transcript || viewportSize(snapshot) === null) return;
  let recent = recentViewports.get(client);
  if (!recent) { recent = new Map(); recentViewports.set(client, recent); }
  recent.delete(input.owner);
  recent.set(input.owner, {
    snapshot: new WeakRef(snapshot),
    transcript: new WeakRef(transcript),
    metadataVersion: input.metadataQueryKey ? client.getQueryState(input.metadataQueryKey)?.dataUpdateCount ?? 0 : 0,
  });
  if (recent.size > MAX_RECENT_VIEWPORTS) {
    const oldest = recent.keys().next();
    if (!oldest.done) recent.delete(oldest.value);
  }
}

function recentViewport(client: QueryClient, input: OpeningHistoryInput & { transcriptQueryKey?: readonly unknown[] },
  saved: SessionScrollState, page: CachedPage | undefined, updatedAt: number) {
  const snapshot = page?.snapshot;
  if (!page || !snapshot || input.ignoreCached || !input.transcriptQueryKey
    || Date.now() - updatedAt >= HISTORY_RETENTION_MS || snapshot.session.id !== input.sessionId
    || client.getQueryState(input.snapshotQueryKey)?.isInvalidated) return null;
  const recent = recentViewports.get(client)?.get(input.owner);
  const transcript = client.getQueryState<UIMessage[]>(input.transcriptQueryKey);
  const metadata = input.metadataQueryKey ? client.getQueryState<OpenworkSessionHistory["session"]>(input.metadataQueryKey) : undefined;
  if (metadata?.isInvalidated || metadata?.data?.revert || metadata?.data?.time?.archived) return null;
  if (recent) {
    if (recent.snapshot.deref() !== snapshot || !transcript?.data || transcript.isInvalidated
      || recent.transcript.deref() !== transcript.data || (metadata?.dataUpdateCount ?? 0) !== recent.metadataVersion) return null;
  } else if (!isLatestViewport(snapshot) || transcript?.data
    || (metadata?.data?.time?.updated ?? 0) > snapshot.session.time.updated) return null;
  if (saved.mode === "manual" && (!saved.anchor || saved.geometry?.owner !== input.owner
    || !page.messages.some(({ id }) => id === saved.anchor?.messageId || `${id}:steps` === saved.anchor?.messageId))) return null;
  return page;
}

function cachedReadingPage(client: QueryClient, input: OpeningHistoryInput, saved: SessionScrollState,
  latestKey: readonly unknown[], opening: CachedPage | undefined) {
  const page = saved.geometry?.page;
  if (input.ignoreCached || saved.mode !== "manual" || !saved.anchor || !page?.before
    || saved.geometry?.owner !== input.owner || client.getQueryState(input.snapshotQueryKey)?.isInvalidated
    || input.metadataQueryKey && client.getQueryData<OpenworkSessionHistory["session"]>(input.metadataQueryKey)?.revert) return null;
  const read = client.getQueryState<CachedPage>([...latestKey, "page-read", page.before, page.limit]);
  const cached = opening ?? (read?.status === "success" && !read.isInvalidated ? read.data : undefined);
  const snapshot = cached?.snapshot;
  if (!snapshot || snapshot.session.id !== input.sessionId || snapshot.session.revert || snapshot.pagination?.before !== page.before
    || snapshot.pagination.limit !== page.limit || snapshot.pagination.nextCursor === page.before) return null;
  const anchor = saved.anchor.messageId;
  return cached.messages.some(({ id }) => id === anchor || `${id}:steps` === anchor) ? snapshot : null;
}

function unavailableHistory(error: Error | null) {
  return error && typeof error === "object" && ("code" in error && error.code === "session_not_found"
    || "status" in error && (error.status === 401 || error.status === 403 || error.status === 404));
}

export function useOpeningSessionHistory(input: OpeningHistoryInput & {
  transcriptQueryKey?: readonly unknown[];
  readLatest?: (signal: AbortSignal, options?: { desktopTransport: "main" }) => Promise<Pick<OpenworkSessionHistory, "session" | "messages">>;
}) {
  const client = useQueryClient();
  const hasLegacyPosition = useSessionScrollStore((state) => Boolean(state.sessions[input.sessionId]));
  const saved = useMemo(() => {
    return getSessionScrollState(useSessionScrollStore.getState().sessions, input.sessionId, input.owner);
  }, [input.owner, input.sessionId, hasLegacyPosition]);
  const hasFullSnapshot = !input.ignoreCached && client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey)?.session.id === input.sessionId;
  const options = openingSessionHistoryOptions(input, saved, client);
  const query = useQuery({ ...options, enabled: !hasFullSnapshot });
  const credential = options.queryKey[2];
  const latestKey = useMemo(() => ["react-session-latest", ...input.snapshotQueryKey, input.owner, credential], [input.owner, input.sessionId, credential]);
  const openingRead = client.getQueryState<CachedPage>([...latestKey, "opening-read", openingHistoryWindow(saved)]);
  const unavailable = unavailableHistory(query.error ?? openingRead?.error ?? null);
  const matching = openingRead?.data?.snapshot === query.data?.snapshot ? openingRead?.data : undefined;
  const canPreview = query.isFetching && !openingRead?.error && !openingRead?.isInvalidated
    && !client.getQueryState(options.queryKey)?.isInvalidated;
  const openingSnapshot = canPreview ? cachedReadingPage(client, input, saved, latestKey, matching)
    : query.isFetching || unavailable ? null : matching?.snapshot ?? null;
  const entry = useMemo<{
    warm: boolean;
    fullRead: { baseline: UIMessage[]; updateCount: number } | null;
    confirmedFull: WeakRef<OpenworkSessionHistory> | null;
    readers: Set<AbortController>;
  }>(() => ({
    warm: !input.ignoreCached && client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey)?.session.id === input.sessionId,
    fullRead: null,
    confirmedFull: null,
    readers: new Set<AbortController>(),
  }), [client, input.owner, input.sessionId, credential]);
  const pages = useSessionHistoryPages({ ...input, credential, initial: openingSnapshot, initialBaseline: query.data?.baseline, saved, complete: hasFullSnapshot });
  const preview = canPreview && !hasFullSnapshot && !pages.snapshot && !openingSnapshot
    ? recentViewport(client, input, saved, matching, query.dataUpdatedAt) : null;
  const readSource = useCallback(() => input.transcriptQueryKey
    ? client.getQueryData<UIMessage[]>(input.transcriptQueryKey) ?? EMPTY_HISTORY : EMPTY_HISTORY,
  [client, input.transcriptQueryKey]);
  const latestQuery = useQuery({
    queryKey: latestKey,
    enabled: entry.warm && Boolean(input.readLatest),
    queryFn: async ({ signal }): Promise<LatestSessionHistory> => {
      const full = client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey);
      if (!input.readLatest || !full) throw new Error(t("session.latest_conversation_history_is_unavailable"));
      const initial = client.getQueryData<LatestSessionHistory>(latestKey) ?? {
        messages: mergeHistoryWindow(projectHistoryRead(full), readSource()), source: readSource(),
      };
      entry.confirmedFull = null;
      const history = await readLatestHistory(input.readLatest, signal);
      signal.throwIfAborted();
      if (history.session.id !== input.sessionId || history.messages.some(({ info, parts }) =>
        info.sessionID !== input.sessionId || parts.some((part) =>
          part.sessionID !== input.sessionId || part.messageID !== info.id))) {
        throw new Error(t("session.conversation_history_belongs_to_another"));
      }
      const cachedNow = client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey);
      entry.confirmedFull = cachedNow !== undefined && latestConfirmsFullHistory(cachedNow, history) ? new WeakRef(cachedNow) : null;
      const current = applyHistorySourceChanges(client.getQueryData<LatestSessionHistory>(latestKey) ?? initial, readSource());
      if (history.session.revert?.messageID || client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey)?.session.revert?.messageID) return current;
      return {
        messages: reconcileHistoryRead(current.messages, projectHistoryRead({ ...full, messages: history.messages }), initial.messages),
        source: current.source,
      };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
    refetchOnWindowFocus: false,
    structuralSharing: false,
    networkMode: "always",
  });
  useEffect(() => {
    if (!entry.warm || !input.readLatest) return;
    const sourceKey = input.transcriptQueryKey;
    const reconcile = () => client.setQueryData<LatestSessionHistory>(latestKey,
      (current) => current ? applyHistorySourceChanges(current, readSource()) : current);
    reconcile();
    return client.getQueryCache().subscribe((event) => {
      if (sourceKey && event.query.queryKey.length === sourceKey.length
        && sourceKey.every((part, index) => part === event.query.queryKey[index])
        && event.type === "updated" && event.action.type === "success"
        && !hydratingTranscripts.has(client)) reconcile();
    });
  }, [client, entry, input.readLatest, input.transcriptQueryKey, latestKey, latestQuery.isSuccess, readSource]);
  const readFullSnapshot = useCallback(async (signal: AbortSignal, options?: { desktopTransport: "main" }) => {
    const cached = client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey);
    const baseline = client.getQueryData<LatestSessionHistory>(latestKey)?.messages
      ?? (cached ? snapshotToUIMessages(cached) : EMPTY_HISTORY);
    const metadataBefore = input.metadataQueryKey ? client.getQueryData(input.metadataQueryKey) : undefined;
    let snapshot = await input.readSnapshot(signal, undefined, options);
    signal.throwIfAborted();
    const metadataAfter = input.metadataQueryKey
      ? client.getQueryData<Pick<OpenworkSessionHistory["session"], "revert">>(input.metadataQueryKey) : undefined;
    if (metadataAfter && metadataAfter !== metadataBefore) snapshot = { ...snapshot, session: { ...snapshot.session, ...metadataAfter } };
    if (snapshot.session.id !== input.sessionId || snapshot.pagination && (snapshot.pagination.before !== undefined || snapshot.pagination.nextCursor !== null)) {
      throw new Error(t("session.complete_conversation_history_is_unavailable"));
    }
    entry.fullRead = { baseline, updateCount: (client.getQueryState(input.snapshotQueryKey)?.dataUpdateCount ?? 0) + 1 };
    return snapshot;
  }, [client, entry, input.metadataQueryKey, input.readSnapshot, input.sessionId, input.snapshotQueryKey, latestKey]);
  const reusableOpening = !query.isFetching && !hasFullSnapshot ? openingSnapshot : null;
  const seedSnapshot = useCallback((snapshot: OpenworkSessionHistory, seed: () => void) => {
    if (snapshot.session.id !== input.sessionId || preview) return;
    if (snapshot === reusableOpening) {
      if (pages.ready) pages.seedSnapshot(seed);
      else seed();
      rememberViewport(client, input, snapshot);
      return;
    }
    if (pages.ready && !hasFullSnapshot) { pages.seedSnapshot(seed); return; }
    if (!entry.warm || !input.readLatest || !input.transcriptQueryKey) { seed(); return; }
    if (latestQuery.isFetching) return;
    const current = client.getQueryData<LatestSessionHistory>(latestKey);
    hydratingTranscripts.add(client);
    try {
      seed();
      if (!current) return;
      const source = readSource();
      const fullRead = entry.fullRead;
      const baseline = fullRead && fullRead.updateCount === client.getQueryState(input.snapshotQueryKey)?.dataUpdateCount
        ? fullRead.baseline : EMPTY_HISTORY;
      client.setQueryData<LatestSessionHistory>(latestKey, {
        messages: reconcileHistoryRead(current.messages, source, baseline),
        source,
      });
    } finally {
      hydratingTranscripts.delete(client);
    }
  }, [client, entry, hasFullSnapshot, preview, reusableOpening, pages.ready, pages.seedSnapshot, input.readLatest, input.sessionId, input.snapshotQueryKey, input.transcriptQueryKey, latestKey, latestQuery.isFetching, readSource]);
  const latestHistory = entry.warm ? latestQuery.data ?? null : null;
  const fullReader = readFullSnapshot;
  const activeOwner = useRef<typeof entry | null>(entry);
  activeOwner.current = entry;
  useEffect(() => {
    activeOwner.current = entry;
    return () => {
      activeOwner.current = null;
      for (const reader of entry.readers) reader.abort();
      void client.cancelQueries({ queryKey: ["react-session-branch-history", input.owner, credential], exact: true });
    };
  }, [client, credential, entry, input.owner]);
  const refreshFullSnapshot = useCallback(async (options?: { desktopTransport: "main" }) => {
    if (activeOwner.current !== entry) throw new CancelledError();
    if (pages.ready && !hasFullSnapshot) return pages.refreshForStop(options);
    const filters = { queryKey: input.snapshotQueryKey, exact: true };
    const query = client.getQueryCache().find<OpenworkSessionHistory>(filters);
    if (!query) throw new CancelledError();
    const assertCurrent = () => {
      if (activeOwner.current !== entry || client.getQueryCache().find(filters) !== query) {
        throw new CancelledError();
      }
    };
    assertCurrent();
    await client.cancelQueries(filters);
    assertCurrent();
    let requestSignal: AbortSignal | undefined;
    const snapshot = await query.fetch({
      ...query.options,
      queryFn: async ({ signal }) => {
        requestSignal = signal;
        assertCurrent();
        const snapshot = await fullReader(signal, options);
        signal.throwIfAborted();
        assertCurrent();
        return snapshot;
      },
    });
    requestSignal?.throwIfAborted();
    assertCurrent();
    return snapshot;
  }, [client, entry, fullReader, hasFullSnapshot, input.snapshotQueryKey, pages.ready, pages.refreshForStop]);
  const ensureFullSnapshot = useCallback(async () => {
    if (activeOwner.current !== entry) throw new CancelledError();
    const options = {
      queryKey: input.snapshotQueryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) => fullReader(signal),
      networkMode: "always" as const,
    };
    try {
      return await (input.ignoreCached ? client.fetchQuery(options) : client.ensureQueryData(options));
    } catch (error) {
      if (!(error instanceof CancelledError) || activeOwner.current !== entry) throw error;
      const query = client.getQueryCache().find({ queryKey: input.snapshotQueryKey, exact: true });
      if (!query || query.getObserversCount() === 0) throw error;
      return client.fetchQuery(options);
    }
  }, [client, entry, input.ignoreCached, input.snapshotQueryKey, fullReader]);
  const readSendHistory = useCallback(async (options: { revealLatest?: boolean } = {}): Promise<OpenworkSessionHistory["messages"]> => {
    if (activeOwner.current !== entry) throw new CancelledError();
    const cached = client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey);
    if (!input.ignoreCached && cached?.session.id === input.sessionId) return cached.messages;
    if (options.revealLatest && pages.hasNewer) return pages.readLatestForSend({ desktopTransport: "main" });
    const readLatest = input.readLatest;
    if (!readLatest) return (await ensureFullSnapshot()).messages;
    const read = async (canRetry: boolean): Promise<OpenworkSessionHistory["messages"]> => {
      const controller = new AbortController();
      entry.readers.add(controller);
      try {
        const latest = await readLatest(controller.signal, { desktopTransport: "main" });
        controller.signal.throwIfAborted();
        if (activeOwner.current !== entry) throw new CancelledError();
        if (latest.session.id !== input.sessionId) throw new Error(t("session.conversation_history_belongs_to_another"));
        return latest.messages;
      } catch (error) {
        if (!canRetry || !controller.signal.aborted || activeOwner.current !== entry) throw error;
      } finally { entry.readers.delete(controller); }
      return read(false);
    };
    return read(true);
  }, [client, ensureFullSnapshot, entry, input.ignoreCached, input.readLatest, input.sessionId, input.snapshotQueryKey, pages.hasNewer, pages.readLatestForSend]);
  const runWithFullSnapshot = useCallback(async (
    action: (snapshot: OpenworkSessionHistory) => void | Promise<unknown>,
    options: { fresh?: boolean } = {},
  ) => {
    if (activeOwner.current !== entry) return;
    const snapshot = await (options.fresh ? client.fetchQuery({
      queryKey: ["react-session-branch-history", input.owner, credential],
      queryFn: ({ signal }) => fullReader(signal),
      staleTime: 0,
      gcTime: 15_000,
      networkMode: "always",
    }) : ensureFullSnapshot()).catch((error: unknown) => {
      if (activeOwner.current !== entry) return null;
      throw error;
    });
    if (!snapshot || activeOwner.current !== entry) return;
    if (snapshot.session.id !== input.sessionId) throw new Error(t("session.conversation_history_belongs_to_another"));
    await action(snapshot);
  }, [client, credential, entry, ensureFullSnapshot, fullReader, input.owner, input.sessionId]);
  const paginated = Boolean(openingSnapshot?.pagination || pages.snapshot?.pagination || query.data?.snapshot?.pagination);
  const needsRevertHistory = Boolean((pages.snapshot ?? query.data?.snapshot)?.session.revert) && !pages.complete;
  const [backgroundOwner, setBackgroundOwner] = useState<typeof entry | null>(null);
  useEffect(() => {
    if (!query.isSuccess || query.isFetching || hasFullSnapshot || paginated && !needsRevertHistory) return;
    let second: number | undefined;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setBackgroundOwner(entry));
    });
    return () => {
      window.cancelAnimationFrame(first);
      if (second !== undefined) window.cancelAnimationFrame(second);
    };
  }, [entry, query.isSuccess, query.isFetching, hasFullSnapshot, paginated, needsRevertHistory]);
  const snapshot = hasFullSnapshot || unavailable ? null : pages.snapshot ?? openingSnapshot ?? preview?.snapshot ?? null;
  const limit = openingHistoryWindow(saved).limit;
  const recovery = useMemo(() => ({ attempted: false }), [client, hashKey(options.queryKey)]);
  const transitionError = query.error instanceof CancelledError || query.error?.name === "AbortError";
  const openingError = !hasFullSnapshot && query.fetchStatus === "idle"
    ? (transitionError ? null : query.error) ?? (!snapshot && recovery.attempted
      ? new Error(t("session.conversation_history_loading_was_interrupted")) : null) : null;
  useEffect(() => {
    if (hasFullSnapshot || snapshot || recovery.attempted || query.fetchStatus !== "idle"
      || query.isError && !transitionError) return;
    const authorities = openingRuntimeOwners.get(client);
    if (input.runtimeOwner && authorities !== undefined && ![...authorities.values()].some((allowed) =>
      allowed.some((authority) => authority.owner === input.runtimeOwner && authority.authToken === (input.authToken ?? null)))) return;
    const current = client.getQueryCache().find({ queryKey: options.queryKey, exact: true });
    if (!current?.isActive() || current.state.fetchStatus !== "idle") return;
    recovery.attempted = true;
    void query.refetch();
  });
  const retryOpening = useCallback(async () => {
    if (activeOwner.current !== entry) throw new CancelledError();
    return query.refetch({ throwOnError: true });
  }, [entry, query.refetch]);
  return {
    saved,
    options,
    snapshot,
    openingError,
    openingLoading: !hasFullSnapshot && query.isFetching,
    retryOpening,
    latestHistory,
    readFullSnapshot: fullReader,
    seedSnapshot,
    partial: paginated ? !pages.complete : snapshot === null || limit === undefined || snapshot.messages.length >= limit,
    backgroundReady: paginated && !needsRevertHistory ? false : hasFullSnapshot
      ? !entry.warm || !input.readLatest || !latestQuery.isFetching
      : query.isSuccess && snapshot !== null && backgroundOwner === entry,
    fullCurrent: hasFullSnapshot && entry.warm && latestQuery.isSuccess && entry.confirmedFull !== null
      && client.getQueryData<OpenworkSessionHistory>(input.snapshotQueryKey) === entry.confirmedFull.deref(),
    pages,
    complete: hasFullSnapshot || pages.complete,
    paginated,
    previewing: Boolean(preview),
    pageMessages: preview ? preview.messages : !hasFullSnapshot && paginated ? needsRevertHistory || unavailable ? EMPTY_HISTORY
      : pages.messages ?? (snapshot ? snapshotToUIMessages(snapshot) : EMPTY_HISTORY) : undefined,
    ensureFullSnapshot,
    refreshFullSnapshot,
    readSendHistory,
    runWithFullSnapshot,
  };
}

export function SessionHistoryLoading({ saved, failed = false, label = t("session.loading_conversation") }: { saved?: SessionScrollState; failed?: boolean; label?: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 150);
    return () => clearTimeout(timer);
  }, []);
  const height = Math.max(200, (saved?.geometry?.scrollHeight ?? 232) - 32);
  if (failed) return <div data-thread-placeholder style={{ minHeight: height }} />;
  return <div data-thread-loading role="status" aria-live="polite" aria-label={label} style={{ minHeight: height }}>
    <span className="sr-only">{label}</span>
    <div aria-hidden="true" className={saved ? "pointer-events-none sticky top-4" : "pt-16"}>
      {saved ? <div className="space-y-3 pt-2 pb-6">
        <Skeleton data-thread-skeleton className="ml-auto mb-6 h-10 w-2/5 animate-none rounded-3xl" />
        <Skeleton className="h-3 w-5/6 animate-none rounded-full" />
        <Skeleton className="h-3 w-3/4 animate-none rounded-full" />
        <Skeleton className="h-3 w-1/2 animate-none rounded-full" />
      </div> : null}
      {visible ? <div data-thread-loading-visual className="flex items-center justify-center gap-2 text-sm text-dls-secondary">
        <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        <span>{saved?.mode === "manual" ? t("session.returning_to_your_reading_position") : t("session.loading_latest_messages")}</span>
      </div> : null}
    </div>
  </div>;
}

export function SessionHistoryStatus({ complete, pending, loading, failed, failedReason, onRetry }: {
  complete: boolean;
  pending: boolean;
  loading: boolean;
  failed: boolean;
  failedReason?: string;
  onRetry: () => Promise<unknown>;
}) {
  const [retrying, setRetrying] = useState(false);
  const retryPending = useRef(false);
  if (complete || (pending && !failed && !retrying)) return null;
  if (!loading && !failed && !retrying) return null;
  if (!failed && !retrying) return <div data-thread-history-status className="relative z-10 h-0 shrink-0">
    <span role="status" className="sr-only">{t("session.loading_earlier_messages")}</span>
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-dls-accent/60 motion-safe:animate-pulse" />
  </div>;
  return <div data-thread-history-status className="flex shrink-0 justify-center px-3 pt-2 sm:px-5">
    <TaskRecovery compact state={failed && !retrying ? "failed" : "retrying"}
      title={retrying ? pending ? t("session.loading_conversation_2") : t("session.loading_earlier_messages") : failed
        ? failedReason ?? (pending ? t("session.this_conversation_could_not_be_loaded") : t("session.the_rest_of_this_conversation_could_not"))
        : t("session.loading_earlier_messages")}
      retryLabel={t("session.reload_conversation")} retryDisabled={retrying} onRetry={failed || retrying ? () => {
        if (retryPending.current) return;
        retryPending.current = true;
        setRetrying(true);
        void onRetry().catch(() => undefined).finally(() => {
          retryPending.current = false;
          setRetrying(false);
        });
      } : undefined} />
  </div>;
}

export function SessionHistoryBoundary({ owner, pending, saved, failed, children }: {
  owner: string;
  pending: boolean;
  saved: SessionScrollState;
  failed?: boolean;
  children: ReactNode;
}) {
  return <Suspense key={owner} fallback={<SessionHistoryLoading saved={saved} />}>
    {pending ? <SessionHistoryLoading saved={saved} failed={failed} /> : children}
  </Suspense>;
}
