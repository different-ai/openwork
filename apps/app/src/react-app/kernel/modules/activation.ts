import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryState } from "@tanstack/react-query";
import { readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent";
import { normalizeOpenworkServerUrl, readOpenworkServerSettings } from "@/app/lib/openwork-server";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity, type DenAuthStore } from "../den-auth-context";
import { availableServices } from "./services";

type PreviewConfig = { enabled: boolean; account?: string; digest?: string; url?: string; hostToken?: string };
const previewConfig: PreviewConfig = {
  enabled: import.meta.env.DEV && import.meta.env.VITE_OPENWORK_MODULES_DEV === "1",
  account: import.meta.env.VITE_OPENWORK_MODULES_ACCOUNT,
  digest: import.meta.env.OPENWORK_UI_DIGEST,
  url: import.meta.env.VITE_OPENWORK_URL,
  hostToken: import.meta.env.VITE_OPENWORK_HOST_TOKEN,
};
const connectedTtl = 25_000;

export function subscribeModuleSession(changed: () => void) {
  const unsubscribe = subscribeVerifiedDenIdentity(changed);
  const events = [denSessionUpdatedEvent, denSettingsChangedEvent, "openwork-server-settings-changed", "storage", "focus"];
  for (const event of events) window.addEventListener(event, changed);
  return () => {
    unsubscribe();
    for (const event of events) window.removeEventListener(event, changed);
  };
}

function within(state: QueryState, ttl: number) {
  const age = Date.now() - state.dataUpdatedAt;
  return state.fetchStatus !== "paused" && age >= 0 && age < ttl;
}

export function freshGrant(state: QueryState | undefined, ttl: number) {
  return state?.status === "success" && !state.isInvalidated && within(state, ttl);
}

export function confirmedGrant(state: QueryState | undefined, ttl: number) {
  return freshGrant(state, ttl) || (state?.status === "error" && state.data !== undefined && within(state, ttl));
}

function signedOut() {
  return !getVerifiedDenIdentity() && !readDenSettings().authToken && !readOrgSelectionPending().pending;
}

export function useDevelopmentGrant(auth: DenAuthStore, config = previewConfig) {
  const cache = useQueryClient();
  const { enabled, account, digest, url, hostToken } = config;
  const local = enabled && auth.status === "signed_out" && !auth.user && !auth.verifiedIdentity;
  const offline = account === undefined || account === "";
  const matches = useCallback(() => {
    if (!local || !signedOut()) return false;
    if (offline) return true;
    if (account !== "current" || !digest || !url || !hostToken) return false;
    const connection = readOpenworkServerSettings();
    return connection.urlOverride === normalizeOpenworkServerUrl(url) && connection.hostToken === hostToken;
  }, [local, offline, account, digest, url, hostToken]);
  const session = useSyncExternalStore(subscribeModuleSession, matches, () => false);
  const key = useMemo(() => ["module-preview-access", digest, session ? crypto.randomUUID() : null], [session, matches, digest]);
  const grant = useQuery({
    queryKey: key, enabled: session && !offline, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (offline || !digest || !matches()) throw new Error("Preview changed.");
      await availableServices(digest, AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
      signal.throwIfAborted();
      return matches();
    },
    staleTime: connectedTtl, refetchInterval: 10_000, refetchOnWindowFocus: "always",
  });
  const allowed = session && (offline || (grant.isSuccess && !grant.isStale && !grant.isPaused && grant.data === true));
  const visit = useMemo(() => allowed ? {} : null, [allowed, key]);
  const active = useRef(visit);
  active.current = visit;
  return useMemo(() => visit ? () => {
    if (active.current !== visit || !matches()) return false;
    if (offline) return true;
    const state = cache.getQueryState(key);
    return freshGrant(state, connectedTtl) && state?.data === true;
  } : null, [visit, cache, key, offline, matches]);
}

export async function loadReviewedClient(signal: AbortSignal, granted: () => boolean, importer = () => import("./reviewed")) {
  function check() {
    signal.throwIfAborted();
    if (!granted()) throw new Error("App access changed.");
  }
  check();
  const { default: load } = await importer();
  check();
  const release = load?.catalog ?? await load?.();
  check();
  return { release, activate: load?.catalog ? load : null };
}
