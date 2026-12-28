/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import { useControlActions } from "@/react-app/shell/control/control-provider";
import { z } from "zod";
import { LocalTrackerDetail } from "./local-tracker-detail";
import { removeTracker, useLocalTrackerScope, useLocalTrackers } from "./use-local-trackers";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Blocks, ChevronRight, MessageSquare, Pin, PinOff, Plus, RefreshCw, Share2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { mcpAppToolRepairPrompt } from "@/components/chat/mcp-app-tool-change";
import { BuiltAppShareDialog } from "../apps/built-app-share-button";
import { ArtifactWindow } from "@/react-app/shell/artifact-window";
import { useSavedApps } from "../apps/use-apps";
import { useCloudArtifactHost } from "@/react-app/kernel/cloud-artifact-host";
import { ModuleControls, ModuleSlot } from "@/react-app/kernel/modules/controls";
import { useModules } from "@/react-app/kernel/modules/runtime";
import { useBuiltDashboardApps } from "./built-dashboard-apps";
import { SavedDashboardApp, type CreateDashboardApp } from "./dashboard-apps";
import { McpAppTile, type DashboardLaunchEndpoint } from "./mcp-app-tile";
import { useArtifactSurfaceActive } from "./retained-artifact-surface";
import { pruneDashboardTiles, removeDashboardTileCache } from "./dashboard-tile-cache";
import { artifactRows, groupArtifacts, readArtifactSelection, rememberArtifactSelection, selectedArtifact, trackerArtifactId, type ArtifactRow } from "./artifacts-workspace";

const CREATE_ARTIFACT_PROMPT = "Create and save one live artifact that fetches fresh data with each viewer’s own connections whenever opened or refreshed. My artifact should ";

function artifactUpdatedAt(row: ArtifactRow): number {
  return row.kind === "saved" ? Date.parse(row.app.view.updatedAt) : Number.MIN_SAFE_INTEGER;
}

export function ArtifactsPage({ onCreateApp, fallbackEndpoints, headerActionsTarget, active: routeActive = true, showSavedTrackers = false }: {
  showSavedTrackers?: boolean;
  onCreateApp: CreateDashboardApp;
  active?: boolean;
  fallbackEndpoints?: DashboardLaunchEndpoint[];
  headerActionsTarget?: HTMLElement | null;
}) {
  const surfaceActive = useArtifactSurfaceActive();
  const active = routeActive && surfaceActive;
  const { modules, layout, enabled } = useModules();
  const artifactModules = modules.filter((module) => module.permissions.includes("artifacts.style"));
  const presentation = artifactModules.find((module) => module.surfaces?.artifacts)?.surfaces?.artifacts;
  const searchHint = artifactModules.find(module => module.modifications?.["artifacts.search"])?.modifications?.["artifacts.search"]?.placeholder;
  const artifactLayout = (artifactModules.length ? layout : null) ?? presentation?.layout;
  const grid = artifactLayout === "grid";
  const sort = presentation?.sort;
  const showLayoutControls = active && artifactModules.some((module) => module.actions.some((action) => action.kind === "layout"));
  const built = useBuiltDashboardApps();
  const cloudHost = useCloudArtifactHost(built);
  const saved = useSavedApps();
  const cache = useQueryClient();
  const { workspaceId } = useWorkspace();
  const trackerScope = useLocalTrackerScope(showSavedTrackers ? workspaceId : undefined);
  const local = useLocalTrackers(trackerScope);
  const [params, setParams] = useSearchParams();
  const linkedTracker = trackerScope ? params.get("tracker") : null;
  const clearTrackerLink = () => {
    if (!linkedTracker) return;
    const next = new URLSearchParams(params);
    next.delete("tracker");
    setParams(next, { replace: true });
  };
  const scope = built.cacheScopeKey;
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      void cache.invalidateQueries({ queryKey: ["built-dashboard-apps", ...built.scope] });
      void cache.invalidateQueries({ queryKey: ["saved-apps", ...saved.scope] });
    }
    wasActive.current = active;
  }, [active, scope, cache]);
  const [selection, setSelection] = useState(() => ({ scope, id: readArtifactSelection(scope) }));
  const [showDetail, setShowDetail] = useState(true);
  const [search, setSearch] = useState("");
  const [chromeSlot, setChromeSlot] = useState<HTMLElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const rows = useMemo(() => artifactRows(built.apps, built.ids,
    saved.identityVerified && saved.available ? saved.query.data?.items ?? [] : [], local.trackers),
  [built.apps, built.ids, saved.identityVerified, saved.available, saved.query.data, local.trackers]);
  const id = selection.scope === scope ? selection.id : readArtifactSelection(scope);
  const linked = linkedTracker ? selectedArtifact(rows, trackerArtifactId(linkedTracker)) : null;
  const selected = linkedTracker ? linked : selectedArtifact(rows, id);
  const detailVisible = showDetail || Boolean(linked);
  const groups = useMemo(() => {
    const grouped = groupArtifacts(rows, search);
    if (sort === "recent") {
      for (const group of grouped) {
        group.rows.sort((left, right) => artifactUpdatedAt(right) - artifactUpdatedAt(left));
      }
    }
    return grouped;
  }, [rows, search, sort]);
  useEffect(() => {
    if (id && !linkedTracker && !selected && built.identityVerified && built.query.isSuccess && saved.query.isSuccess) {
      rememberArtifactSelection(scope, null);
      setSelection({ scope, id: null });
    }
  }, [id, linkedTracker, selected, scope, built.identityVerified, built.query.isSuccess, saved.query.isSuccess]);
  useEffect(() => {
    if (built.ready) pruneDashboardTiles(built.cacheScopeKey, new Set(rows.map((row) => row.id)));
  }, [built.ready, built.cacheScopeKey, rows]);
  const create = useMutation({ mutationFn: () => onCreateApp(CREATE_ARTIFACT_PROMPT) });
  const discuss = useMutation({ mutationFn: ({ appId, title }: { appId: string; title: string }) => onCreateApp(
    `Work with the existing artifact “${title}” (artifact ID: ${appId}). Open this artifact; do not create a copy. If I request a change and have edit access, use read_app and update_app with this same artifact ID. My request is `,
  ) });
  const placement = useMutation({
    mutationFn: async ({ appId, added }: { appId: string; added: boolean }) => {
      if (!saved.canManage || !saved.client || !saved.orgId) throw new Error("Only organization owners and admins can pin saved artifacts.");
      await saved.client.setAppOnDashboard(saved.orgId, appId, added);
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: ["saved-apps", ...saved.scope] }),
  });
  const choose = (row: ArtifactRow) => {
    clearTrackerLink();
    rememberArtifactSelection(scope, row.id);
    setSelection({ scope, id: row.id });
    setShowDetail(true);
    if (window.matchMedia("(max-width: 767px)").matches) {
      requestAnimationFrame(() => detailPane.current?.focus({ preventScroll: true }));
    }
  };
  useControlActions(active && enabled && built.identityVerified ? [{
    id: "artifacts.list", label: "List visible artifacts", kind: "query",
    description: "Read titles and IDs in the current Artifacts list, including its current search filter.",
    effects: { data: "read", ui: "none", external: false },
    execute: () => ({
      search, selected: selected?.id ?? null,
      items: groups.flatMap(group => group.rows.map(row => ({ id: row.id, title: row.title, group: group.title }))),
    }),
  }, {
    id: "artifacts.filter", label: "Filter artifacts", kind: "command", requiresArgs: true,
    description: "Filter the visible Artifacts page by title. Pass an empty string to clear the search.",
    effects: { data: "none", ui: "layout", external: false }, sideEffect: "navigation",
    args: [{ name: "text", type: "string", required: true }],
    execute: args => {
      const { text } = z.strictObject({ text: z.string().max(500) }).parse(args);
      setSearch(text);
      return { search: text };
    },
  }, {
    id: "artifacts.select", label: "Open a listed artifact", kind: "command", requiresArgs: true,
    description: "Open one current result by its artifacts.list ID. This can load data using your connections.",
    effects: { data: "read", ui: "navigate", external: true }, sideEffect: "external",
    args: [{ name: "id", type: "string", required: true }],
    execute: args => {
      const { id } = z.strictObject({ id: z.string().min(1).max(256) }).parse(args);
      const row = groups.flatMap(group => group.rows).find(row => row.id === id);
      if (!row) throw new Error("This artifact is no longer listed. Check artifacts.list.");
      choose(row);
      return { id: row.id, title: row.title };
    },
  }] : []);
  const controls = <Button size="sm" disabled={create.isPending || !built.identityVerified} onClick={() => create.mutate()}><Plus className="size-4" />New artifact</Button>;
  const loading = built.identityVerified && built.query.isPending;
  const matching = groups.some((group) => group.rows.length > 0);
  return <div className="flex h-full min-h-0 flex-col" data-artifacts-workspace>
    {headerActionsTarget ? createPortal(controls, headerActionsTarget) : headerActionsTarget === undefined ? <div className="mb-5 flex justify-end">{controls}</div> : null}
    {discuss.isError ? <p role="alert" className="m-5 text-sm text-destructive">Could not open a conversation. Try Open in chat again.</p> : null}
    {create.isError ? <p role="alert" className="mb-4 text-sm text-destructive">Could not open a conversation. Try New artifact again.</p> : null}
    {built.query.isError || saved.query.isError ? <div className="mb-4 flex items-center gap-3"><p role="alert" className="text-sm">Some artifacts could not be loaded.</p><Button size="sm" variant="outline" onClick={() => { void built.query.refetch(); void saved.query.refetch(); }}>Try again</Button></div> : null}
    {placement.isError ? <p role="alert" className="mb-4 text-sm text-destructive">Could not update this pin. Try again.</p> : null}
    {local.failed ? <p role="alert" className="mx-5 text-sm text-destructive">Couldn’t read trackers saved on this device.</p> : null}
    <div className="flex min-h-0 min-w-0 flex-1">
      <section aria-label="Artifacts" data-artifacts-layout={artifactLayout} className={`w-full min-w-0 shrink-0 overflow-y-auto p-5 md:w-80 md:border-r ${selected && detailVisible ? "hidden md:block" : ""}`}>
        <ModuleSlot target="artifacts.search" surface="artifacts" active={active}>
          <Input ref={searchInput} aria-label="Search artifacts" placeholder={searchHint ?? "Search artifacts"} value={search} onChange={(event) => setSearch(event.target.value)} className="mb-5" />
        </ModuleSlot>
        {showLayoutControls ? <div className="mb-3 flex flex-wrap items-center gap-2 empty:hidden"><ModuleControls surface="artifacts" /></div> : null}
        {loading && !rows.length ? <div role="status" aria-label="Loading artifacts" className="space-y-3">
          <Skeleton className="h-4 w-20" />
          {grid ? <div className="grid grid-cols-2 gap-2">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-16 w-full" />)}</div>
            : [0, 1, 2].map((item) => <Skeleton key={item} className="h-11 w-full" />)}
        </div> : null}
        {groups.map((group) => group.rows.length ? <section key={group.title} aria-label={group.title} className="mb-6">
          <h2 className="mb-2 text-xs font-medium text-muted-foreground">{group.title}</h2>
          <ul className={grid ? "grid grid-cols-2 gap-2" : "divide-y divide-border border-y border-border"}>
            {group.rows.map((row) => <li key={row.id} className={grid ? "min-w-0" : undefined}>
              <Button variant="ghost" aria-label={`Open ${row.title}`} aria-current={selected?.id === row.id ? "true" : undefined} onClick={() => choose(row)} className={`w-full px-3 text-left font-normal ${grid ? "h-16 flex-col items-start justify-center gap-1 border border-border" : "h-11 justify-start gap-3 rounded-none"} ${selected?.id === row.id ? "bg-muted" : ""}`}>
                <Blocks aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className={grid ? "w-full truncate" : "min-w-0 flex-1 truncate"} title={grid ? row.title : undefined}>{row.title}</span>
                {!grid ? <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
              </Button>
            </li>)}
          </ul>
        </section> : null)}
        {!loading && !matching ? <div className="py-12 text-center"><p className="text-sm text-muted-foreground">{rows.length ? "No artifacts match your search." : "No artifacts yet."}</p>{!rows.length ? <Button variant="ghost" size="sm" className="mt-3" disabled={create.isPending} onClick={() => create.mutate()}>Create an artifact</Button> : null}</div> : null}
      </section>
      {selected ? <section ref={detailPane} tabIndex={-1} aria-label={`${selected.title} detail`} className={`min-h-0 min-w-0 flex-1 flex-col focus-visible:outline-2 focus-visible:outline-ring ${detailVisible ? "flex" : "hidden md:flex"}`}>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-5 py-3">
          <Button variant="ghost" size="sm" className="md:hidden" onClick={() => { clearTrackerLink(); setShowDetail(false); requestAnimationFrame(() => searchInput.current?.focus()); }}><ArrowLeft className="size-4" />Artifacts</Button>
          <h2 className={`min-w-0 truncate text-sm font-medium ${selected.kind === "tracker" ? "" : "hidden md:block"}`}>{selected.title}</h2>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <span ref={setChromeSlot} className="flex items-center gap-1" data-artifact-host-chrome />
            {selected.kind === "tracker" && trackerScope ? <>
              <span className="hidden text-xs text-muted-foreground sm:inline">On this device only</span>
              <ArtifactDelete key={`${trackerScope}:${selected.id}`} active={active} title={selected.title} local
                onDelete={async () => {
                  try { removeTracker(trackerScope, workspaceId, selected.tracker.id); }
                  catch { throw new Error("Couldn’t delete the tracker on this device. Try again."); }
                  clearTrackerLink();
                  rememberArtifactSelection(scope, null);
                  setSelection({ scope, id: null });
                }} />
            </> : null}
            {selected.kind === "built" || (selected.kind === "saved" && saved.canManage) ? <Button variant="ghost" size="sm" aria-pressed={selected.pinned} disabled={selected.kind === "saved" && placement.isPending} onClick={() => {
              if (selected.kind === "built") built.setAdded(selected.app.connectionId, !selected.pinned);
              else placement.mutate({ appId: selected.app.view.id, added: !selected.pinned });
            }}>{selected.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}{selected.pinned ? "Unpin" : "Pin"}</Button> : null}
            {selected.kind === "built" && selected.app.canDelete ? <ArtifactDelete key={`${scope}:delete:${selected.id}`} active={active} title={selected.title}
              onDelete={async () => {
                if (!built.client || !built.orgId) throw new Error("Sign in to delete this artifact.");
                await built.client.deleteBuiltMcpApp(built.orgId, selected.app.connectionId);
                built.setAdded(selected.app.connectionId, false);
                removeDashboardTileCache(scope, selected.id);
                rememberArtifactSelection(scope, null);
                setSelection({ scope, id: null });
                await cache.invalidateQueries({ queryKey: ["built-dashboard-apps", ...built.scope] });
              }} /> : null}
            {selected.kind === "built" ? <>
              <ArtifactShare key={`${scope}:${selected.id}`} active={active} appId={selected.app.connectionId} pluginId={selected.app.pluginId} title={selected.title} />
              <Button variant="ghost" size="sm" disabled={discuss.isPending} onClick={() => discuss.mutate({ appId: selected.app.connectionId, title: selected.title })}><MessageSquare className="size-4" />Open in chat</Button>
            </> : null}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5" data-artifact-detail-body>
          {selected.kind === "tracker" ? <>
            <span className="mb-2 block text-xs text-muted-foreground sm:hidden">On this device only</span>
            <LocalTrackerDetail key={`${trackerScope}:${selected.id}`} tracker={selected.tracker} />
          </> : <ArtifactWindow title={selected.title} artifactKey={`${scope}:${selected.id}`}
            controlContainer={chromeSlot} active={active && (selected.kind === "built" ? built.ready && !built.query.isError : !saved.query.isError)}>
            {(_, floating) => selected.kind === "built" ? <McpAppTile key={`${scope}:${selected.id}`} cacheScopeKey={built.cacheScopeKey} fallbackEndpoints={cloudHost ? [cloudHost] : fallbackEndpoints}
              entry={{ ...selected.app, kind: "mcp", id: selected.id, launchArguments: { input: {} }, autoLaunch: true }}
              chromeTarget={floating ? undefined : chromeSlot}
              onFixChangedTool={selected.app.canDelete ? async (tool) => {
                await onCreateApp(mcpAppToolRepairPrompt({ appId: selected.app.connectionId, title: selected.title, tool }));
              } : undefined}
              renderActions={({ onRefresh, refreshing }) => onRefresh ? <Button variant="ghost" size="icon" className="size-7" aria-label={`Refresh ${selected.title}`} disabled={refreshing} onClick={onRefresh}><RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} /></Button> : null} />
              : <SavedDashboardApp key={`${scope}:${selected.id}`} app={selected.app} onCreateApp={onCreateApp} fallbackEndpoints={fallbackEndpoints} removing={placement.isPending} onRemove={() => placement.mutate({ appId: selected.app.view.id, added: false })} />}
          </ArtifactWindow>}
        </div>
      </section> : <div className="hidden min-w-0 flex-1 items-center justify-center p-6 md:flex"><p className="text-sm text-muted-foreground">{linkedTracker && trackerScope && !local.failed ? "This tracker isn’t saved in this workspace on this device." : "Select an artifact to open it."}</p></div>}
    </div>
  </div>;
}

function ArtifactDelete({ title, active, onDelete, local = false }: { title: string; active: boolean; onDelete: () => Promise<void>; local?: boolean }) {
  const [open, setOpen] = useState(false);
  const deletion = useMutation({ mutationFn: onDelete });
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  return <>
    <Button variant="ghost" size="sm" disabled={!active} onClick={() => { deletion.reset(); setOpen(true); }}><Trash2 className="size-4" />Delete</Button>
    <Dialog open={active && open} onOpenChange={(next) => { if (!deletion.isPending) setOpen(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete “{title}”?</DialogTitle>
          <DialogDescription>{local ? "This deletes the saved copy on this device. The original answer stays unchanged." : "This removes the artifact for everyone who can open it."}</DialogDescription>
        </DialogHeader>
        {deletion.error ? <p role="alert" className="text-sm text-destructive">{deletion.error.message}</p> : null}
        <DialogFooter>
          <Button variant="outline" disabled={deletion.isPending} onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="destructive" disabled={deletion.isPending} onClick={() => deletion.mutate()}>{deletion.isPending ? "Deleting…" : "Delete artifact"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

function ArtifactShare({ appId, pluginId, title, active }: { appId: string; pluginId: string; title: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  return <><Button variant="ghost" size="sm" disabled={!active} onClick={() => setOpen(true)}><Share2 className="size-4" />Share</Button><BuiltAppShareDialog appId={appId} pluginId={pluginId} title={title} open={active && open} onOpenChange={setOpen} /></>;
}
