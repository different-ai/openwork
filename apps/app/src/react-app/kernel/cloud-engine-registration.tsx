import { useSessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { useSyncExternalStore } from "react";
import { cloudEngineBaseUrl, cloudEngineFetchFor, cloudEngineScope, registerCloudEngine } from "./cloud-engine";
import { createDenClient, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity, useDenAuth, type VerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";

type CloudEngine = { baseUrl: string; token: string; orgId: string; scope: string };
type ActiveEngine = {
  engine: CloudEngine;
  identity: VerifiedDenIdentity;
  fetch: typeof fetch;
  isCurrent: () => boolean;
  dispose: () => void;
};

const listeners = new Set<() => void>();
let active: ActiveEngine | null = null;

function subscribeCloudEngine(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setActiveEngine(next: ActiveEngine | null) {
  if (active === next) return;
  if (active) {
    active.dispose();
    useSessionManagementStore.getState().replaceWorkspaceGroups(active.engine.scope, { groups: [], assignments: {} });
  }
  active = next;
  for (const listener of listeners) listener();
}

function readActiveEngine() {
  return active?.isCurrent() && cloudEngineFetchFor(active.engine.baseUrl) === active.fetch ? active : null;
}

const emptySnapshot = () => null;

function subscribeRegistration() {
  if (typeof window === "undefined") return () => undefined;
  let lastIdentity: VerifiedDenIdentity | null = null;

  const sync = () => {
    const identity = getVerifiedDenIdentity();
    if (lastIdentity === identity) {
      if (!readActiveEngine()) setActiveEngine(null);
      return;
    }
    lastIdentity = identity;
    setActiveEngine(null);
    if (!identity?.principalId) return;

    const account = readDenSettings();
    const orgId = account.activeOrgId?.trim();
    const token = account.authToken?.trim();
    if (!token || !orgId || orgId !== identity.organizationId) return;

    const baseUrl = cloudEngineBaseUrl(account);
    const engine = { baseUrl, token, orgId, scope: cloudEngineScope(orgId) };
    const isCurrent = () => getVerifiedDenIdentity() === identity && isDenSessionSnapshotCurrent(account);
    if (!isCurrent()) return;
    const den = createDenClient({ baseUrl: account.baseUrl, apiBaseUrl: account.apiBaseUrl, token });
    const dispose = registerCloudEngine({ ...engine, isCurrent, den });
    const fetch = cloudEngineFetchFor(baseUrl);
    if (fetch) setActiveEngine({ engine, identity, fetch, isCurrent, dispose });
    else dispose();
  };

  const unsubscribeIdentity = subscribeVerifiedDenIdentity(sync);
  window.addEventListener(denSettingsChangedEvent, sync);
  window.addEventListener(denSessionUpdatedEvent, sync);
  window.addEventListener("storage", sync);
  sync();
  return () => {
    unsubscribeIdentity();
    window.removeEventListener(denSettingsChangedEvent, sync);
    window.removeEventListener(denSessionUpdatedEvent, sync);
    window.removeEventListener("storage", sync);
    setActiveEngine(null);
  };
}

export function CloudEngineRegistration() {
  useSyncExternalStore(subscribeRegistration, emptySnapshot, emptySnapshot);
  return null;
}

export function useCloudEngine(): CloudEngine | null {
  const { isSignedIn, verifiedIdentity } = useDenAuth();
  const registered = useSyncExternalStore(subscribeCloudEngine, readActiveEngine, emptySnapshot);
  return isSignedIn && registered && verifiedIdentity?.principalId === registered.identity.principalId
    && verifiedIdentity.organizationId === registered.identity.organizationId ? registered.engine : null;
}
