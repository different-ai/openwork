import { createDenClient, readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { orgFeaturesQueryKey } from "@/react-app/domains/cloud/use-org-feature";
import { cloudSessionDraftScope } from "@/react-app/domains/session/sync/draft-store";
import { ORG_FEATURE_STALE_MS } from "@/react-app/infra/org-feature-polling";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import {
  setHostedWebRuntimeSource,
  type HostedWebRuntime,
  type HostedWebRuntimeSource,
  type SettledHostedWebRuntime,
} from "@/react-app/kernel/hosted-web-runtime";

export type HostedWebMember =
  | { state: "signed-out" }
  | { state: "verifying" }
  | { state: "verified"; key: string; cloudChats: () => Promise<boolean> };

export function createHostedWebRuntimeSource(input: {
  member: () => HostedWebMember;
  watch: (listener: () => void) => () => void;
}): HostedWebRuntimeSource {
  const decisions = new Map<string, SettledHostedWebRuntime>();
  const loading = new Set<string>();
  const listeners = new Set<() => void>();
  const watching: { stop: (() => void) | null } = { stop: null };

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const decide = (key: string, runtime: SettledHostedWebRuntime) => {
    loading.delete(key);
    decisions.set(key, runtime);
    notify();
  };

  const load = () => {
    const member = input.member();
    if (member.state !== "verified" || decisions.has(member.key) || loading.has(member.key)) return;
    const { key } = member;
    loading.add(key);
    void member.cloudChats().then(
      (enabled) => decide(key, enabled ? "cloud" : "workspace"),
      () => decide(key, "workspace"),
    );
  };

  const changed = () => {
    load();
    notify();
  };

  return {
    read(): HostedWebRuntime {
      const member = input.member();
      if (member.state === "signed-out") return "workspace";
      if (member.state === "verifying") return "pending";
      return decisions.get(member.key) ?? "pending";
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!watching.stop) watching.stop = input.watch(changed);
      load();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        watching.stop?.();
        watching.stop = null;
      };
    },
  };
}

function readHostedWebMember(): HostedWebMember {
  const settings = readDenSettings();
  const token = settings.authToken?.trim() ?? "";
  const organizationId = settings.activeOrgId?.trim() ?? "";
  if (!token || !organizationId) return { state: "signed-out" };
  const identity = getVerifiedDenIdentity();
  const scope = cloudSessionDraftScope(identity);
  if (!scope || identity?.organizationId !== organizationId) return { state: "verifying" };
  return {
    state: "verified",
    key: JSON.stringify([settings.baseUrl, scope]),
    cloudChats: async () => {
      const features = await getReactQueryClient().fetchQuery({
        queryKey: orgFeaturesQueryKey(organizationId, scope),
        queryFn: () => createDenClient({ baseUrl: settings.baseUrl, token }).getOrgFeatures(organizationId),
        staleTime: ORG_FEATURE_STALE_MS,
        retry: false,
      });
      return features.cloudChats === true;
    },
  };
}

function watchHostedWebMember(listener: () => void): () => void {
  const stopIdentity = subscribeVerifiedDenIdentity(listener);
  window.addEventListener(denSettingsChangedEvent, listener);
  window.addEventListener(denSessionUpdatedEvent, listener);
  return () => {
    stopIdentity();
    window.removeEventListener(denSettingsChangedEvent, listener);
    window.removeEventListener(denSessionUpdatedEvent, listener);
  };
}

export function installHostedWebRuntimeSource() {
  setHostedWebRuntimeSource(createHostedWebRuntimeSource({ member: readHostedWebMember, watch: watchHostedWebMember }));
}
