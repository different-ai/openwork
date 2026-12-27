/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContextMenuOpenContext } from "@pierre/trees";
import { FileTree, useFileTree, useFileTreeSearch } from "@pierre/trees/react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Search } from "lucide-react";

import type { OpenworkWorkspaceCatalogEntry } from "@/app/lib/openwork-server";
import { Button } from "@/components/ui/button";
import { useNativeContextMenu } from "@/components/ui/action-context-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { buildFileActions } from "@/components/ui/file-actions/build-file-actions";
import { FileActionMenu } from "@/components/ui/file-actions/file-action-menu";
import type { FileActionTarget } from "@/components/ui/file-actions/types";
import { useFileActionEditorState } from "@/components/ui/file-actions/use-file-action-editor-state";
import type { OpenTargetFileActionController } from "@/lib/target-provider";
import type { ArtifactFileLister } from "./artifact-file-service";

const TREE_CSS = `
  :host {
    --trees-bg-override: transparent;
    --trees-selected-bg-override: color-mix(in srgb, currentColor 12%, transparent);
    --trees-hover-bg-override: color-mix(in srgb, currentColor 7%, transparent);
    --trees-border-color-override: color-mix(in srgb, currentColor 14%, transparent);
    --trees-font-family-override: var(--font-sans);
    --trees-font-size-override: 12px;
  }
  button[data-type='item'] { border-radius: 5px; }
`;

export type WorkspaceFileAction = {
  id: string;
  label: string;
  run: (entry: OpenworkWorkspaceCatalogEntry) => void;
};

type WorkspaceFileTreeProps = {
  client: ArtifactFileLister;
  workspaceId: string;
  workspaceName: string;
  selectedPath: string;
  onOpenFile: (entry: OpenworkWorkspaceCatalogEntry) => void;
  fileActions?: readonly WorkspaceFileAction[];
  unifiedMenu?: { surface: "viewer-tree" | "working-folder-tree"; controller: OpenTargetFileActionController };
  className?: string;
};

function buildFileContextMenu(
  entry: OpenworkWorkspaceCatalogEntry,
  actions: readonly WorkspaceFileAction[],
  close: () => void,
) {
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.className = "bg-popover text-popover-foreground min-w-36 rounded-lg border border-border p-1 shadow-md";
  for (const action of actions) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.className = "hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground flex w-full items-center rounded-md px-2 py-1.5 text-start text-xs outline-none";
    item.textContent = action.label;
    item.addEventListener("click", () => {
      close();
      action.run(entry);
    });
    menu.appendChild(item);
  }
  return menu;
}

function treePath(entry: OpenworkWorkspaceCatalogEntry) {
  return entry.kind === "dir" ? `${entry.path}/` : entry.path;
}

const NO_ENTRIES: OpenworkWorkspaceCatalogEntry[] = [];

type TreeMenu = {
  path: string;
  target: FileActionTarget;
  root: Node & ParentNode;
  anchor: { contextElement: HTMLElement; getBoundingClientRect: () => DOMRect };
  cleanup: () => void;
  owner: object;
  config: NonNullable<WorkspaceFileTreeProps["unifiedMenu"]>;
  open: boolean;
};

export function WorkspaceFileTree({ client, workspaceId, workspaceName, selectedPath, onOpenFile, fileActions, unifiedMenu, className }: WorkspaceFileTreeProps) {
  const showNativeMenu = useNativeContextMenu();
  const showNativeMenuRef = useRef(showNativeMenu);
  showNativeMenuRef.current = showNativeMenu;
  const query = useQuery({
    queryKey: unifiedMenu
      ? ["workspace-file-tree", workspaceId, unifiedMenu.controller.runtime.runtimeKey] as const
      : ["workspace-file-tree", workspaceId] as const,
    queryFn: () => client.listWorkspaceFiles(workspaceId),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const entries = query.data?.items ?? NO_ENTRIES;
  const entriesByPath = useMemo(() => new Map(entries.map((entry) => [entry.path, entry])), [entries]);
  const entriesByPathRef = useRef(entriesByPath);
  entriesByPathRef.current = entriesByPath;
  const fileActionsRef = useRef(fileActions);
  fileActionsRef.current = unifiedMenu ? undefined : fileActions;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const paths = useMemo(() => entries.map(treePath), [entries]);
  const enabled = Boolean(unifiedMenu);
  const owner = useMemo(() => ({}), [workspaceId, selectedPath, paths, enabled, query.isError, unifiedMenu?.controller.runtime.runtimeKey]);
  const [menu, setMenu] = useState<TreeMenu>();
  const removeScrollListener = useRef<() => void>(undefined);
  const closeReason = useRef<string>(undefined);
  const syncingSelection = useRef(false);
  const unifiedOpen = useRef<(entry: OpenworkWorkspaceCatalogEntry | undefined, path: string, context: ContextMenuOpenContext) => boolean>(() => false);
  unifiedOpen.current = (entry, path, context) => {
    if (!unifiedMenu) return false;
    context.close({ restoreFocus: false });
    const ignoreScrollUntil = performance.now() + 100;
    if (entry?.kind !== "file") {
      removeScrollListener.current?.();
      closeReason.current = "outside-press";
      setMenu(current => current?.open ? { ...current, open: false } : current);
      return true;
    }
    const root = context.anchorElement.getRootNode();
    if (!(root instanceof ShadowRoot || root instanceof Document)) return true;
    const rect = DOMRect.fromRect(context.anchorRect);
    const anchor = { contextElement: context.anchorElement, getBoundingClientRect: () => rect };
    const target = unifiedMenu.controller.normalizeWorkspaceTreeEntry(entry);
    if (target.kind === "unsupported") return true;
    removeScrollListener.current?.();
    closeReason.current = undefined;
    const onScroll = () => {
      if (performance.now() < ignoreScrollUntil) return;
      cleanup();
      setMenu(current => current?.anchor === anchor ? { ...current, open: false } : current);
    };
    const cleanup = () => {
      if (removeScrollListener.current !== cleanup) return;
      removeScrollListener.current = undefined;
      if (root instanceof ShadowRoot) root.removeEventListener("scroll", onScroll, true);
    };
    if (root instanceof ShadowRoot) root.addEventListener("scroll", onScroll, true);
    removeScrollListener.current = cleanup;
    setMenu({ target, path, root, anchor, cleanup, config: unifiedMenu, owner, open: true });
    return true;
  };
  const releaseTree = useCallback((element: HTMLElement | null) => {
    if (element === null) removeScrollListener.current?.();
  }, []);
  const { model } = useFileTree({
    composition: {
      contextMenu: {
        triggerMode: "both",
        buttonVisibility: "when-needed",
        onOpen: (item, context) => {
          const path = item.path;
          if (unifiedOpen.current(entriesByPathRef.current.get(path), path, context)) return;
          const show = showNativeMenuRef.current;
          if (!show) return;
          context.close();
          if (item.kind !== "file") return;
          const entry = entriesByPathRef.current.get(item.path.replace(/\/$/, ""));
          const actions = fileActionsRef.current ?? [];
          if (!entry || entry.kind !== "file" || actions.length === 0) return;
          void show(actions.map((action) => ({
            type: "item", id: action.id, label: action.label, onSelect: () => action.run(entry),
          })), { point: { x: context.anchorRect.left, y: context.anchorRect.bottom } });
        },
        render: (item, context) => {
          if (showNativeMenuRef.current) return null;
          if (item.kind !== "file") return null;
          const entry = entriesByPathRef.current.get(item.path.replace(/\/$/, ""));
          const actions = fileActionsRef.current ?? [];
          if (!entry || entry.kind !== "file" || actions.length === 0) return null;
          return buildFileContextMenu(entry, actions, () => context.close());
        },
      },
    },
    density: "compact",
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: true,
    initialExpansion: 1,
    onSelectionChange: (selectedPaths) => {
      const path = selectedPaths.at(-1)?.replace(/\/$/, "");
      const entry = path ? entriesByPathRef.current.get(path) : undefined;
      if (entry?.kind === "file" && !syncingSelection.current) onOpenFileRef.current(entry);
    },
    paths: [],
    search: false,
    unsafeCSS: TREE_CSS,
  });
  const search = useFileTreeSearch(model);

  useEffect(() => model.resetPaths(paths), [model, paths]);

  useEffect(() => {
    const selected = model.getItem(selectedPath);
    if (!selected) return;
    syncingSelection.current = enabled;
    try {
      for (const path of model.getSelectedPaths()) model.getItem(path)?.deselect();
      selected.select();
    } finally {
      syncingSelection.current = false;
    }
  }, [model, paths, selectedPath, enabled]);

  const menuConfig = unifiedMenu ?? menu?.config;
  const editorState = useFileActionEditorState(menuConfig?.controller, menu?.target);

  return (
    <aside
      ref={releaseTree}
      className={cn("flex h-full min-h-0 w-40 shrink-0 flex-col border-r border-border bg-muted/20", className)}
      data-workspace-file-tree
      data-workspace-file-count={entries.length}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1.5">
        <InputGroup className="h-7 min-w-0 flex-1 bg-background">
          <InputGroupAddon align="inline-start"><Search /></InputGroupAddon>
          <InputGroupInput
            aria-label={`Search ${workspaceName} files`}
            placeholder="Search files"
            value={search.value}
            onChange={(event) => {
              const value = event.target.value;
              if (value.trim()) search.setValue(value);
              else search.close();
            }}
          />
        </InputGroup>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh workspace files"
          onClick={() => void query.refetch()}
        >
          <RefreshCw className={cn(query.isFetching && "animate-spin")} />
        </Button>
      </div>
      {query.isError ? (
        <p role="alert" className="p-3 text-xs text-dls-secondary">Could not load workspace files. Use Refresh to try again.</p>
      ) : (
        <FileTree
          model={model}
          aria-label={`${workspaceName} files`}
          className="min-h-0 flex-1 overflow-hidden"
          style={{ ["--trees-fg-override" as string]: "var(--foreground)" }}
        />
      )}
      {menu && menuConfig ? (
        <FileActionMenu
          open={menu.open && menu.owner === owner}
          modal={false}
          target={menu.target}
          controller={menuConfig.controller}
          actions={buildFileActions({ target: menu.target, runtime: menuConfig.controller.runtime, surface: menuConfig.surface, editorState })}
          contentProps={{ anchor: menu.anchor, finalFocus: false }}
          onOpenChange={(open, details) => {
            closeReason.current = details.reason;
            if (!open) menu.cleanup();
            setMenu(current => current?.anchor === menu.anchor ? { ...current, open } : current);
          }}
          onOpenChangeComplete={(open) => {
            if (open) return;
            menu.cleanup();
            if (menu.owner === owner && closeReason.current !== "outside-press" && closeReason.current !== "focus-out") {
              model.getItem(menu.path)?.focus();
              const row = menu.root.querySelector<HTMLElement>(`[data-item-path="${CSS.escape(menu.path)}"]`);
              if (row?.isConnected) row.focus({ preventScroll: true });
            }
            setMenu(current => current?.anchor === menu.anchor ? undefined : current);
          }}
        />
      ) : null}
      {query.data?.truncated ? (
        <p role="status" className="border-t border-border px-2 py-1 text-[10px] text-muted-foreground">This folder has too many files to list. Showing {query.data.items.length.toLocaleString("en-US")} of {query.data.total.toLocaleString("en-US")}.</p>
      ) : null}
      {query.data?.incomplete ? (
        <p role="status" className="border-t border-border px-2 py-1 text-[10px] text-muted-foreground">Some folders could not be read. Check their permissions and refresh.</p>
      ) : null}
    </aside>
  );
}
