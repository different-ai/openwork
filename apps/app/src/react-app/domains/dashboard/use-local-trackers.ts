import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { readDenSettings } from "@/app/lib/den";
import { getVerifiedDenIdentity, useDenAuth } from "@/react-app/kernel/den-auth-context";
import { AnswerTableAction } from "@/components/chat/message-list-provider";
import { useDashboardDeploymentAvailability } from "./dashboard-availability";
import { deleteLocalTracker, parseLocalTrackers, saveLocalTracker, trackerStorageKey, type TrackerTable } from "./local-trackers";

const changedEvent = "openwork:local-trackers-changed";
const unavailable = Symbol("local trackers unavailable");
const empty: ReturnType<typeof parseLocalTrackers> = [];

export function useLocalTrackerScope(workspaceId?: string) {
  const auth = useDenAuth();
  const dashboard = useDashboardDeploymentAvailability();
  const trackingEnabled = useContext(AnswerTableAction) !== null;
  if (!trackingEnabled || !dashboard.enabled || !auth.isSignedIn) return null;
  return trackerStorageKey({ ...readDenSettings(), identity: auth.verifiedIdentity, workspaceId });
}

export function useLocalTrackers(key: string | null) {
  const subscribe = useCallback((notify: () => void) => {
    if (!key) return () => {};
    const sync = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === key) notify();
    };
    const syncStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify();
    };
    window.addEventListener(changedEvent, sync);
    window.addEventListener("storage", syncStorage);
    return () => {
      window.removeEventListener(changedEvent, sync);
      window.removeEventListener("storage", syncStorage);
    };
  }, [key]);
  const snapshot = useCallback(() => {
    if (!key) return null;
    try { return window.localStorage.getItem(key); } catch { return unavailable; }
  }, [key]);
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => {
    if (raw === unavailable) return { trackers: empty, failed: true };
    try { return { trackers: raw === null ? empty : parseLocalTrackers(raw), failed: false }; }
    catch { return { trackers: empty, failed: true }; }
  }, [raw]);
}

function checkedKey(key: string, workspaceId: string) {
  const settings = readDenSettings();
  if (!settings.authToken || key !== trackerStorageKey({ ...settings, identity: getVerifiedDenIdentity(), workspaceId })) {
    throw new Error("This workspace is no longer active.");
  }
  return key;
}

export function storeTracker(key: string, workspaceId: string, origin: string, table: TrackerTable) {
  const tracker = saveLocalTracker(window.localStorage, checkedKey(key, workspaceId), origin, table, crypto.randomUUID());
  window.dispatchEvent(new CustomEvent(changedEvent, { detail: key }));
  return tracker;
}

export function removeTracker(key: string, workspaceId: string, id: string) {
  deleteLocalTracker(window.localStorage, checkedKey(key, workspaceId), id);
  window.dispatchEvent(new CustomEvent(changedEvent, { detail: key }));
}
