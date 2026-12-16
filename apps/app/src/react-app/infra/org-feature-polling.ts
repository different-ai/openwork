import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { readDenSettings } from "@/app/lib/den";
import {
  denSessionUpdatedEvent,
  denSettingsChangedEvent,
} from "@/app/lib/den-session-events";

export const CLOUD_INVENTORY_CHANGED_EVENT = "openwork-cloud-inventory-changed";
export const ORG_FEATURE_STALE_MS = 60_000;
export const ORG_FEATURE_POLL_BASE_MS = 5 * 60_000;
export const ORG_FEATURE_POLL_JITTER_RATIO = 0.2;
export const ORG_FEATURE_POLL_MAX_BACKOFF_MS = 30 * 60_000;

export type OrgFeaturePollQuery = {
  state: {
    status: "pending" | "error" | "success";
    dataUpdateCount: number;
    errorUpdateCount: number;
  };
};

type PollTrackerState = {
  consecutiveFailures: number;
  lastDataUpdateCount: number;
  lastErrorUpdateCount: number;
  delayMs: number;
};

type ListenerEntry = {
  count: number;
  stop: () => void;
};

const activeSubscriptions = new WeakMap<EventTarget, WeakMap<QueryClient, Map<string, ListenerEntry>>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatDenScope(input: Record<string, unknown>): string {
  const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
  const activeOrgId = typeof input.activeOrgId === "string" ? input.activeOrgId.trim() : "";
  const authToken = typeof input.authToken === "string" ? input.authToken.trim() : "";
  return `${baseUrl}\u0000${activeOrgId}\u0000${authToken}`;
}

function readCurrentDenScope(): string {
  const settings = readDenSettings();
  return formatDenScope({
    baseUrl: settings.baseUrl,
    activeOrgId: settings.activeOrgId,
    authToken: settings.authToken,
  });
}

function readEventDenScope(event: Event): string | null {
  if ("detail" in event && isRecord(event.detail) && isRecord(event.detail.settings)) {
    return formatDenScope(event.detail.settings);
  }
  return null;
}

export function nextOrgFeaturePollDelayMs(
  consecutiveFailures: number,
  random: () => number = Math.random,
): number {
  const failures = Math.max(0, Math.floor(consecutiveFailures));
  const baseDelay = Math.min(
    ORG_FEATURE_POLL_MAX_BACKOFF_MS,
    ORG_FEATURE_POLL_BASE_MS * (2 ** failures),
  );
  const jitter = 1 + (random() * 2 - 1) * ORG_FEATURE_POLL_JITTER_RATIO;
  return Math.max(1, Math.min(ORG_FEATURE_POLL_MAX_BACKOFF_MS, Math.round(baseDelay * jitter)));
}

export function createOrgFeatureRefetchInterval(options: { random?: () => number } = {}) {
  const random = options.random ?? Math.random;
  const states = new WeakMap<OrgFeaturePollQuery, PollTrackerState>();

  return (query: OrgFeaturePollQuery): number => {
    const { status, dataUpdateCount, errorUpdateCount } = query.state;
    const tracked = states.get(query);
    if (!tracked) {
      const initialFailures = status === "error" ? Math.max(1, errorUpdateCount) : 0;
      const delayMs = nextOrgFeaturePollDelayMs(initialFailures, random);
      states.set(query, {
        consecutiveFailures: initialFailures,
        lastDataUpdateCount: dataUpdateCount,
        lastErrorUpdateCount: errorUpdateCount,
        delayMs,
      });
      return delayMs;
    }

    const errorDelta = Math.max(0, errorUpdateCount - tracked.lastErrorUpdateCount);
    const dataDelta = Math.max(0, dataUpdateCount - tracked.lastDataUpdateCount);
    if (errorDelta === 0 && dataDelta === 0) {
      return tracked.delayMs;
    }

    const nextFailures = status === "error"
      ? (errorDelta > 0 ? tracked.consecutiveFailures + errorDelta : Math.max(1, tracked.consecutiveFailures))
      : 0;
    const delayMs = nextOrgFeaturePollDelayMs(nextFailures, random);
    states.set(query, {
      consecutiveFailures: nextFailures,
      lastDataUpdateCount: dataUpdateCount,
      lastErrorUpdateCount: errorUpdateCount,
      delayMs,
    });
    return delayMs;
  };
}

export const orgFeatureRefetchInterval = createOrgFeatureRefetchInterval();

export function subscribeOrgFeatureInvalidation(
  queryClient: QueryClient,
  queryKey: readonly string[],
  target: EventTarget | undefined = typeof window === "undefined" ? undefined : window,
): () => void {
  if (!target) return () => {};
  let byClient = activeSubscriptions.get(target);
  if (!byClient) {
    byClient = new WeakMap();
    activeSubscriptions.set(target, byClient);
  }
  let byKey = byClient.get(queryClient);
  if (!byKey) {
    byKey = new Map();
    byClient.set(queryClient, byKey);
  }
  const keyId = queryKey.join("\u0000");
  const releaseEntry = (targetEntry: ListenerEntry) => {
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      targetEntry.count -= 1;
      if (targetEntry.count <= 0) {
        targetEntry.stop();
        if (byKey.get(keyId) === targetEntry) {
          byKey.delete(keyId);
        }
      }
    };
  };

  const existing = byKey.get(keyId);
  if (existing) {
    existing.count += 1;
    return releaseEntry(existing);
  }

  let lastScope = readCurrentDenScope();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey });
  };
  const handleInvalidate = () => {
    lastScope = readCurrentDenScope();
    invalidate();
  };
  const handleSettingsChanged = (event: Event) => {
    const nextScope = readEventDenScope(event);
    if (nextScope !== null) {
      if (nextScope === lastScope) return;
      lastScope = nextScope;
      invalidate();
      return;
    }
    const currentScope = readCurrentDenScope();
    if (currentScope !== lastScope || !("detail" in event) || event.detail == null) {
      lastScope = currentScope;
      invalidate();
    }
  };

  const handleStorageChanged = () => {
    if (readCurrentDenScope() !== lastScope) handleInvalidate();
  };
  target.addEventListener("storage", handleStorageChanged);
  target.addEventListener("focus", handleStorageChanged);
  target.addEventListener(CLOUD_INVENTORY_CHANGED_EVENT, handleInvalidate);
  target.addEventListener(denSessionUpdatedEvent, handleInvalidate);
  target.addEventListener(denSettingsChangedEvent, handleSettingsChanged);

  const entry: ListenerEntry = {
    count: 1,
    stop: () => {
      target.removeEventListener("storage", handleStorageChanged);
      target.removeEventListener("focus", handleStorageChanged);
      target.removeEventListener(CLOUD_INVENTORY_CHANGED_EVENT, handleInvalidate);
      target.removeEventListener(denSessionUpdatedEvent, handleInvalidate);
      target.removeEventListener(denSettingsChangedEvent, handleSettingsChanged);
    },
  };
  byKey.set(keyId, entry);

  return releaseEntry(entry);
}

const CONSTANT_SNAPSHOT = 0;
const getConstantSnapshot = () => CONSTANT_SNAPSHOT;

export function useOrgFeatureInvalidation(queryKey: readonly string[]): void {
  const queryClient = useQueryClient();
  const keyId = queryKey.join("\u0000");
  const subscribe = useCallback(
    () => subscribeOrgFeatureInvalidation(queryClient, keyId ? keyId.split("\u0000") : []),
    [queryClient, keyId],
  );
  useSyncExternalStore(subscribe, getConstantSnapshot, getConstantSnapshot);
}
