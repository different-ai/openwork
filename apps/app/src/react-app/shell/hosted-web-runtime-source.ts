import { createDenClient, readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readVerifiedMemberOrgFeature } from "@/react-app/domains/cloud/use-org-feature";
import { cloudSessionDraftScope } from "@/react-app/domains/session/sync/draft-store";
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
  const ended = new Set<string>();
  const failed = new Set<string>();
  const loading = new Set<string>();
  const listeners = new Set<() => void>();
  const watching: { stop: (() => void) | null } = { stop: null };

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const decide = (member: Extract<HostedWebMember, { state: "verified" }>, runtime: SettledHostedWebRuntime) => {
    const { key } = member;
    loading.delete(key);
    failed.delete(key);
    if (!decisions.has(key)) {
      decisions.set(key, runtime);
    } else if (decisions.get(key) === "cloud" && runtime === "workspace") {
      ended.add(key);
    }
    notify();
  };

  const load = () => {
    const member = input.member();
    if (member.state !== "verified" || loading.has(member.key) || ended.has(member.key)) return;
    loading.add(member.key);
    void member.cloudChats().then(
      (enabled) => decide(member, enabled ? "cloud" : "workspace"),
      () => {
        loading.delete(member.key);
        if (decisions.has(member.key)) return;
        failed.add(member.key);
        notify();
      },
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
    failed() {
      const member = input.member();
      return member.state === "verified" && failed.has(member.key);
    },
    retry() {
      const member = input.member();
      if (member.state === "verified") failed.delete(member.key);
      changed();
    },
    ended() {
      const member = input.member();
      return member.state === "verified" && ended.has(member.key);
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
    cloudChats: () => readVerifiedMemberOrgFeature(getReactQueryClient(), {
      client: createDenClient({ baseUrl: settings.baseUrl, token }),
      organizationId,
      memberScope: scope,
    }, "cloudChats"),
  };
}

const RECHECK_MS = 60_000;

function watchHostedWebMember(listener: () => void): () => void {
  const stopIdentity = subscribeVerifiedDenIdentity(listener);
  const recheck = window.setInterval(listener, RECHECK_MS);
  window.addEventListener(denSettingsChangedEvent, listener);
  window.addEventListener(denSessionUpdatedEvent, listener);
  window.addEventListener("focus", listener);
  return () => {
    stopIdentity();
    window.clearInterval(recheck);
    window.removeEventListener(denSettingsChangedEvent, listener);
    window.removeEventListener(denSessionUpdatedEvent, listener);
    window.removeEventListener("focus", listener);
  };
}

export function isOriginalWebChat(url: URL) {
  return /^\/session\/ses_[a-zA-Z0-9]{1,236}$/.test(url.pathname) && url.searchParams.get("originalWebChat") === "1";
}

export function installHostedWebRuntimeSource() {
  if (isOriginalWebChat(new URL(window.location.href))) {
    setHostedWebRuntimeSource(null);
    return;
  }
  setHostedWebRuntimeSource(createHostedWebRuntimeSource({
    member: readHostedWebMember,
    watch: watchHostedWebMember,
  }));
}
