import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { z } from "zod";
import { isCloudManagedProviderKey } from "./cloud-provider-config";

export type ProviderCredentialHealth = "unverified" | "verified" | "rejected";

const entrySchema = z.object({
  status: z.enum(["verified", "rejected"]),
  revision: z.number(),
  observedAt: z.number().default(0),
});
const persistedSchema = z.object({
  entries: z.record(z.string(), entrySchema),
  revisions: z.record(z.string(), z.number()),
  configurations: z.record(z.string(), z.string()).default({}),
  workspaceScopes: z.record(z.string(), z.string()).default({}),
});

export function credentialHealthKey(workspaceId: string, providerId: string): string {
  return JSON.stringify([workspaceId, providerId]);
}

export function providerCredentialScope(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return "device";
    return url.origin + url.pathname.split(/\/workspace\//)[0].replace(/\/opencode2?\/?$/, "");
  } catch { return "unresolved"; }
}

type ModelDenial = {
  modelId: string;
  observedAt: number;
  kind: "provider-access-denied" | "provider-payment-required" | "model-unavailable";
};
const warningDuration = 5 * 60_000;
type ProviderRejection = ModelDenial | z.infer<typeof entrySchema>;

type CredentialHealthState = {
  modelDenials: Record<string, ModelDenial[]>;
  denyModel: (workspaceId: string, providerId: string, modelId: string, startedAt: number, kind?: ModelDenial["kind"]) => void;
  entries: Record<string, z.infer<typeof entrySchema>>;
  revisions: Record<string, number>;
  configurations: Record<string, string>;
  workspaceScopes: Record<string, string>;
  bindWorkspace: (workspaceId: string, scope: string) => void;
  configure: (workspaceId: string, providerId: string, version: string) => void;
  changed: (workspaceId: string, providerId: string, status?: "verified" | "rejected") => void;
  observe: (workspaceId: string, providerId: string, status: "verified" | "rejected", startedAt: number, observedAt?: number, modelId?: string | null) => void;
};

export const useProviderCredentialHealth = create<CredentialHealthState>()(persist((set) => ({
  modelDenials: {},
  entries: {},
  revisions: {},
  configurations: {},
  workspaceScopes: {},
  bindWorkspace: (workspaceId, scope) => set((state) => {
    const previous = state.workspaceScopes[workspaceId];
    if (previous === scope) return state;
    const modelDenials = { ...state.modelDenials };
    const entries = { ...state.entries };
    const revisions = { ...state.revisions };
    if (previous !== undefined) {
      const prefix = JSON.stringify([workspaceId]).slice(0, -1) + ",";
      for (const key of Object.keys({ ...entries, ...modelDenials })) if (key.startsWith(prefix)) {
        delete entries[key];
        delete modelDenials[key];
        revisions[key] = Date.now();
      }
    }
    return { modelDenials, entries, revisions, workspaceScopes: { ...state.workspaceScopes, [workspaceId]: scope } };
  }),
  configure: (workspaceId, providerId, version) => {
    const key = credentialHealthKey(workspaceId, providerId);
    const previous = useProviderCredentialHealth.getState().configurations[key];
    if (previous !== undefined && previous !== version) useProviderCredentialHealth.getState().changed(workspaceId, providerId);
    set((state) => ({ configurations: { ...state.configurations, [key]: version } }));
  },
  changed: (workspaceId, providerId, status) => set((state) => {
    const modelDenials = { ...state.modelDenials };
    const entries = { ...state.entries };
    const revisions = { ...state.revisions };
    const scope = state.workspaceScopes[workspaceId];
    const workspaces = scope === undefined ? [workspaceId] : [workspaceId, ...Object.keys(state.workspaceScopes).filter((id) => state.workspaceScopes[id] === scope)];
    for (const id of workspaces) {
      const key = credentialHealthKey(id, providerId);
      delete entries[key];
      delete modelDenials[key];
      revisions[key] = Date.now();
      if (status && id === workspaceId) entries[key] = { status, revision: revisions[key], observedAt: revisions[key] };
    }
    return { modelDenials, entries, revisions };
  }),
  denyModel: (workspaceId, providerId, modelId, startedAt, kind = "provider-access-denied") => set((state) => {
    const key = credentialHealthKey(workspaceId, providerId);
    if ((state.revisions[key] ?? 0) >= startedAt) return state;
    const observedAt = Date.now();
    const others = (state.modelDenials[key] ?? []).filter(item =>
      item.modelId !== modelId && observedAt - item.observedAt < warningDuration
    );
    return { modelDenials: { ...state.modelDenials, [key]: [...others, { modelId, observedAt, kind }] } };
  }),
  observe: (workspaceId, providerId, status, startedAt, observedAt = Date.now(), modelId) => set((state) => {
    const key = credentialHealthKey(workspaceId, providerId);
    const revision = state.revisions[key] ?? 0;
    if (revision >= startedAt) return state;
    let modelDenials = state.modelDenials;
    const denials = modelDenials[key];
    if (status === "verified" && denials && modelId) {
      const remaining = denials.filter(item => item.modelId !== modelId || observedAt < item.observedAt);
      if (remaining.length !== denials.length) modelDenials = { ...modelDenials, [key]: remaining };
    }
    const current = state.entries[key];
    if (current && (current.observedAt > observedAt || (current.observedAt === observedAt && current.status === status))) {
      return modelDenials === state.modelDenials ? state : { modelDenials };
    }
    return { modelDenials, entries: { ...state.entries, [key]: { status, revision, observedAt } } };
  }),
}), {
  name: "openwork.provider-credential-health.v1",
  storage: createJSONStorage(() => ({
    getItem: (key) => {
      try { return typeof localStorage === "undefined" ? null : localStorage.getItem(key); } catch { return null; }
    },
    setItem: (key, value) => {
      try { if (typeof localStorage !== "undefined") localStorage.setItem(key, value); } catch {}
    },
    removeItem: (key) => {
      try { if (typeof localStorage !== "undefined") localStorage.removeItem(key); } catch {}
    },
  })),
  partialize: ({ entries, revisions, configurations, workspaceScopes }) => ({ entries, revisions, configurations, workspaceScopes }),
  merge: (persisted, current) => {
    const parsed = persistedSchema.safeParse(persisted);
    return parsed.success ? { ...current, ...parsed.data } : current;
  },
}));

export function recentProviderRejection(workspaceId: string, providerId: string, modelId: string): ProviderRejection | undefined {
  if (isCloudManagedProviderKey(providerId)) return;
  const key = credentialHealthKey(workspaceId, providerId);
  const { entries, modelDenials } = useProviderCredentialHealth.getState();
  const entry = entries[key];
  const now = Date.now();
  const recent = (at: number) => at > 0 && at <= now && now - at < warningDuration;
  if (entry?.status === "rejected" && recent(entry.observedAt)) return entry;
  return modelDenials[key]?.find(item => item.modelId === modelId && recent(item.observedAt));
}
