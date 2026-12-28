import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { clientModuleSchema, moduleManifest, moduleTargets, type ModuleManifest, type ModuleView } from "@openwork/types/modules";
import { z } from "zod";
import { useMatch, useNavigate } from "react-router";
import { useDashboardDeploymentAvailability } from "@/react-app/domains/dashboard/dashboard-availability";
import { dashboardRoute, globalExtensionsRoute, workspaceExtensionsRoute } from "../workspace-routes";
import { readActiveWorkspaceId, subscribeActiveWorkspace } from "../session-memory";
import { ModuleCommandSlot, type ModuleCommand } from "@/react-app/kernel/modules/controls";
import { ModulesContext, useModules } from "@/react-app/kernel/modules/runtime";
import { ModuleReview } from "@/react-app/kernel/modules/review";
import { useControlAction, useControlActions } from "./control-provider";

function Register({ command }: { command: ModuleCommand }) {
  useControlAction(command);
  return null;
}

const input = z.strictObject({ manifest: moduleManifest, installedRevision: z.number().int().nonnegative().optional() });
const inspect = z.strictObject({ includeSchema: z.boolean().optional() });
type Preview = { visit: object; approved?: ModuleManifest; pending?: ModuleManifest; layout?: "grid" | "list"; generation?: number };

function ModulePreview({ scope, reviewing, children }: { scope: string | null; reviewing: boolean; children: ReactNode }) {
  const navigate = useNavigate();
  const artifacts = useDashboardDeploymentAvailability();
  const managed = useModules();
  const selected = useSyncExternalStore(subscribeActiveWorkspace, readActiveWorkspaceId, () => null);
  const workspace = useMatch("/workspace/:workspaceId/*")?.params.workspaceId ?? selected;
  const visit = useMemo(() => ({ scope, workspace, revision: managed.revision }), [scope, workspace, managed.revision]);
  const current = useRef(visit);
  current.current = visit;
  const [state, setState] = useState<Preview | null>(null);
  const generation = useRef(0);
  const preview = state?.visit === visit ? state : null;
  const active = preview?.approved;
  const pending = preview?.pending;
  const local = useMemo((): ModuleView | undefined => active && { ...active, hosting: "client" }, [active]);
  const runtime = useMemo(() => !local ? (scope && !managed.enabled ? { ...managed, enabled: true } : managed) : {
    ...managed,
    enabled: true,
    preview: { id: local.id, generation: preview?.generation },
    modules: [local, ...managed.modules.filter(module => module.id !== local.id)],
    layout: preview?.layout ?? (local.surfaces?.artifacts ? null : managed.layout),
    setLayout: (layout: "grid" | "list") => {
      if (current.current !== visit) return;
      if (local.permissions.includes("artifacts.style")) setState(value => value?.visit === visit ? { ...value, layout } : value);
      else managed.setLayout(layout);
    },
  }, [local, managed, preview?.layout, preview?.generation, visit, scope]);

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
    execute: args => ({
      revision: managed.revision, targets: moduleTargets, preview: active ?? null, pending: pending?.id ?? null, installed: managed.modules,
      ...(inspect.parse(args ?? {}).includeSchema ? {
        schema: clientModuleSchema(),
        rules: [
          "Use composer.style for native style or adjacent buttons, composer.replace for replacements, artifacts.style for Artifacts and library.add for Library sections.",
          "Draft input needs composer.read, insertion needs composer.insert, and chat sends need composer.send. Only the person can approve draft access or a send.",
          "Buttons point to action IDs. A Library composer needs a local button with draft input. Set submit to its ID.",
          "Local code is a confined JavaScript function body. Read input.text and input.action and return a string. No tools, files, DOM or network.",
        ],
      } : {}),
    }),
  }, {
    id: "modules.preview", kind: "command", label: "Preview a client module", sideEffect: "mutation",
    requiresArgs: true, disabled: reviewing || !!pending || !workspace,
    args: [
      { name: "manifest", type: "object", required: true, description: "A complete client-only openwork.json. Omit hosting, server and remote." },
      { name: "installedRevision", type: "number", description: "Only when locally editing an approved client module: the revision from modules.inspect." },
    ],
    description: "Propose a temporary local module or edit. Only the person can accept it. The previous preview keeps working until then.",
    execute: args => {
      if (!workspace || current.current !== visit || reviewing || pending) throw new Error("A module review is already open or the workspace changed.");
      const { manifest, installedRevision } = input.parse(args);
      const original = managed.modules.find(m => m.id === manifest.id);
      if (manifest.server || manifest.remote) throw new Error("Local previews only support client actions.");
      if (original || installedRevision !== undefined) {
        if (original?.hosting !== "client" || installedRevision !== managed.revision) {
          throw new Error("To edit an approved client module, inspect the installed version and pass its current registry revision.");
        }
      }
      setState({ ...preview, visit, pending: manifest });
      return { status: "awaiting_review", id: manifest.id };
    },
  }, {
    id: "modules.discard", kind: "command", label: "Discard a local module preview", sideEffect: "mutation",
    disabled: !preview,
    execute: () => {
      if (current.current !== visit) throw new Error("The workspace changed.");
      setState(null);
      return { discarded: true };
    },
  }] : []);
  return <ModuleCommandSlot.Provider value={Register}>
    <ModulesContext.Provider value={runtime}>
      {children}
      {pending && !reviewing && <ModuleReview modules={[{ ...pending, hosting: "client" }]}
        preview={managed.modules.some(item => item.id === pending.id) ? "edit" : "new"}
        onAllow={() => { if (current.current === visit) setState({ visit, approved: pending, generation: ++generation.current }); }}
        onDismiss={() => { if (current.current === visit) setState(active ? { ...preview, visit, pending: undefined } : null); }} />}
    </ModulesContext.Provider>
  </ModuleCommandSlot.Provider>;
}

export function modulePreview(scope: string | null, reviewing: boolean, children: ReactNode) {
  const local = import.meta.env.DEV && import.meta.env.VITE_OPENWORK_MODULES_DEV === "1";
  return <ModulePreview scope={scope ?? (local ? "local" : null)} reviewing={reviewing}>{children}</ModulePreview>;
}
