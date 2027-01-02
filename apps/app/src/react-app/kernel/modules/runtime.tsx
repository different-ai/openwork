import { createExtensionHolds, useExtensionHolds } from "./extension-holds";
import { createContext, use, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { moduleRun, moduleView, type ModuleView } from "@openwork/types/modules";
import { z } from "zod";

import { createDenClient, DenApiError, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { confirmedGrant, freshGrant, subscribeModuleSession, useDevelopmentGrant } from "./activation";
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent";
import { ORG_FEATURE_STALE_MS, orgFeatureRefetchInterval, useOrgFeatureInvalidation } from "@/react-app/infra/org-feature-polling";
import { getVerifiedDenIdentity, useDenAuth } from "../den-auth-context";
import { ModuleReview } from "./review";
import { extensionSession, type ExtensionConnection } from "./installed-extensions";

type Layout = "grid" | "list";
type Runtime = {
  enabled: boolean;
  current: () => boolean;
  modules: ModuleView[];
  previews?: ReadonlyMap<string, number>;
  grant?: string | null;
  extensions?: { connection: ExtensionConnection; scope: string; current: () => boolean };
  revision: number;
  run: (moduleId: string, action: string, text?: string) => Promise<string>;
  layout: Layout | null;
  setLayout: (layout: Layout, moduleId: string) => void;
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
const emptyRuntime: Runtime = { enabled: false, current: () => false, modules: [], revision: 0, layout: null, setLayout: () => {}, run: async () => { throw unavailable(); } };
export const ModulesContext = createContext(emptyRuntime);
const FEATURE_QUERY = ["den", "module-member-access"] as const;
const MODULES_PATH = "/v1/org/modules";
const REVISION_POLL_MS = 10_000;
const REVISION_TTL_MS = 25_000;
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
  const development = useDevelopmentGrant(auth);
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
    const holds = createExtensionHolds();
    return { featureKey, client, organizationId: activeOrgId, principal, isCurrent, holds, extensions: extensionSession(client, activeOrgId, principal, holds) };
  }, [verified, principal, baseUrl, apiBaseUrl, authToken, activeOrgId]);
  const sessionCurrent = useSyncExternalStore(subscribeModuleSession, () => scope?.isCurrent() === true, () => false);
  useOrgFeatureInvalidation(FEATURE_QUERY);
  const held = useExtensionHolds(scope?.holds);
  const access = useQuery({
    refetchIntervalInBackground: held,
    queryKey: scope?.featureKey ?? FEATURE_QUERY,
    enabled: sessionCurrent,
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent()) throw unavailable();
      const org = await scope.client.readOrganization({ organizationId: scope.organizationId, representation: "settings", signal })
        .catch(error => {
          if (error instanceof DenApiError && [401, 403, 404].includes(error.status)) return null;
          throw error;
        });
      signal.throwIfAborted();
      if (!scope.isCurrent()) throw unavailable();
      if (org?.currentMember.userId !== scope.principal || org.features.openworkModules !== true) return null;
      const memberId = org.currentMember.id;
      const reviewScope = JSON.stringify([scope.client.baseUrls, org.deploymentCapabilities.deployment, scope.organizationId, scope.principal, memberId]);
      return { memberId, reviewScope };
    },
    staleTime: ORG_FEATURE_STALE_MS,
    refetchInterval: query => query.state.data ? ORG_FEATURE_STALE_MS / 2 : orgFeatureRefetchInterval(query),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const member = sessionCurrent && access.isSuccess && !access.isStale && !access.isPaused ? access.data : null;
  const reviewScope = member?.reviewScope;
  const grant = useMemo(() => {
    if (!scope || !member) return null;
    const queryKey = ["den", "modules", ++nextVisit];
    const isCurrent = () => {
      const state = cache.getQueryState<typeof member | null>(scope.featureKey);
      return scope.isCurrent() && freshGrant(state, ORG_FEATURE_STALE_MS) && state?.data === member;
    };
    return { scope, queryKey, isCurrent };
  }, [cache, scope, member]);
  const known = sessionCurrent ? access.data : null;
  const extensionMember = known?.memberId;
  const extensionScope = known?.reviewScope;
  const extensions = useMemo(() => {
    if (!scope || !extensionMember || !extensionScope) return undefined;
    const current = () => {
      const state = cache.getQueryState<typeof known>(scope.featureKey);
      return scope.isCurrent() && confirmedGrant(state, ORG_FEATURE_STALE_MS) && state?.data?.reviewScope === extensionScope;
    };
    return { connection: scope.extensions(extensionMember), scope: extensionScope, current };
  }, [cache, scope, extensionMember, extensionScope]);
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
    staleTime: REVISION_TTL_MS,
    refetchInterval: REVISION_POLL_MS,
    retry: false,
  });
  const snapshot = grant && discovery.isSuccess && !discovery.isStale && !discovery.isPaused ? discovery.data : null;
  const revision = snapshot?.revision;
  const epoch = useMemo(() => {
    if (!grant || revision === undefined) return null;
    const isCurrent = () => {
      const state = cache.getQueryState<Snapshot | null>(grant.queryKey);
      return grant.isCurrent() && freshGrant(state, REVISION_TTL_MS) && state?.data?.revision === revision;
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
    const unsubscribeModuleSession = subscribeModuleSession(cancelIfRevoked);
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
        await cache.refetchQueries({ queryKey: featureKey, exact: true }, { throwOnError: true });
        check();
        await cache.refetchQueries({ queryKey: epoch.grant.queryKey, exact: true }, { throwOnError: true });
        check();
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
      unsubscribeModuleSession();
    }
  }, [approved, cache, epoch, review]);

  const [layout, setLayoutChoice] = useState<{ epoch: typeof epoch; moduleId: string; value: Layout } | null>(null);
  const setLayout = useCallback((value: Layout, moduleId: string) => {
    if (!epoch?.isCurrent() || currentEpoch.current !== epoch) return;
    const owner = approved.find(module => module.id === moduleId && module.permissions.includes("artifacts.style")
      && module.actions.some(action => action.kind === "layout" && action.layout === value));
    if (owner && decisionFor(reviewDecisions(review.read(), epoch.revision), owner) === "allowed") {
      setLayoutChoice({ epoch, moduleId: owner.id, value });
    }
  }, [approved, epoch, review]);
  const activeLayout = epoch && layout?.epoch === epoch && approved.some(module => module.id === layout.moduleId) ? layout.value : null;
  const current = useCallback(() => !!epoch && currentEpoch.current === epoch && epoch.isCurrent(), [epoch]);
  const runtime = useMemo((): Runtime => {
    if (!epoch || revision === undefined) {
      if (extensions) return { ...emptyRuntime, extensions };
      return development ? { ...emptyRuntime, enabled: true, current: development, grant: "local" } : emptyRuntime;
    }
    return {
      enabled: true, current, modules: approved, revision, run, layout: activeLayout, setLayout, grant: reviewScope, extensions,
    };
  }, [approved, revision, run, activeLayout, setLayout, reviewScope, epoch, extensions, development, current]);

  return (
    <ModulesContext.Provider value={runtime}>
      {preview(runtime.grant ?? null, pending.length > 0, children)}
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
