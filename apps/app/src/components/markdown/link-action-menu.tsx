/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Copy, ExternalLink, Eye, FolderOpen, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { buildFileActions } from "@/components/ui/file-actions/build-file-actions";
import { canPreviewInPanel } from "@/components/ui/file-actions/can-preview-in-panel";
import { FileActionMenu } from "@/components/ui/file-actions/file-action-menu";
import type { FileActionController, FileActionTarget } from "@/components/ui/file-actions/types";
import { t } from "@/i18n";
import { Popover, PopoverContent } from "@/components/ui/popover";

import type { DesktopApplication } from "@/app/lib/desktop";
import { getCachedDesktopHomeDir, getDesktopApplicationsForFile } from "@/app/lib/desktop";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { usePlatform } from "@/react-app/kernel/platform";
import { useOpenTargets, type OpenTargetFileActionController, type OpenTargetOptions } from "@/lib/target-provider";
import { filePathForCopy, nativeFileAction, resolveCollectibleOpenTarget } from "@/react-app/domains/session/artifacts/resolve-open-target";

const noEditorState = () => undefined;
const noEditorSubscription = () => () => {};
const copyText = (value: string) => navigator.clipboard.writeText(value);
const clientlessController: FileActionController = {
  runtime: { runtimeKey: "clientless-markdown", origin: "unknown", desktop: false, workspaceAvailable: false },
  loadCompatibleApps: async () => [],
  copyText,
  async execute(target, intent) {
    try {
      if (target.kind === "reference" && intent.kind === "copy-path") {
        await copyText(target.reference);
        return true;
      }
      if (target.kind === "url" && ["http:", "https:"].includes(new URL(target.url).protocol)) {
        if (intent.kind === "open-url") {
          window.open(target.url, "_blank", "noopener,noreferrer");
          return true;
        }
        if (intent.kind === "copy-link") {
          await copyText(target.url);
          return true;
        }
      }
    } catch {
      toast.error(t("file_actions.action_failed"));
    }
    return false;
  },
};

export function markdownFileActionTarget(controller: OpenTargetFileActionController | undefined, target: OpenTarget, reference?: string): FileActionTarget {
  if (controller) return controller.normalizeTarget(target, reference);
  return target.kind === "url"
    ? { kind: "url", url: target.value, name: target.name }
    : { kind: "reference", reference: reference ?? target.value, name: target.name, preview: target.preview, verification: "unverified" };
}

export type MarkdownFileMenuState = {
  target: FileActionTarget;
  anchor: { getBoundingClientRect: () => DOMRect };
  restoreFocus: () => HTMLElement | false;
  resolution?: Promise<FileActionTarget>;
  owner: string;
};

export function UnifiedLinkActionMenu({ menu, controller, onClose }: {
  menu: MarkdownFileMenuState;
  controller?: OpenTargetFileActionController;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const restoreFocus = useRef(true);
  const { target } = menu;
  const editorState = useSyncExternalStore(controller?.subscribeEditorState ?? noEditorSubscription,
    () => controller?.getEditorState(target), noEditorState);
  const boundController = controller ?? clientlessController;
  const actions = buildFileActions({ target, runtime: boundController.runtime, surface: "markdown", editorState });
  const menuController: FileActionController = {
    ...boundController,
    execute: async (current, intent) => {
      const requiresResolution = intent.kind === "preview" || intent.kind === "save-or-download";
      const resolved = requiresResolution && menu.resolution ? await menu.resolution : current;
      return boundController.execute(resolved, intent);
    },
  };

  return <FileActionMenu
    open={open}
    modal={false}
    target={target}
    controller={menuController}
    actions={actions}
    contentProps={{ anchor: menu.anchor, finalFocus: false }}
    onOpenChange={(next, details) => {
      restoreFocus.current = details.reason !== "outside-press" && details.reason !== "focus-out";
      setOpen(next);
    }}
    onOpenChangeComplete={(next) => {
      if (next) return;
      if (restoreFocus.current) {
        const element = menu.restoreFocus();
        if (element) element.focus({ preventScroll: true });
      }
      onClose();
    }}
  />;
}

type LinkActionMenuProps = {
  target: OpenTarget;
  anchor: HTMLElement;
  onOpenTarget: (target: OpenTarget, options?: OpenTargetOptions) => void;
  onClose: () => void;
};

export function LinkActionMenu({ target, anchor, onOpenTarget, onClose }: LinkActionMenuProps) {
  const platform = usePlatform();
  const [apps, setApps] = useState<DesktopApplication[] | null>(null);
  const [appsLoading, setAppsLoading] = useState(false);
  const { workspaceRoot, isLocalWorkspace, client, workspaceId, sessionId } = useOpenTargets();
  const [homeDir, setHomeDir] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (isLocalWorkspace) {
      void getCachedDesktopHomeDir().then((home) => { if (!cancelled) setHomeDir(home); });
    }
    return () => { cancelled = true; };
  }, [isLocalWorkspace]);
  const [resolvedTarget, setResolvedTarget] = useState<OpenTarget | null>(null);
  useEffect(() => {
    let cancelled = false;
    setResolvedTarget(target.exists === true ? target : null);
    if (target.kind !== "file" || target.exists === true || !client || !workspaceId) return;
    void resolveCollectibleOpenTarget(client, workspaceId, target, sessionId, { search: true })
      .then((found) => { if (!cancelled) setResolvedTarget(found); })
      .catch(() => { if (!cancelled) setResolvedTarget(null); });
    return () => { cancelled = true; };
  }, [target, client, workspaceId, sessionId]);
  const effectiveTarget = resolvedTarget ?? target;
  const canOpenInPanel = effectiveTarget.kind === "file" && canPreviewInPanel({ preview: effectiveTarget.preview, path: effectiveTarget.value });
  const native = isLocalWorkspace && platform.capabilities.revealInFileManager && effectiveTarget.kind === "file"
    ? nativeFileAction(workspaceRoot, effectiveTarget.resolvedPath ?? effectiveTarget.value, { homeDir }) : null;
  const canOpenExternally = native !== null;
  const canLaunch = native?.action === "open" && effectiveTarget.exists === true;
  const nativePath = native?.path;

  const [openedRect] = useState(() => anchor.getBoundingClientRect());
  const positionAnchor = useMemo(() => ({
    contextElement: anchor,
    getBoundingClientRect: () => (anchor.isConnected ? anchor.getBoundingClientRect() : openedRect),
  }), [anchor, openedRect]);

  useEffect(() => {
    if (!canLaunch || !nativePath) return;
    setAppsLoading(true);
    let cancelled = false;
    void (async () => {
      try {
        const result = await getDesktopApplicationsForFile(nativePath);
        if (!cancelled) {
          setApps(result.slice(0, 12));
        }
      } catch {
        if (!cancelled) setApps([]);
      } finally {
        if (!cancelled) setAppsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [canLaunch, nativePath]);

  const handleOpenDefault = () => {
    onOpenTarget(effectiveTarget, { external: true });
    onClose();
  };

  const handleOpenInPanel = () => {
    onOpenTarget(effectiveTarget, { intent: "preview" });
    onClose();
  };

  const handleReveal = () => {
    onOpenTarget(effectiveTarget, { external: true, reveal: true });
    onClose();
  };

  const handleCopyPath = async () => {
    let current = effectiveTarget;
    if (current.exists !== true && client && workspaceId) {
      try {
        const found = await resolveCollectibleOpenTarget(client, workspaceId, target, sessionId, { search: true });
        if (found) {
          current = found;
          setResolvedTarget(found);
        }
      } catch {
      }
    }
    try {
      await navigator.clipboard.writeText(filePathForCopy(current, {
        origin: isLocalWorkspace ? "local" : "remote",
        workspaceRoot,
        homeDir,
      }));
      onClose();
    } catch {
      toast.error("Could not copy the path. Try again.");
    }
  };

  const handleOpenWithApp = (app: DesktopApplication) => {
    if (!canLaunch || !nativePath) return;
    onOpenTarget(effectiveTarget, { external: true, appPath: app.appPath, appName: app.name, nativePath });
    onClose();
  };

  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverContent
        anchor={positionAnchor}
        side="bottom"
        align="start"
        className="w-auto min-w-52 gap-0 rounded-lg p-1 data-open:animate-none data-closed:animate-none"
      >
        {target.kind === "file" ? (
          <Button
            variant="ghost"
            onClick={() => void handleCopyPath()}
            className="w-full justify-start gap-2.5 px-3 py-2 text-sm"
          >
            <Copy className="size-4 shrink-0" />
            Copy path
          </Button>
        ) : null}
        {canLaunch ? (
          <button
            type="button"
            onClick={handleOpenDefault}
            className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/10"
          >
            <ExternalLink className="size-4 shrink-0" />
            Open with default app
          </button>
        ) : null}
        {canOpenInPanel ? (
          <button
            type="button"
            onClick={handleOpenInPanel}
            className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/10"
          >
            <Eye className="size-4 shrink-0" />
            Open in panel
          </button>
        ) : null}
        {canOpenExternally ? (
          <button
            type="button"
            onClick={handleReveal}
            className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/10"
          >
            <FolderOpen className="size-4 shrink-0" />
            {platform.os === "macos" ? "Reveal in Finder" : "Show in folder"}
          </button>
        ) : null}
        {canLaunch && apps && apps.length > 0 ? (
          <>
            <div className="my-1 h-px bg-foreground/5" />
            <div className="max-h-48 overflow-y-auto">
              {apps.map((app) => (
                <button
                  key={app.appPath}
                  type="button"
                  onClick={() => void handleOpenWithApp(app)}
                  className="flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                >
                  {app.icon ? (
                    <img src={app.icon} alt="" className="size-4 shrink-0 object-contain" />
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <span className="truncate">{app.name}</span>
                </button>
              ))}
            </div>
          </>
        ) : appsLoading ? (
          <>
            <div className="my-1 h-px bg-foreground/5" />
            <div className="flex items-center gap-2 px-3 py-1.5 text-sm text-muted-foreground">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              Loading apps…
            </div>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
