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
import { ArrowLeft, MessageSquare, Pin, PinOff, Plus, RefreshCw, Share2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mcpAppToolRepairPrompt } from "@/components/chat/mcp-app-tool-change";
import { BuiltAppShareDialog } from "../apps/built-app-share-button";
import { ArtifactWindow, useWindowActions } from "@/react-app/shell/artifact-window";
import { useSavedApps } from "../apps/use-apps";
import { useCloudArtifactHost } from "@/react-app/kernel/cloud-artifact-host";
import { artifactDeclarations } from "@/react-app/kernel/modules/manifest-ui";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useModules } from "@/react-app/kernel/modules/runtime";
import { ArtifactGallery } from "./artifact-gallery";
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
  const { modules, layout, enabled, previews } = useModules();
  const { artifactModules, presentation, searchHint } = artifactDeclarations(modules, { previews });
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
  const placement = useArtifactPlacement(saved);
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
  const createDisabled = create.isPending || !built.identityVerified;
  const controls = <PublicPart path="artifacts.gallery.create" value={{ Icon: Plus, label: "New artifact", disabled: createDisabled }}>
    {({ Icon, label }) => <Button size="sm" disabled={createDisabled} onClick={() => create.mutate()}><Icon className="size-4" />{label}</Button>}
  </PublicPart>;
  const loading = built.identityVerified && built.query.isPending;
  const missingTracker = Boolean(linkedTracker && trackerScope && !local.failed);
  const back = () => {
    clearTrackerLink();
    setShowDetail(false);
    requestAnimationFrame(() => searchInput.current?.focus());
  };
  return <PublicPart path="artifacts.gallery" value={{ active, grid, selected: selected?.kind ?? null }}>
    <div className="flex h-full min-h-0 flex-col" data-artifacts-workspace>
      {headerActionsTarget ? createPortal(controls, headerActionsTarget) : headerActionsTarget === undefined ? <div className="mb-5 flex justify-end">{controls}</div> : null}
      {discuss.isError ? <p role="alert" className="m-5 text-sm text-destructive">Could not open a conversation. Try Open in chat again.</p> : null}
      {create.isError ? <p role="alert" className="mb-4 text-sm text-destructive">Could not open a conversation. Try New artifact again.</p> : null}
      {built.query.isError || saved.query.isError ? <div className="mb-4 flex items-center gap-3">
        <p role="alert" className="text-sm">Some artifacts could not be loaded.</p>
        <PublicPart path="artifacts.gallery.retry" value={{ label: "Try again" }}>
          {({ label }) => <Button size="sm" variant="outline" onClick={() => { void built.query.refetch(); void saved.query.refetch(); }}>{label}</Button>}
        </PublicPart>
      </div> : null}
      {placement.isError ? <p role="alert" className="mb-4 text-sm text-destructive">Could not update this pin. Try again.</p> : null}
      {local.failed ? <p role="alert" className="mx-5 text-sm text-destructive">Couldn’t read trackers saved on this device.</p> : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        <ArtifactGallery active={active} layout={artifactLayout} showLayoutControls={showLayoutControls} searchHint={searchHint}
          searchInput={searchInput} search={search} onSearch={setSearch} loading={loading} hasRows={rows.length > 0}
          groups={groups} selected={selected} detailVisible={detailVisible} onSelect={choose}
          creating={create.isPending} onCreate={() => create.mutate()} />
        {selected ? <section ref={detailPane} tabIndex={-1} aria-label={`${selected.title} detail`} className={`min-h-0 min-w-0 flex-1 flex-col focus-visible:outline-2 focus-visible:outline-ring ${detailVisible ? "flex" : "hidden md:flex"}`}>
          <PublicPart path="artifacts.gallery.detail.header" value={{ kind: selected.kind, pinned: selected.pinned }}>
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-5 py-3">
              <PublicPart path="artifacts.gallery.detail.back" value={{ Icon: ArrowLeft, label: "Artifacts", invoke: back }}>
                {({ Icon, label, invoke }) => <Button variant="ghost" size="sm" className="md:hidden" onClick={invoke}><Icon className="size-4" />{label}</Button>}
              </PublicPart>
              <PublicPart path="artifacts.gallery.detail.heading" value={{ kind: selected.kind }}>
                <h2 className={`min-w-0 truncate text-sm font-medium ${selected.kind === "tracker" ? "" : "hidden md:block"}`}>{selected.title}</h2>
              </PublicPart>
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
                {selected.kind === "built" || (selected.kind === "saved" && saved.canManage) ? (
                  <PublicPart path="artifacts.gallery.detail.pin" value={{ Icon: selected.pinned ? PinOff : Pin, label: selected.pinned ? "Unpin" : "Pin",
                    pinned: selected.pinned, disabled: selected.kind === "saved" && placement.isPending }}>
                    {({ Icon, label, disabled }) => <Button variant="ghost" size="sm" aria-pressed={selected.pinned} disabled={disabled} onClick={() => {
                      if (selected.kind === "built") built.setAdded(selected.app.connectionId, !selected.pinned);
                      else placement.mutate({ appId: selected.app.view.id, added: !selected.pinned });
                    }}><Icon className="size-4" />{label}</Button>}
                  </PublicPart>
                ) : null}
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
                  <PublicPart path="artifacts.gallery.detail.discuss" value={{ Icon: MessageSquare, label: "Open in chat", disabled: discuss.isPending }}>
                    {({ Icon, label }) => <Button variant="ghost" size="sm" disabled={discuss.isPending} onClick={() => discuss.mutate({ appId: selected.app.connectionId, title: selected.title })}><Icon className="size-4" />{label}</Button>}
                  </PublicPart>
                </> : null}
              </div>
            </div>
          </PublicPart>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5" data-artifact-detail-body>
            {selected.kind === "tracker" ? <>
              <span className="mb-2 block text-xs text-muted-foreground sm:hidden">On this device only</span>
              <LocalTrackerDetail key={`${trackerScope}:${selected.id}`} tracker={selected.tracker} />
            </> : <ArtifactWindow title={selected.title} artifactKey={`${scope}:${selected.id}`}
              onReturn={() => choose(selected)}
              detached={close => <DetachedGalleryArtifact id={selected.id} kind={selected.kind} onCreateApp={onCreateApp}
                fallbackEndpoints={fallbackEndpoints} close={close} />}
              controlContainer={chromeSlot} active={active && (selected.kind === "built" ? built.ready && !built.query.isError : !saved.query.isError)}>
              {() => selected.kind === "built" ? <GalleryTile key={`${scope}:${selected.id}`} selected={selected} cacheScopeKey={built.cacheScopeKey}
                fallbackEndpoints={cloudHost ? [cloudHost] : fallbackEndpoints} onCreateApp={onCreateApp} chromeTarget={chromeSlot} />
                : <SavedDashboardApp key={`${scope}:${selected.id}`} app={selected.app} onCreateApp={onCreateApp} fallbackEndpoints={fallbackEndpoints} removing={placement.isPending} onRemove={() => placement.mutate({ appId: selected.app.view.id, added: false })} />}
            </ArtifactWindow>}
          </div>
        </section> : <div className="hidden min-w-0 flex-1 items-center justify-center p-6 md:flex">
          <PublicPart path="artifacts.gallery.unselected" value={{ missingTracker, label: missingTracker ? "This tracker isn’t saved in this workspace on this device." : "Select an artifact to open it." }}>
            {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
          </PublicPart>
        </div>}
      </div>
    </div>
  </PublicPart>;
}

function useArtifactPlacement(saved: ReturnType<typeof useSavedApps>) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({ appId, added }: { appId: string; added: boolean }) => {
      if (!saved.canManage || !saved.client || !saved.orgId) throw new Error("Only organization owners and admins can pin saved artifacts.");
      await saved.client.setAppOnDashboard(saved.orgId, appId, added);
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: ["saved-apps", ...saved.scope] }),
  });
}

function DetachedGalleryArtifact({ id, kind, onCreateApp, fallbackEndpoints, close }: {
  id: string; kind: "built" | "saved"; onCreateApp: CreateDashboardApp; fallbackEndpoints?: DashboardLaunchEndpoint[]; close: () => void;
}) {
  const built = useBuiltDashboardApps();
  const saved = useSavedApps();
  const cloudHost = useCloudArtifactHost(built);
  const windowActions = useWindowActions();
  const placement = useArtifactPlacement(saved);
  const query = kind === "built" ? built.query : saved.query;
  const row = selectedArtifact(artifactRows(built.apps, built.ids, saved.available ? saved.query.data?.items ?? [] : []), id);
  if (query.isPending) return null;
  if (query.isError || !row || row.kind !== kind) return <span hidden ref={node => { if (node) close(); }} />;
  if (row.kind === "saved") return <SavedDashboardApp app={row.app} onCreateApp={onCreateApp} fallbackEndpoints={fallbackEndpoints}
    removing={placement.isPending} onRemove={() => placement.mutate({ appId: row.app.view.id, added: false })} />;
  return <GalleryTile selected={row} chromeTarget={windowActions} cacheScopeKey={built.cacheScopeKey} onCreateApp={onCreateApp} fallbackEndpoints={cloudHost ? [cloudHost] : fallbackEndpoints} />;
}

function GalleryTile({ selected, cacheScopeKey, fallbackEndpoints, onCreateApp, chromeTarget }: {
  selected: Extract<ArtifactRow, { kind: "built" }>; cacheScopeKey: string; fallbackEndpoints?: DashboardLaunchEndpoint[];
  onCreateApp: CreateDashboardApp; chromeTarget?: HTMLElement | null;
}) {
  return <McpAppTile cacheScopeKey={cacheScopeKey} fallbackEndpoints={fallbackEndpoints}
    entry={{ ...selected.app, kind: "mcp", id: selected.id, launchArguments: { input: {} }, autoLaunch: true }}
    chromeTarget={chromeTarget}
    onFixChangedTool={selected.app.canDelete ? async (tool) => {
      await onCreateApp(mcpAppToolRepairPrompt({ appId: selected.app.connectionId, title: selected.title, tool }));
    } : undefined}
    renderActions={({ onRefresh, refreshing }) => onRefresh ? (
      <PublicPart path="artifacts.gallery.detail.refresh" value={{ Icon: RefreshCw, disabled: Boolean(refreshing) }}>
        {({ Icon, disabled }) => <Button variant="ghost" size="icon" className="size-7" aria-label={`Refresh ${selected.title}`} disabled={disabled} onClick={onRefresh}><Icon className={`size-4 ${refreshing ? "animate-spin" : ""}`} /></Button>}
      </PublicPart>
    ) : null} />;
}

function ArtifactDelete({ title, active, onDelete, local = false }: { title: string; active: boolean; onDelete: () => Promise<void>; local?: boolean }) {
  const [open, setOpen] = useState(false);
  const deletion = useMutation({ mutationFn: onDelete });
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  return <>
    <PublicPart path="artifacts.gallery.detail.delete" value={{ Icon: Trash2, disabled: !active, local }}>
      {({ Icon }) => <Button variant="ghost" size="sm" disabled={!active} onClick={() => { deletion.reset(); setOpen(true); }}><Icon className="size-4" />Delete</Button>}
    </PublicPart>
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
  return <>
    <PublicPart path="artifacts.gallery.detail.share" value={{ Icon: Share2, disabled: !active }}>
      {({ Icon }) => <Button variant="ghost" size="sm" disabled={!active} onClick={() => setOpen(true)}><Icon className="size-4" />Share</Button>}
    </PublicPart>
    <BuiltAppShareDialog appId={appId} pluginId={pluginId} title={title} open={active && open} onOpenChange={setOpen} />
  </>;
}
