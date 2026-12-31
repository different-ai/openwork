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
  | { state: "verifying"; place?: string }
  | { state: "verified"; key: string; place?: string; cloudChats: () => Promise<boolean> };

export type HostedWebRuntimeMemory = {
  read: (place: string) => SettledHostedWebRuntime | null;
  write: (place: string, runtime: SettledHostedWebRuntime) => void;
};

export function createHostedWebRuntimeSource(input: {
  member: () => HostedWebMember;
  watch: (listener: () => void) => () => void;
  memory?: HostedWebRuntimeMemory;
  onStaleStart?: () => void;
}): HostedWebRuntimeSource {
  const decisions = new Map<string, SettledHostedWebRuntime>();
  const ended = new Set<string>();
  const loading = new Set<string>();
  const listeners = new Set<() => void>();
  const watching: { stop: (() => void) | null } = { stop: null };

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const remembered = (place: string | undefined) => place ? input.memory?.read(place) ?? null : null;

  const decide = (member: Extract<HostedWebMember, { state: "verified" }>, runtime: SettledHostedWebRuntime) => {
    const { key, place } = member;
    loading.delete(key);
    const started = decisions.get(key) ?? (remembered(place) === "workspace" ? "workspace" : null);
    if (place) input.memory?.write(place, runtime);
    if (!decisions.has(key)) {
      decisions.set(key, runtime);
      if (started === "workspace" && runtime === "cloud") input.onStaleStart?.();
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
        if (!decisions.has(member.key)) decide(member, "workspace");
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
      const started = remembered(member.place) === "workspace" ? "workspace" : "pending";
      if (member.state === "verifying") return started;
      return decisions.get(member.key) ?? started;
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
  const place = JSON.stringify([settings.baseUrl, organizationId]);
  if (!scope || identity?.organizationId !== organizationId) return { state: "verifying", place };
  return {
    state: "verified",
    key: JSON.stringify([settings.baseUrl, scope]),
    place,
    cloudChats: () => readVerifiedMemberOrgFeature(getReactQueryClient(), {
      client: createDenClient({ baseUrl: settings.baseUrl, token }),
      organizationId,
      memberScope: scope,
    }, "cloudChats"),
  };
}

const RECHECK_MS = 60_000;
const MEMORY_KEY = "openwork.hostedWebRuntime";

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

function readMemory(): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(MEMORY_KEY) ?? "{}");
    return stored !== null && typeof stored === "object" && !Array.isArray(stored) ? { ...stored } : {};
  } catch {
    return {};
  }
}

export const hostedWebRuntimeMemory: HostedWebRuntimeMemory = {
  read(place) {
    const runtime = readMemory()[place];
    return runtime === "cloud" || runtime === "workspace" ? runtime : null;
  },
  write(place, runtime) {
    try {
      window.localStorage.setItem(MEMORY_KEY, JSON.stringify({ ...readMemory(), [place]: runtime }));
    } catch {
      return;
    }
  },
};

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
    memory: hostedWebRuntimeMemory,
    onStaleStart: () => window.location.reload(),
  }));
}
