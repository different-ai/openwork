import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { z } from "zod";
import { compose, diff, propose, type ClientApp, type Release } from "@openwork/ui/modules";
import { t } from "@/i18n";
import { readDenSettings } from "@/app/lib/den";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { SourceButton, SourceContext, SourceProblem, type SourceUI } from "@/react-app/kernel/modules/composition";
import { compositionStore, recordingStore } from "@/react-app/kernel/modules/composition-store";
import { CompositionReview, type Draft } from "@/react-app/kernel/modules/composition-review";
import { withRegistry } from "@/react-app/kernel/modules/manifest-ui";
import { moduleInstance, useModules } from "@/react-app/kernel/modules/runtime";
import { inspectPresentation } from "@/react-app/kernel/modules/presentation";
import { availableServices, bindServices } from "@/react-app/kernel/modules/services";
import { toast } from "@/components/ui/sonner";
import { workspaceSessionRoute } from "../workspace-routes";
import { useControlActions, type OpenworkControlAction } from "./control-provider";

const change = z.strictObject({
  revision: z.string(),
  edit: z.union([
    z.strictObject({ feature: z.string(), enabled: z.boolean() }),
    z.strictObject({ target: z.string(), owner: z.string().nullable() }),
    z.strictObject({ restore: z.literal(true) }),
  ]),
});
const digest = z.string().optional().parse(import.meta.env.OPENWORK_UI_DIGEST);
const org = z.string().optional().parse(import.meta.env.OPENWORK_UI_ORGANIZATION);
const noop = () => () => {};
const empty = () => "";
function allowed(scope: string | null) {
  if (!scope || !org || !digest) return false;
  const identity = getVerifiedDenIdentity();
  if (scope === "local") return org === "local" && !identity && !readDenSettings().authToken;
  const [, , organization, principal] = JSON.parse(scope);
  return identity?.organizationId === org && org === organization && identity.principalId === principal;
}
const identityOf = ({ id, version, name }: ClientApp) => ({ id, version, name });

export function CompositionProvider({ scope, workspace, reviewing, children }: {
  scope: string | null; workspace?: string | null; reviewing: boolean; children: ReactNode;
}) {
  const registry = useModules();
  const registryKey = JSON.stringify([registry.revision, registry.layout, registry.modules.map(item => [item.id, moduleInstance(registry, item.id)])]);
  const navigate = useNavigate();
  const location = useLocation();
  const enabled = !!workspace && allowed(scope);
  const imported = useQuery({
    queryKey: ["reviewed-ui", digest], enabled, retry: false, staleTime: Infinity,
    queryFn: async (): Promise<Release> => {
      const { default: load } = await import("@/react-app/kernel/modules/reviewed");
      const release = await load?.();
      if (!release || !digest || release.organizationId !== org || !release.apps.length) throw new Error("The reviewed app is unavailable.");
      return { ...release, digest };
    },
  });
  const release = enabled ? imported.data : undefined;
  const catalog = useQuery({
    queryKey: ["reviewed-ui-services", digest, scope, workspace], enabled: !!release,
    queryFn: ({ signal }) => {
      if (!release) throw new Error("No approved app is installed.");
      return availableServices(release.digest, AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
    }, retry: false, staleTime: 10_000,
  });
  const installed = catalog.isSuccess ? catalog.data.provider : null;
  const store = useMemo(() => release && scope && workspace
    ? compositionStore(release, scope, workspace, window.localStorage) : null, [release, scope, workspace]);
  const raw = useSyncExternalStore(store?.subscribe ?? noop, store?.read ?? empty, empty);
  const saved = useMemo(() => store?.decode(raw), [store, raw]);
  const app = saved?.app;
  const voice = useMemo(recordingStore, [store, app]);
  const recording = useSyncExternalStore(voice.subscribe, voice.read, () => false);
  const visit = useMemo(() => crypto.randomUUID(), [voice]);
  const activePage = location.pathname.includes("/modules/") ? location.pathname : undefined;
  const available = catalog.isSuccess ? catalog.data.services : undefined;
  const revision = useMemo(() => crypto.randomUUID(), [visit, recording, raw, location.key, available, registryKey]);
  const active = useRef(visit);
  active.current = visit;
  const current = useCallback(() => !!store && active.current === visit && !voice.signal().aborted
    && store.decode(store.read()).app === app && allowed(scope), [scope, store, visit, app, voice]);
  const services = useMemo(() => digest && store ? bindServices(digest, current, voice.signal) : null, [store, current, voice]);
  const resolved = useMemo(() => saved && workspace ? compose(saved.app, {
    workspaceId: workspace, app: identityOf(saved.app), recording, services: available, activePage, newSessionLabel: t("session.new_task"),
  }, saved.edits) : null, [saved, recording, workspace, available, activePage]);
  const [pending, setPending] = useState<Draft | null>(null);
  const draft = pending?.revision === revision ? pending : null;
  const locked = recording || reviewing;
  function ready() {
    if (!current() || store?.read() !== raw || voice.read() || reviewing) throw new Error("Stop recording or finish the current review first.");
  }
  function save(input: Parameters<NonNullable<typeof store>["save"]>[1]) {
    try {
      ready();
      if (!store || !workspace) throw new Error("Open a workspace first.");
      store.save(raw, input);
      setPending(null);
      if (input.app && activePage) navigate(workspaceSessionRoute(workspace), { replace: true });
    } catch (error) { toast.error(error instanceof Error ? error.message : "Review the current app first."); }
  }
  const provider = saved?.provider;
  const ui: SourceUI | null = release && saved && resolved && services && workspace ? {
    instance: visit, resolved, apps: release.apps.map(identityOf), app: saved.app, revision, locked, current, report: voice.report,
    review: catalog.isLoading ? undefined : () => { if (current() && !locked) setPending({ revision, edits: saved.edits, provider: saved.provider }); },
    select: id => {
      const app = release.apps.find(candidate => candidate.id === id);
      if (app && app !== saved.app && !draft) save({ app });
    },
    props(source, id) {
      const permissions = saved.app.sources.find(item => item.id === source)?.permissions;
      return {
        ...resolved.report.state, Button: SourceButton,
        discover: async signal => {
          if (!current()) throw new Error("App changed.");
          const catalog = await availableServices(release.digest, signal ?? AbortSignal.timeout(5_000));
          if (!current()) throw new Error("App changed.");
          return (catalog.services[source] ?? []).filter(item => permissions?.includes(item));
        },
        close: () => { if (current()) navigate(workspaceSessionRoute(workspace)); },
        reportRecording: live => { if (current()) voice.report(id, live); },
        call: (action, input, signal) => {
          if (!permissions?.includes(action)) return Promise.reject(new Error("This source did not declare that service."));
          return services.call(source, action, input, signal);
        },
      };
    },
    speech: provider ? {
      key: visit + "/" + provider, name: installed?.source === provider ? installed.name : "Selected transcription service",
      transcribe: (signal, audio) => services.transcribe(provider, signal, audio),
    } : undefined,
  } : null;
  const canInspect = scope && workspace && (scope !== "local" || (!getVerifiedDenIdentity() && !readDenSettings().authToken));
  const actions: OpenworkControlAction[] = [];
  if (canInspect) actions.push({
    id: "modules.ui.inspect", kind: "query", label: "Inspect the public UI tree",
    description: "Get the active app, resolved controls, source owners, displaced properties and conflicts.",
    execute: () => {
      if (voice.signal().aborted || (store && !current())) throw new Error("Inspect the active app again.");
      const app = saved?.app ?? { id: "openwork", name: "OpenWork", version: import.meta.env.VITE_OPENWORK_APP_VERSION || "dev", sources: [] };
      const view = resolved ?? compose(app, {
        workspaceId: workspace, app: identityOf(app), recording, newSessionLabel: t("session.new_task"),
      });
      const tree = withRegistry(view.report.tree, registry.modules, registry.layout);
      return {
        ...view.report, tree: inspectPresentation(tree), revision, release: release?.digest ?? null,
        apps: ui?.apps ?? [identityOf(app)], decisions: saved?.edits ?? null, provider: provider ?? null,
        registry: registry.modules.map(item => ({
          owner: "registry/" + item.id, name: item.name, version: item.version, hosting: item.hosting,
          revision: moduleInstance(registry, item.id), permissions: item.permissions,
        })),
        preview: draft ? diff(view.report.tree, compose(app, view.report.state, draft.edits).report.tree) : null,
      };
    },
  });
  if (ui && saved && resolved) actions.push({
    id: "modules.ui.preview", kind: "command", label: "Propose a UI change", sideEffect: "mutation",
    description: "Review one feature, property owner or restoration in the app. Only the person can apply it.",
    disabled: locked || catalog.isLoading || !!draft, requiresArgs: true, confirmsInApp: true,
    args: [
      { name: "revision", type: "string", required: true, description: "Revision from modules.ui.inspect." },
      { name: "edit", type: "object", required: true, description: "Pass feature and enabled, target and owner (null for automatic), or restore true for OpenWork UI." },
    ],
    execute: args => {
      ready();
      if (catalog.isLoading) throw new Error("Wait for app services before previewing changes.");
      const input = change.parse(args);
      if (draft || input.revision !== revision) throw new Error("The app changed. Inspect it again.");
      const edits = propose(resolved.report, saved.edits, input.edit);
      const next = compose(saved.app, resolved.report.state, edits);
      setPending({ revision, edits, provider: saved.provider });
      return { status: "awaiting_review", changes: diff(resolved.report.tree, next.report.tree), choices: next.report.choices };
    },
  });
  useControlActions(actions);
  return <SourceContext.Provider value={ui}>
    <SourceProblem.Provider value={enabled && imported.isError ? "The reviewed apps failed to load. Reload OpenWork or ask your administrator to check this release." : null}>
      {children}
    </SourceProblem.Provider>
    {draft && ui && !locked && <CompositionReview provider={provider ?? null} app={ui.app} current={ui.resolved} draft={draft} installed={installed}
      onChange={setPending} onCancel={() => setPending(null)} onApply={() => save({ edits: draft.edits, provider: draft.provider })} />}
  </SourceContext.Provider>;
}
