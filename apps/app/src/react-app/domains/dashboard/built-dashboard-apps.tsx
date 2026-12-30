import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import fuzzysort from "fuzzysort";
import { Blocks, Check, Minus, MoreHorizontal, Plus, RefreshCw, Share2 } from "lucide-react";
import { DenApiError } from "@/app/lib/den";
import type { BuiltMcpAppCatalogEntry } from "@/app/lib/built-mcp-app-catalog";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
} from "@/components/ui/command";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAppsClient } from "../apps/use-apps";
import { BuiltAppShareDialog } from "../apps/built-app-share-button";
import { McpAppTile, type DashboardLaunchEndpoint } from "./mcp-app-tile";
import { DashboardMasonry } from "./dashboard-masonry";
import { dashboardTileCacheScopeKey } from "./dashboard-tile-cache";
import { readBuiltDashboardApps, subscribeBuiltDashboardApps, writeBuiltDashboardApps } from "./built-dashboard-placement";

export { readBuiltDashboardApps } from "./built-dashboard-placement";

export function builtDashboardScope(
  scope: ReturnType<typeof useAppsClient>["scope"],
) {
  return `openwork:personal-mcp-apps:v1:${JSON.stringify(scope)}`;
}

export function useBuiltDashboardApps() {
  const context = useAppsClient();
  const key = builtDashboardScope(context.scope);
  const [placement, setPlacement] = useState<{ key: string; ids: string[] }>(
    () => ({ key, ids: readBuiltDashboardApps(key) }),
  );
  const ids =
    placement.key === key ? placement.ids : readBuiltDashboardApps(key);
  const currentPlacement = useRef({ key, ids });
  currentPlacement.current = { key, ids };
  useEffect(() => {
    const sync = (next: string[]) => {
      currentPlacement.current = { key, ids: next };
      setPlacement({ key, ids: next });
    };
    const unsubscribe = subscribeBuiltDashboardApps(key, sync);
    sync(readBuiltDashboardApps(key));
    return unsubscribe;
  }, [key]);
  const query = useQuery({
    queryKey: ["built-dashboard-apps", ...context.scope],
    enabled: Boolean(
      context.client && context.orgId && context.identityVerified,
    ),
    queryFn: async () => {
      if (!context.client || !context.orgId)
        throw new Error("Sign in to browse artifacts.");
      try {
        return await context.client.listBuiltMcpApps(context.orgId);
      } catch (error) {
        if (
          error instanceof DenApiError &&
          (error.status === 404 || error.status === 403)
        )
          return null;
        throw error;
      }
    },
    staleTime: 15_000,
  });
  const apps = context.identityVerified ? (query.data ?? []) : [];
  return {
    ...context,
    query,
    apps,
    ids,
    ready: context.identityVerified && query.isSuccess && query.data !== null,
    cacheScopeKey: `${dashboardTileCacheScopeKey(context.scope[1] ?? null, context.orgId ?? null)}.built.${JSON.stringify(context.scope)}`,
    setAdded: (appId: string, added: boolean) => {
      if (
        !context.identityVerified ||
        !apps.some((app) => app.connectionId === appId)
      )
        return;
      const current = currentPlacement.current.key === key ? currentPlacement.current.ids : readBuiltDashboardApps(key);
      const next = added
        ? [...new Set([...current, appId])]
        : current.filter((id) => id !== appId);
      setPlacement({ key, ids: next });
      currentPlacement.current = { key, ids: next };
      writeBuiltDashboardApps(key, next);
    },
  };
}

export type BuiltDashboardApps = ReturnType<typeof useBuiltDashboardApps>;

export function BuiltAppPicker({
  built,
  onAdded,
}: {
  built: BuiltDashboardApps;
  onAdded: () => void;
}) {
  const [search, setSearch] = useState("");
  const matching = useMemo(
    () =>
      search.trim()
        ? fuzzysort
            .go(search, built.apps, {
              keys: ["title", "description", "pluginName"],
            })
            .map((result) => result.obj)
        : built.apps,
    [built.apps, search],
  );
  return (
    <Command
      items={matching}
      filter={null}
      value={search}
      onValueChange={setSearch}
    >
      <PublicPart path="catalog.picker.search" value={{ placeholder: "Search artifacts by name or tool", searching: Boolean(search.trim()) }}>
        {({ placeholder }) => <CommandInput
          aria-label="Search artifacts"
          placeholder={placeholder}
          className="h-14 border-b! pr-10"
        />}
      </PublicPart>
      <PublicPart path="catalog.picker.results" value={{ label: search.trim() ? "Matches" : "Artifacts available to you", count: matching.length, searching: Boolean(search.trim()) }}>
        {({ label }) => <p className="px-4 pt-3 text-xs text-muted-foreground">{label} <span className="ml-1 tabular-nums">{matching.length}</span></p>}
      </PublicPart>
      <CommandEmpty>
        <PublicPart path="catalog.picker.empty" value={{ label: "No artifacts match your search." }}>
          {({ label }) => label}
        </PublicPart>
      </CommandEmpty>
      <CommandPanel className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin] [&>[data-slot=scroll-area]]:h-auto">
        <CommandList>
          {(app: BuiltMcpAppCatalogEntry) => (
            <PublicPart key={app.connectionId} path="catalog.picker.item" value={{ Icon: Blocks, label: "Add", disabled: built.ids.includes(app.connectionId) }}>
              {({ Icon, label, disabled }) => (
                <CommandItem
                  value={app}
                  aria-label={`Add ${app.title}`}
                  disabled={disabled}
                  onClick={() => {
                    built.setAdded(app.connectionId, true);
                    toast(`Added ${app.title}`, { id: "personal-dashboard-placement", action: { label: "Undo", onClick: () => built.setAdded(app.connectionId, false) } });
                    onAdded();
                  }}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background"><Icon className="size-4 text-muted-foreground" /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{app.title}</span><span className="block truncate text-xs text-muted-foreground">{app.pluginName}</span></span>
                  <span className="text-xs text-muted-foreground">
                    {disabled ? <Check className="size-4" aria-label="Added" /> : label}
                  </span>
                </CommandItem>
              )}
            </PublicPart>
          )}
        </CommandList>
      </CommandPanel>
      <PublicPart path="catalog.picker.footer" value={{ label: "Only artifacts you can open show here." }}>
        {({ label }) => <div className="flex justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground"><span>{label}</span><span aria-hidden="true">↑↓ to move · ↵ to add</span></div>}
      </PublicPart>
    </Command>
  );
}

export function BuiltDashboardTiles({
  built,
  fallbackEndpoints,
  onAdd,
}: {
  built: BuiltDashboardApps;
  fallbackEndpoints?: DashboardLaunchEndpoint[];
  onAdd?: () => void;
}) {
  const personal = built.apps.filter((app) =>
    built.ids.includes(app.connectionId),
  );
  if (built.query.isPending && built.identityVerified)
    return <Skeleton className="mb-4 h-12 w-full" />;
  if (built.query.isError)
    return (
      <div className="mb-4 flex items-center gap-2">
        <p role="alert" className="text-sm">
          Shared artifacts could not be loaded.
        </p>
        <PublicPart path="catalog.dashboard.retry" value={{ label: "Try again", shared: true }}>
          {({ label }) => <Button variant="outline" size="sm" onClick={() => void built.query.refetch()}>{label}</Button>}
        </PublicPart>
      </div>
    );
  if (!personal.length) return null;
  return (
    <section className="mb-8" aria-label="Artifacts added by you">
      <DashboardMasonry>
        {personal.map((app) => (
          <McpAppTile
            key={app.connectionId}
            cacheScopeKey={built.cacheScopeKey}
            fallbackEndpoints={fallbackEndpoints}
            entry={{
              ...app,
              kind: "mcp",
              id: `personal:${app.connectionId}`,
              launchArguments: { input: {} },
              autoLaunch: true,
            }}
            renderActions={({ onRefresh, refreshing, badge }) => (
              <BuiltDashboardTileMenu
                app={app}
                badge={badge}
                onRefresh={onRefresh}
                refreshing={refreshing}
                onRemove={() => {
                  built.setAdded(app.connectionId, false);
                  toast(`Removed ${app.title}`, { id: "personal-dashboard-placement", action: { label: "Undo", onClick: () => built.setAdded(app.connectionId, true) } });
                }}
              />
            )}
          />
        ))}
        {onAdd ? <PublicPart path="catalog.dashboard.addMore" value={{ Icon: Plus, label: "Add an artifact", remaining: built.apps.length - personal.length }}>
          {({ Icon, label, remaining }) => <button type="button" onClick={onAdd} className="flex min-h-64 w-full flex-col items-center justify-center gap-3 rounded-xl border border-dashed text-sm text-muted-foreground hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-ring">
            <Icon className="size-5" />{label}{remaining > 0 ? <span className="text-xs">{remaining} more available to you</span> : null}
          </button>}
        </PublicPart> : null}
      </DashboardMasonry>
    </section>
  );
}

function BuiltDashboardTileMenu({
  app,
  badge,
  onRefresh,
  refreshing,
  onRemove,
}: {
  app: BuiltMcpAppCatalogEntry;
  badge?: ReactNode;
  onRefresh?: () => void;
  refreshing: boolean;
  onRemove: () => void;
}) {
  const [sharing, setSharing] = useState(false);
  return (
    <>
      <DropdownMenu>
        <PublicPart path="catalog.options" value={{ Icon: MoreHorizontal, disabled: false }}>
          {({ Icon }) => <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-7 bg-background/90" aria-label={`Artifact options for ${app.title}`} title={`Artifact options for ${app.title}`} />}>
            <Icon className="size-4" />
          </DropdownMenuTrigger>}
        </PublicPart>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              <span className="block">{app.title}</span>
              {badge}
            </DropdownMenuLabel>
            {onRefresh ? <PublicPart path="catalog.options.refresh" value={{ Icon: RefreshCw, label: "Refresh", disabled: refreshing }}>
              {({ Icon, label }) => <DropdownMenuItem disabled={refreshing} aria-label={`Refresh ${app.title}`} onClick={onRefresh}><Icon className={`size-4 ${refreshing ? "animate-spin" : ""}`} />{label}</DropdownMenuItem>}
            </PublicPart> : null}
            <PublicPart path="catalog.options.share" value={{ Icon: Share2, label: "Share" }}>
              {({ Icon, label }) => <DropdownMenuItem aria-label={`Share ${app.title}`} onClick={() => setSharing(true)}><Icon className="size-4" />{label}</DropdownMenuItem>}
            </PublicPart>
            <PublicPart path="catalog.options.remove" value={{ Icon: Minus, label: "Remove from dashboard" }}>
              {({ Icon, label }) => <DropdownMenuItem aria-label={`Remove ${app.title} from dashboard`} onClick={onRemove}><Icon className="size-4" />{label}</DropdownMenuItem>}
            </PublicPart>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <BuiltAppShareDialog appId={app.connectionId} pluginId={app.pluginId} title={app.title} open={sharing} onOpenChange={setSharing} />
    </>
  );
}
