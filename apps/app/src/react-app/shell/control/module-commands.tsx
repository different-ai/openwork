import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { clientModuleSchema, composerSources, moduleManifest, moduleSet, moduleTargets, type ModuleManifest, type ModuleView } from "@openwork/types/modules";
import { z } from "zod";
import { useMatch, useNavigate } from "react-router";
import { useDashboardDeploymentAvailability } from "@/react-app/domains/dashboard/dashboard-availability";
import { dashboardRoute, globalExtensionsRoute, workspaceExtensionsRoute } from "../workspace-routes";
import { readActiveWorkspaceId, subscribeActiveWorkspace } from "../session-memory";
import { ModuleCommandSlot, type ModuleCommand } from "@/react-app/kernel/modules/controls";
import { ModulesContext, useModules } from "@/react-app/kernel/modules/runtime";
import { ModuleReview } from "@/react-app/kernel/modules/review";
import { CompositionProvider } from "./composition-provider";
import { useControlAction, useControlActions } from "./control-provider";

function Register({ command }: { command: ModuleCommand }) {
  useControlAction(command);
  return null;
}

const input = z.strictObject({ manifest: moduleManifest, installedRevision: z.number().int().nonnegative().optional() });
const inspect = z.strictObject({ includeSchema: z.boolean().optional() });
const discard = z.strictObject({ moduleId: z.string().min(1).optional() });
type Layer = { manifest: ModuleManifest; generation: number; prior?: ModuleManifest };
type Preview = { visit: object; layers: Layer[]; pending?: ModuleManifest; layout?: "grid" | "list" };

function ModulePreview({ scope, reviewing, children }: { scope: string | null; reviewing: boolean; children: ReactNode }) {
  const navigate = useNavigate();
  const artifacts = useDashboardDeploymentAvailability();
  const managed = useModules();
  const selected = useSyncExternalStore(subscribeActiveWorkspace, readActiveWorkspaceId, () => null);
  const workspace = useMatch("/workspace/:workspaceId/*")?.params.workspaceId ?? selected;
  const visit = useMemo(() => ({ scope, workspace, revision: managed.revision }), [scope, workspace, managed.revision, managed.current]);
  const current = useRef(visit);
  current.current = visit;
  const [state, setState] = useState<Preview | null>(null);
  const generation = useRef(0);
  const preview = state?.visit === visit ? state : null;
  const layers = preview?.layers;
  const active = layers?.[0]?.manifest;
  const pending = preview?.pending;
  const local = useMemo((): ModuleView[] => layers?.map(({ manifest }) => ({ ...manifest, hosting: "client" })) ?? [], [layers]);
  const prior = pending && [...local, ...managed.modules].find(item => item.id === pending.id);
  const runtime = useMemo(() => !active ? managed : {
    ...managed,
    enabled: true,
    previews: new Map(layers?.map(layer => [layer.manifest.id, layer.generation])),
    modules: [...local, ...managed.modules.filter(module => !local.some(item => item.id === module.id))],
    layout: preview?.layout ?? (local.some(module => module.surfaces?.artifacts) ? null : managed.layout),
    setLayout: (layout: "grid" | "list", moduleId: string) => {
      if (current.current !== visit || !managed.current()) return;
      if (local.some(module => module.permissions.includes("artifacts.style"))) setState(value => value?.visit === visit ? { ...value, layout } : value);
      else managed.setLayout(layout, moduleId);
    },
  }, [active, local, managed, preview?.layout, layers, visit]);

  useControlActions(scope ? [{
    id: "library.open", kind: "command", label: "Open Library", sideEffect: "navigation",
    description: "Show Library, including approved sections and their native actions.",
    execute: () => navigate(workspace ? workspaceExtensionsRoute(workspace) : globalExtensionsRoute()),
  }, {
    id: "artifacts.open", kind: "command", label: "Open Artifacts", sideEffect: "navigation",
    description: "Show this member's Artifacts and available layout actions.", disabled: !artifacts.enabled,
    execute: () => navigate(dashboardRoute()),
  }, {
    id: "modules.inspect", kind: "query", label: "Inspect module sources and native targets",
    description: "Get the editable local preview and approved client surfaces. Request the schema before authoring a client module. Backend source requires a publisher session.",
    args: [{ name: "includeSchema", type: "boolean", description: "Include the client manifest JSON Schema and action rules." }],
    execute: args => {
      if (current.current !== visit || !managed.current()) throw new Error("The workspace changed.");
      return {
        revision: managed.revision, targets: moduleTargets, preview: active ?? null, pending: pending?.id ?? null, installed: managed.modules,
        previews: layers?.map(layer => layer.manifest) ?? [], sources: composerSources(),
        undoable: layers?.filter(layer => layer.prior).map(layer => layer.manifest.id) ?? [],
        ...(inspect.parse(args ?? {}).includeSchema ? {
          schema: clientModuleSchema(),
          rules: [
            "Use composer.style for native style or adjacent buttons, composer.replace for replacements, artifacts.style for Artifacts and library.add for Library sections.",
            "One approved module can own an exclusive control. Conflicts keep the native control. The newest accepted preview for the control takes priority. See registryChoices in modules.ui.inspect.",
            "Use modifications for composer.button.plus (hidden or files). The Plus control only accepts modifications.",
            "Draft input needs composer.read, insertion needs composer.insert, and chat sends need composer.send. Only the person can approve draft access or a send.",
            "A composer view binds composer.draft, dictation.toggle and composer.send. A local audio.transcribe@1 provider needs speech.local and a device-approved binding.",
            "Buttons point to action IDs. A Library composer needs a local button with draft input. Set submit to its ID.",
            "Local code is a confined JavaScript function body. Read input.text and input.action and return a string. No tools, files, DOM or network.",
          ],
        } : {}),
      };
    },
  }, {
    id: "modules.preview", kind: "command", label: "Preview a client module", sideEffect: "mutation",
    requiresArgs: true, disabled: reviewing || !!pending || !workspace,
    args: [
      { name: "manifest", type: "object", required: true, description: "A complete client-only openwork.json. Omit hosting, server and remote." },
      { name: "installedRevision", type: "number", description: "Only when locally editing an approved client module: the revision from modules.inspect." },
    ],
    description: "Propose a temporary local module or edit. Only the person can accept it. The previous preview keeps working until then.",
    execute: args => {
      if (!workspace || current.current !== visit || !managed.current() || reviewing || pending) throw new Error("A module review is already open or the workspace changed.");
      const { manifest, installedRevision } = input.parse(args);
      const original = managed.modules.find(m => m.id === manifest.id);
      if (manifest.server || manifest.remote) throw new Error("Local previews only support client actions.");
      if (original || installedRevision !== undefined) {
        if (original?.hosting !== "client" || installedRevision !== managed.revision) {
          throw new Error("To edit an approved client module, inspect the installed version and pass its current registry revision.");
        }
      }
      const others = (layers ?? []).filter(layer => layer.manifest.id !== manifest.id);
      moduleSet.parse([manifest, ...others.map(layer => layer.manifest)]);
      setState({ ...preview, visit, layers: layers ?? [], pending: manifest });
      return { status: "awaiting_review", id: manifest.id };
    },
  }, {
    id: "modules.undo", kind: "command", label: "Review the previous local module revision", sideEffect: "mutation",
    disabled: reviewing || !!pending || !layers?.some(layer => layer.prior),
    requiresArgs: true,
    args: [{ name: "moduleId", type: "string", required: true, description: "A module listed in undoable by modules.inspect." }],
    execute: args => {
      if (!workspace || current.current !== visit || !managed.current() || reviewing || pending) throw new Error("The workspace changed or a review is open.");
      const { moduleId } = discard.required().parse(args);
      const manifest = layers?.find(layer => layer.manifest.id === moduleId)?.prior;
      if (!manifest || !layers) throw new Error("This preview has no previous local revision.");
      moduleSet.parse([manifest, ...layers.filter(layer => layer.manifest.id !== moduleId).map(layer => layer.manifest)]);
      setState({ ...preview, visit, layers, pending: manifest });
      return { status: "awaiting_review", id: manifest.id };
    },
  }, {
    id: "modules.discard", kind: "command", label: "Discard a local module preview", sideEffect: "mutation",
    disabled: !preview,
    args: [{ name: "moduleId", type: "string", description: "Discard one preview. Omit to restore all installed controls." }],
    execute: args => {
      if (current.current !== visit || !managed.current()) throw new Error("The workspace changed.");
      const { moduleId } = discard.parse(args ?? {});
      const remaining = moduleId ? layers?.filter(layer => layer.manifest.id !== moduleId) ?? [] : [];
      const keep = moduleId && pending?.id !== moduleId ? pending : undefined;
      setState(remaining.length || keep ? { visit, layers: remaining, pending: keep } : null);
      return { discarded: true };
    },
  }] : []);
  return <ModuleCommandSlot.Provider value={Register}>
    <ModulesContext.Provider value={runtime}>
      <CompositionProvider scope={scope} workspace={workspace} reviewing={reviewing || !!pending}>
        {children}
      </CompositionProvider>
      {pending && !reviewing && <ModuleReview modules={[{ ...pending, hosting: "client" }]}
        preview={local.some(item => item.id === pending.id) ? "revision" : prior ? "edit" : "new"} prior={prior}
        onAllow={() => {
          if (current.current !== visit || !managed.current()) return;
          const others = (layers ?? []).filter(layer => layer.manifest.id !== pending.id);
          const previous = layers?.find(layer => layer.manifest.id === pending.id)?.manifest;
          setState({ visit, layers: [{ manifest: pending, generation: ++generation.current, prior: previous }, ...others] });
        }}
        onDismiss={() => { if (current.current === visit && managed.current()) setState(preview && active ? { ...preview, pending: undefined } : null); }} />}
    </ModulesContext.Provider>
  </ModuleCommandSlot.Provider>;
}

export function modulePreview(scope: string | null, reviewing: boolean, children: ReactNode) {
  return <ModulePreview scope={scope} reviewing={reviewing}>{children}</ModulePreview>;
}
