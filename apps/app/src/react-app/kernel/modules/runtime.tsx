import { createContext, use, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { moduleRun, moduleView, type ModuleView } from "@openwork/types/modules";
import { z } from "zod";

import { createDenClient, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent";
import { ORG_FEATURE_STALE_MS, orgFeatureRefetchInterval, useOrgFeatureInvalidation } from "@/react-app/infra/org-feature-polling";
import { getVerifiedDenIdentity, useDenAuth } from "../den-auth-context";
import { ModuleReview } from "./review";

type Layout = "grid" | "list";
type Runtime = {
  enabled: boolean;
  modules: ModuleView[];
  previews?: ReadonlyMap<string, number>;
  grant?: string | null;
  revision: number;
  run: (moduleId: string, action: string, text?: string) => Promise<string>;
  layout: Layout | null;
  setLayout: (layout: Layout) => void;
};

export function moduleInstance(runtime: Runtime, id: string) {
  const generation = runtime.previews?.get(id);
  return generation === undefined ? runtime.revision : `preview:${generation}`;
}

const unavailable = () => new Error("This OpenWork module is no longer available.");
export class ModuleApprovalRequired extends Error {
  constructor() {
    super("Review the tool request in chat. If you allow it, run this action again.");
  }
}
const emptyRuntime: Runtime = { enabled: false, modules: [], revision: 0, layout: null, setLayout: () => {}, run: async () => { throw unavailable(); } };
export const ModulesContext = createContext(emptyRuntime);
const FEATURE_QUERY = ["den", "module-member-access"] as const;
const MODULES_PATH = "/v1/org/modules";
const REVISION_POLL_MS = 10_000;
const RUN_TIMEOUT_MS = 35_000;
let nextVisit = 0;
const snapshotSchema = z.strictObject({ revision: z.number().int().nonnegative(), modules: z.array(moduleView).max(32) })
  .refine(({ modules }) => new Set(modules.map(module => module.id)).size === modules.length);
const resultSchema = z.strictObject({ text: z.string() });
const reviewSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  decisions: z.array(z.tuple([z.string(), z.string(), z.enum(["allowed", "dismissed"])])).max(32),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Decisions = z.infer<typeof reviewSchema>["decisions"];

function subscribeSettings(changed: () => void) {
  const events = [denSessionUpdatedEvent, denSettingsChangedEvent, "storage", "focus"];
  for (const event of events) window.addEventListener(event, changed);
  return () => { for (const event of events) window.removeEventListener(event, changed); };
}

function createReviewStore(scopeKey: string | undefined) {
  const key = scopeKey ? `openwork.modules.review.v1:${scopeKey}` : null;
  let fallback: string | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => {
      if (!key) return "";
      if (fallback !== null) return fallback;
      try { return window.localStorage.getItem(key) ?? ""; } catch { return ""; }
    },
    write: (revision: number, decisions: Decisions) => {
      if (!key) return;
      const value = JSON.stringify({ revision, decisions });
      try { window.localStorage.setItem(key, value); fallback = null; } catch { fallback = value; }
      for (const changed of listeners) changed();
    },
    subscribe: (changed: () => void) => {
      if (!key) return () => {};
      listeners.add(changed);
      const sync = (event: StorageEvent) => {
        if (event.key !== key && event.key !== null) return;
        fallback = null;
        changed();
      };
      window.addEventListener("storage", sync);
      return () => { listeners.delete(changed); window.removeEventListener("storage", sync); };
    },
  };
}

function reviewDecisions(raw: string, revision: number): Decisions {
  try {
    const parsed = reviewSchema.safeParse(JSON.parse(raw));
    if (parsed.success && parsed.data.revision === revision) return parsed.data.decisions;
  } catch { return []; }
  return [];
}

function decisionFor(decisions: Decisions, module: ModuleView) {
  return decisions.find(([id, version]) => id === module.id && version === module.version)?.[2];
}

export function ModuleProvider({ children, enabled, preview }: {
  children: ReactNode; enabled: boolean; preview: (scope: string | null, pendingReview: boolean, content: ReactNode) => ReactNode;
}) {
  const auth = useDenAuth();
  const cache = useQueryClient();
  const { baseUrl, apiBaseUrl, authToken, activeOrgId } = readDenSettings();
  const principal = auth.verifiedIdentity?.principalId;
  const verified = enabled && auth.status === "signed_in" && principal === auth.user?.id && auth.verifiedIdentity?.organizationId === activeOrgId;
  const scope = useMemo(() => {
    if (!verified || !principal || !authToken || !activeOrgId) return null;
    const settings = { baseUrl, apiBaseUrl, authToken, activeOrgId };
    const client = createDenClient({ baseUrl, apiBaseUrl, token: authToken });
    const featureKey = [...FEATURE_QUERY, ++nextVisit];
    const isCurrent = () => {
      const identity = getVerifiedDenIdentity();
      return identity?.principalId === principal && identity.organizationId === activeOrgId
        && !readOrgSelectionPending().pending && isDenSessionSnapshotCurrent(settings);
    };
    return { featureKey, client, organizationId: activeOrgId, principal, isCurrent };
  }, [verified, principal, baseUrl, apiBaseUrl, authToken, activeOrgId]);
  const sessionCurrent = useSyncExternalStore(subscribeSettings, () => scope?.isCurrent() === true, () => false);
  useOrgFeatureInvalidation(FEATURE_QUERY);
  const access = useQuery({
    queryKey: scope?.featureKey ?? FEATURE_QUERY,
    enabled: sessionCurrent,
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent()) throw unavailable();
      const org = await scope.client.readOrganization({ organizationId: scope.organizationId, representation: "settings", signal });
      signal.throwIfAborted();
      if (!scope.isCurrent() || org.currentMember.userId !== scope.principal) throw unavailable();
      if (org.features.openworkModules !== true) return null;
      return JSON.stringify([scope.client.baseUrls, org.deploymentCapabilities.deployment, scope.organizationId, scope.principal, org.currentMember.id]);
    },
    staleTime: ORG_FEATURE_STALE_MS,
    refetchInterval: orgFeatureRefetchInterval,
    retry: false,
  });
  const reviewScope = sessionCurrent && access.isSuccess ? access.data ?? undefined : undefined;
  const grant = useMemo(() => {
    if (!scope || !reviewScope) return null;
    const queryKey = ["den", "modules", ++nextVisit];
    const isCurrent = () => {
      const state = cache.getQueryState<string | null>(scope.featureKey);
      return scope.isCurrent() && state?.status === "success" && state.data === reviewScope;
    };
    return { scope, queryKey, isCurrent };
  }, [cache, scope, reviewScope]);
  const discovery = useQuery({
    queryKey: grant?.queryKey ?? ["den", "modules"],
    enabled: grant !== null,
    queryFn: async ({ signal }) => {
      if (!grant?.isCurrent()) throw unavailable();
      const { client, organizationId } = grant.scope;
      const response = await client.requestOrganization(organizationId, MODULES_PATH, { signal });
      if (!response.ok) throw unavailable();
      const next = snapshotSchema.safeParse(await response.json());
      signal.throwIfAborted();
      if (!next.success || !grant.isCurrent()) throw unavailable();
      return next.data;
    },
    refetchOnWindowFocus: "always",
    refetchInterval: REVISION_POLL_MS,
    retry: false,
  });
  const snapshot = grant && discovery.isSuccess ? discovery.data : null;
  const revision = snapshot?.revision;
  const epoch = useMemo(() => {
    if (!grant || revision === undefined) return null;
    const isCurrent = () => {
      const state = cache.getQueryState<Snapshot | null>(grant.queryKey);
      return grant.isCurrent() && state?.status === "success" && state.data?.revision === revision;
    };
    return { grant, revision, isCurrent };
  }, [cache, grant, revision]);
  const review = useMemo(() => createReviewStore(reviewScope), [reviewScope]);
  const raw = useSyncExternalStore(review.subscribe, review.read, () => "");
  const decisions = useMemo(() => revision === undefined ? [] : reviewDecisions(raw, revision), [raw, revision]);
  const approved = useMemo(() => snapshot?.modules.filter(module => decisionFor(decisions, module) === "allowed") ?? [], [snapshot, decisions]);
  const pending = useMemo(() => snapshot?.modules.filter(module => !decisionFor(decisions, module)) ?? [], [snapshot, decisions]);
  const currentEpoch = useRef(epoch);
  currentEpoch.current = epoch;

  const decide = (id: string, decision: "allowed" | "dismissed") => {
    if (!epoch?.isCurrent() || currentEpoch.current !== epoch) return;
    const module = snapshot?.modules.find(item => item.id === id);
    if (!module) return;
    const existing = reviewDecisions(review.read(), epoch.revision);
    if (decisionFor(existing, module)) return;
    review.write(epoch.revision, [...existing.filter(([moduleId]) => moduleId !== id), [module.id, module.version, decision]]);
  };

  const run = useCallback(async (moduleId: string, action: string, text?: string) => {
    const module = approved.find(item => item.id === moduleId && item.hosting !== "client");
    const installed = module?.actions.find(item => item.id === action && item.kind === "run");
    if (!epoch || currentEpoch.current !== epoch || !module || !installed) throw unavailable();
    if ((text === undefined) !== ((installed.input ?? "none") === "none")) throw new Error("The module action input is invalid.");
    const controller = new AbortController();
    const signal = controller.signal;
    const check = () => {
      if (signal.aborted || currentEpoch.current !== epoch || !epoch.isCurrent() || decisionFor(reviewDecisions(review.read(), epoch.revision), module) !== "allowed") throw unavailable();
    };
    check();
    const input = moduleRun.safeParse({ revision: epoch.revision, moduleId, action, text });
    if (!input.success) throw new Error("The module action input is invalid.");
    const { client, organizationId, featureKey } = epoch.grant.scope;
    const cancelIfRevoked = () => { try { check(); } catch { controller.abort(); } };
    const unsubscribeCache = cache.getQueryCache().subscribe(cancelIfRevoked);
    const unsubscribeReview = review.subscribe(cancelIfRevoked);
    const unsubscribeSettings = subscribeSettings(cancelIfRevoked);
    try {
      const response = await client.requestOrganization(organizationId, `${MODULES_PATH}/run`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.data), signal,
      }, RUN_TIMEOUT_MS);
      check();
      if (response.status === 428) {
        void cache.invalidateQueries({ predicate: query => query.queryKey[1] === "tool-approvals" && query.queryKey[2] === organizationId });
        throw new ModuleApprovalRequired();
      }
      if (response.status === 403 && (await response.json().catch(() => null))?.error === "module_unavailable") {
        await cache.invalidateQueries({ queryKey: featureKey, exact: true });
        check();
        await cache.invalidateQueries({ queryKey: epoch.grant.queryKey, exact: true });
        throw unavailable();
      }
      if ([401, 403, 404, 409].includes(response.status)) {
        cache.setQueryData(epoch.grant.queryKey, null);
        void cache.invalidateQueries({ queryKey: epoch.grant.queryKey, exact: true });
        if (response.status !== 409) void cache.invalidateQueries({ queryKey: featureKey, exact: true });
        throw unavailable();
      }
      if (!response.ok) throw new Error();
      const result = resultSchema.parse(await response.json());
      check();
      return result.text;
    } catch (error) {
      check();
      if (error instanceof ModuleApprovalRequired) throw error;
      throw new Error("The OpenWork module could not finish the action.");
    } finally {
      unsubscribeCache();
      unsubscribeReview();
      unsubscribeSettings();
    }
  }, [approved, cache, epoch, review]);

  const [layout, setLayoutChoice] = useState<{ epoch: typeof epoch; moduleId: string; value: Layout } | null>(null);
  const setLayout = useCallback((value: Layout) => {
    if (!epoch?.isCurrent() || currentEpoch.current !== epoch) return;
    const owner = approved.find(module => module.permissions.includes("artifacts.style")
      && module.actions.some(action => action.kind === "layout" && action.layout === value));
    if (owner && decisionFor(reviewDecisions(review.read(), epoch.revision), owner) === "allowed") {
      setLayoutChoice({ epoch, moduleId: owner.id, value });
    }
  }, [approved, epoch, review]);
  const activeLayout = epoch && layout?.epoch === epoch && approved.some(module => module.id === layout.moduleId) ? layout.value : null;
  const runtime = useMemo(() => revision === undefined ? emptyRuntime : {
    enabled: true, modules: approved, revision, run, layout: activeLayout, setLayout, grant: reviewScope,
  }, [approved, revision, run, activeLayout, setLayout, reviewScope]);

  return (
    <ModulesContext.Provider value={runtime}>
      {preview(epoch ? reviewScope ?? null : null, pending.length > 0, children)}
      {epoch && pending.length > 0 ? (
        <ModuleReview key={`${epoch.grant.queryKey[2]}:${epoch.revision}`} modules={pending}
          onAllow={id => decide(id, "allowed")} onDismiss={id => decide(id, "dismissed")} />
      ) : null}
    </ModulesContext.Provider>
  );
}

export function useModules() {
  return use(ModulesContext);
}
