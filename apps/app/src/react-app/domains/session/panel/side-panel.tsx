import { BuiltMcpAppPanel } from "../../apps/built-mcp-app-panel";
/** @jsxImportSource react */
import * as React from "react";
import {
  Blocks,
  ArrowLeft,
  ArrowRight,
  Globe,
  Loader2,
  MessagesSquare,
  MonitorSmartphone,
  Maximize2,
  PanelRight,
  PictureInPicture2,
  ShieldOff,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import { useDragControls } from "motion/react";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { AGENT_VIEWPORTS, DEFAULT_AGENT_VIEWPORT, type AgentViewportKey } from "@openwork/browser-tabs";

import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { PanelTab, PanelTabClose, PanelTabItem, PanelTabList } from "@/components/panel-tabs";
import { SidePaneCard, SidePanePage, SidePaneTabs, SidePaneTitlebar, SidePaneToolbar } from "@/react-app/design-system/side-pane-frame";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TaskRecovery } from "@/components/chat/task-recovery";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { ArtifactIcon } from "../artifacts/artifact-icon";
import { AppArtifact } from "../../apps/app-artifact";
import { ArtifactPanel } from "../artifacts/artifact-panel";
import type { ArtifactFileService } from "../artifacts/artifact-file-service";
import { RemoteThreadPanel } from "../remote-threads/remote-thread-panel";
import {
  type BrowserPanelTab,
  usePanelTabStore,
  type PanelTab as PanelTabEntry,
  useActivePanelTab,
  useSessionPanelState,
} from "./panel-tab-store";
import { useControlAction, type OpenworkControlAction } from "../../../shell/control/control-provider";
import { openTargetFromWorkspaceFile, type OpenTarget } from "../artifacts/open-target";
import type { OpenTargetFileActions, OpenTargetOptions } from "@/lib/target-provider";

const WorkspaceFileTree = React.lazy(() =>
  import("../artifacts/workspace-file-tree").then((module) => ({ default: module.WorkspaceFileTree })),
);
import { useSidePanelTabs } from "./use-side-panel-tabs";
import { handlePanelEscape, PanelEmpty } from "./panel-empty";
import type { EmptyPanelView } from "./files-rail";
import {
  getElectronBrowser,
  getNativeMenuPoint,
  hasNativeBrowserOccluder,
} from "./utils";
import { computeBrowserBounds, createBrowserBoundsSync, observeBrowserBounds } from "./browser-bounds-sync";
import type { BrowserPresentationMode } from "./browser-presentation-store";
import { chooseTabPageSize } from "./agent-viewport";
import { useDesktopFeature } from "../status/use-desktop-feature";
import { markFeatureUsed } from "@/app/lib/den";
import { browserAddressDestination } from "./browser-address-input";

export type BrowserPresentationControls = {
  onPresent: (mode: BrowserPresentationMode) => void;
};

type SidePanelProps = OpenTargetFileActions & {
  sessionId: string;
  client: OpenworkServerClient | null;
  workspaceId: string | null;
  workspaceRoot: string;
  onOpenTarget?: (target: OpenTarget, options?: OpenTargetOptions) => void;
  isLocalWorkspace?: boolean;
  runPages?: boolean;
  fileService?: ArtifactFileService | null;
  onClose: () => void;
  onOpenExtensions?: () => void;
  emptyView: EmptyPanelView;
  onShowEmptyChooser: () => void;
  onOpenFiles: () => void;
  compactChrome?: boolean;
  titlebar?: boolean;
  files?: OpenTarget[];
  onOpenFile?: (target: OpenTarget) => void;
  onOpenBrowser?: () => void;
  browserPresentation?: BrowserPresentationControls;
  browserShownElsewhere?: boolean;
  onOpenRemoteTask?: (threadKey: string) => void;
};

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    getElectronBrowser()?.hide?.();
  });
}

const pageSizes = Object.keys(AGENT_VIEWPORTS).filter((key): key is AgentViewportKey => Object.hasOwn(AGENT_VIEWPORTS, key));

function PageSizeMenu({ tabId, viewport }: { tabId: string; viewport: { key: AgentViewportKey; scale: number } | null }) {
  const active = viewport?.key ?? DEFAULT_AGENT_VIEWPORT;
  const fixed = !AGENT_VIEWPORTS[active].fitsPanel;
  return (
    <PublicPart path="session.panel.browser.pageSize" value={{ Icon: MonitorSmartphone, viewport: active, fixed }}>
      {({ Icon }) => (
        <Popover>
          <PopoverTrigger
            render={(
              <Button variant="ghost" size={fixed ? "sm" : "icon-sm"} className={fixed ? "h-6 shrink-0 px-2 text-xs text-muted-foreground" : "shrink-0"}
                aria-label={`Page size: ${AGENT_VIEWPORTS[active].label}. Change it`} data-testid="browser-page-size">
                {fixed ? `${AGENT_VIEWPORTS[active].label}${viewport && viewport.scale < 1 ? ` · ${Math.round(viewport.scale * 100)}%` : ""}` : <Icon />}
              </Button>
            )}
          />
          <PopoverContent align="end" side="bottom" sideOffset={8} className="w-64 gap-0 p-1">
            <PublicPart path="session.panel.browser.pageSize.hint" value={{
              label: "Pages show at the panel's width, like any website. Pick a fixed size to check a phone, tablet or desktop layout.",
            }}>
              {({ label }) => <p className="px-2 pb-1.5 pt-1 text-xs text-muted-foreground">{label}</p>}
            </PublicPart>
            {pageSizes.map((key) => (
              <PublicPart key={key} path="session.panel.browser.pageSize.option"
                value={{ label: AGENT_VIEWPORTS[key].label, viewport: key, selected: key === active }}>
                {({ label }) => (
                  <button type="button" aria-pressed={key === active} data-testid={`browser-page-size-${key}`}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted aria-pressed:bg-muted"
                    onClick={() => chooseTabPageSize(tabId, key)}>
                    <span className="font-medium">{label}</span>
                    <span className="text-muted-foreground">
                      {AGENT_VIEWPORTS[key].fitsPanel ? "Fits the panel" : `${AGENT_VIEWPORTS[key].width} × ${AGENT_VIEWPORTS[key].height}`}
                    </span>
                  </button>
                )}
              </PublicPart>
            ))}
          </PopoverContent>
        </Popover>
      )}
    </PublicPart>
  );
}

const MARKDOWN_PRIMITIVE_ARTIFACT_CONTENT = `# Artifact Markdown Proof

The artifact preview keeps **outside-chat Markdown** readable with inline \`surface renderer\`, a fenced code block, and [OpenWork](https://openworklabs.com).

\`\`\`ts
const surface = "shared markdown primitive";
console.log(surface);
\`\`\`

\`\`\`mermaid
flowchart LR
  ArtifactStart[Artifact Mermaid Start] --> ArtifactFinish[Artifact Mermaid Finish]
\`\`\``;

const STANDALONE_MERMAID_ARTIFACT_CONTENT = `flowchart TD
  StandaloneStart[Standalone Mermaid] --> StandaloneFinish[Rendered artifact]`;

type SidePanelTabProps = {
  tab: PanelTabEntry;
  active: boolean;
  onSelect: (tabId: string) => void;
  onClose: (tab: PanelTabEntry) => void;
};

export function BrowserTabIcon({ tab }: { tab: BrowserPanelTab }) {
  const loading = tab.status === "loading";
  return (
    <PublicPart path="session.panel.tabs.item.browserSymbol" value={{ loading, hasFavicon: Boolean(tab.favicon), Icon: Globe }}>
      {({ Icon }) => tab.favicon
        ? <img src={tab.favicon} alt="" className="size-3.5 shrink-0 rounded-[2px]" />
        : loading ? <Loader2 className="animate-spin" /> : <Icon />}
    </PublicPart>
  );
}

function SidePanelTab({ tab, active, onSelect, onClose }: SidePanelTabProps) {
  const dragControls = useDragControls();
  const tabRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (active) {
      tabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [active]);

  const showBrowserTabContextMenu = (point?: { clientX: number; clientY: number }) => {
    void getElectronBrowser()?.showTabContextMenu?.(
      tab.id,
      getNativeMenuPoint(tabRef.current, point),
    );
  };

  return (
    <PublicPart path="session.panel.tabs.item" value={{ kind: tab.type, selected: active }}>
      <PanelTabItem
        value={tab.id}
        id={tab.id}
        dragControls={tab.type === "browser" ? dragControls : undefined}
        onContextMenu={tab.type === "browser" ? (event: React.MouseEvent<HTMLDivElement>) => {
          event.preventDefault();
          event.stopPropagation();
          showBrowserTabContextMenu({ clientX: event.clientX, clientY: event.clientY });
        } : undefined}
        onMouseDown={(event: React.MouseEvent<HTMLDivElement>) => {
          if (event.button === 1) event.preventDefault();
        }}
        onAuxClick={(event: React.MouseEvent<HTMLDivElement>) => {
          if (event.button !== 1) return;
          event.preventDefault();
          onClose(tab);
        }}
      >
        <div ref={tabRef} className="relative" data-browser-shortcut-tab={tab.type === "browser" ? tab.id : undefined}>
          <PanelTab
            active={active}
            onClick={() => onSelect(tab.id)}
            onPointerDown={tab.type === "browser" ? (event) => {
              if (event.button !== 0) {
                return;
              }

              dragControls.start(event);
            } : undefined}
            onKeyDown={tab.type === "browser" ? (event: React.KeyboardEvent<HTMLButtonElement>) => {
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
                return;
              }

              event.preventDefault();
              showBrowserTabContextMenu();
            } : undefined}
            title={tab.label}
            aria-label={`Select tab: ${tab.label}`}
          >
            {tab.type === "browser" ? <BrowserTabIcon tab={tab} /> : (tab.type === "app" || tab.type === "mcp-app") ? <Blocks /> : tab.type === "remote-thread" ? <MessagesSquare /> : (
              <ArtifactIcon type={tab.preview} />
            )}
            <span className="min-w-0 flex-1 truncate text-left">{tab.label}</span>
          </PanelTab>
          <PublicPart path="session.panel.tabs.item.close" value={{ kind: tab.type, selected: active }}>
            <PanelTabClose
              active={active}
              label={tab.label}
              onClose={() => onClose(tab)}
            />
          </PublicPart>
        </div>
      </PanelTabItem>
    </PublicPart>
  );
}

type BrowserPanelContentProps = {
  sessionId: string;
  tab: BrowserPanelTab;
  onClose: () => void;
  presentation?: BrowserPresentationControls & { mode: "side" | "fullscreen" | "window" };
};

export function BrowserModeButtons({ mode, onPresent }: NonNullable<BrowserPanelContentProps["presentation"]>) {
  return (
    <>
      {mode !== "side" ? (
        <PublicPart path="session.panel.browser.presentation.side"
          value={{ label: "Open beside chat", Icon: PanelRight }}>
          {({ label, Icon }) => (
            <Tooltip>
              <TooltipTrigger render={(
                <Button variant="ghost" size="icon-sm" aria-label={label} data-testid="browser-mode-side" onClick={() => onPresent("side")}>
                  <Icon />
                </Button>
              )} />
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          )}
        </PublicPart>
      ) : null}
      {mode !== "window" ? (
        <PublicPart path="session.panel.browser.presentation.floating"
          value={{ label: "Pop out browser", title: "Pop out into its own window", Icon: PictureInPicture2 }}>
          {({ label, title, Icon }) => (
            <Tooltip>
              <TooltipTrigger render={(
                <Button variant="ghost" size="icon-sm" aria-label={label} data-testid="browser-mode-float" onClick={() => onPresent("floating")}>
                  <Icon />
                </Button>
              )} />
              <TooltipContent>{title}</TooltipContent>
            </Tooltip>
          )}
        </PublicPart>
      ) : null}
      {mode === "side" ? (
        <PublicPart path="session.panel.browser.presentation.fullscreen"
          value={{ label: "Full screen", Icon: Maximize2 }}>
          {({ label, Icon }) => (
            <Tooltip>
              <TooltipTrigger render={(
                <Button variant="ghost" size="icon-sm" aria-label={label} data-testid="browser-mode-fullscreen" onClick={() => onPresent("fullscreen")}>
                  <Icon />
                </Button>
              )} />
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          )}
        </PublicPart>
      ) : null}
    </>
  );
}

export function BrowserPanelContent({
  sessionId,
  tab,
  onClose,
  presentation,
}: BrowserPanelContentProps) {
  const isAvailable = Boolean(getElectronBrowser());
  const addressSearch = useDesktopFeature("browserAddressSearch");
  const suspended = tab.status === "suspended";
  const busy = tab.status === "suspending" || tab.status === "restoring";
  const pageFailure = tab.loadError?.code === "page_load_failed" ? tab.loadError : null;
  const blockedSite = tab.loadError?.code === "blocked_by_organization" ? tab.loadError : null;
  const [urlInput, setUrlInput] = React.useState(tab.url);
  useLayoutProtection(isAvailable && urlInput !== tab.url);
  const urlFocusedRef = React.useRef(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const urlInputRef = React.useRef<HTMLInputElement>(null);
  const [failure, setFailure] = React.useState<{ owner: string; title: string; details: string } | null>(null);
  const failureOwner = JSON.stringify([sessionId, tab.id]);
  const reportFailure = React.useCallback((title: string, error: unknown) => {
    setFailure({ owner: failureOwner, title, details: error instanceof Error ? error.message : String(error) });
  }, [failureOwner]);

  React.useEffect(() => {
    if (!urlFocusedRef.current) {
      setUrlInput(tab.url);
    }
  }, [tab.id, tab.url]);

  const navigate = React.useCallback(async () => {
    try {
      const destination = addressSearch ? browserAddressDestination(urlInput) : urlInput;
      await getElectronBrowser()?.navigate?.(destination);
      if (addressSearch) markFeatureUsed("browserAddressSearch");
    } catch (error) {
      reportFailure("Could not open this page. Check the address and try again.", error);
    }
  }, [addressSearch, urlInput, reportFailure]);
  const extendedOccluders = presentation !== undefined;

  const back = React.useCallback(() => {
    void getElectronBrowser()?.back?.().catch((error: unknown) => {
      reportFailure("Could not go back. Try again.", error);
    });
  }, [reportFailure]);

  const forward = React.useCallback(() => {
    void getElectronBrowser()?.forward?.().catch((error: unknown) => {
      reportFailure("Could not go forward. Try again.", error);
    });
  }, [reportFailure]);

  const reload = React.useCallback(() => {
    const browser = getElectronBrowser();
    void (suspended ? browser?.selectTab?.(tab.id) : browser?.reload?.())?.catch((error: unknown) => {
      reportFailure("Could not reload this page. Try again.", error);
    });
  }, [suspended, tab.id, reportFailure]);

  const handleUrlKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void navigate();
      urlInputRef.current?.blur();
    } else if (addressSearch && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setUrlInput(tab.url);
      urlInputRef.current?.blur();
    }
  }, [addressSearch, navigate, tab.url]);

  React.useLayoutEffect(() => {
    const browser = getElectronBrowser();
    const content = contentRef.current;

    if (!browser || !content || !isAvailable) {
      browser?.hide?.();
      return;
    }

    const view = content.ownerDocument.defaultView ?? window;
    let disposed = false;
    let ready = false;
    let watcher: ReturnType<typeof observeBrowserBounds> | null = null;
    const boundsSync = createBrowserBoundsSync(
      browser,
      sessionId,
      (error) => {
        reportFailure("Could not show the browser. Try reopening this tab.", error);
      },
      view === window ? undefined : "window",
      () => {
        if (ready && !disposed) watcher?.schedule();
      },
    );

    const syncBounds = () => {
      if (!ready || disposed) return;
      const bounds = computeBrowserBounds(content);
      const occluded = hasNativeBrowserOccluder({
        bounds,
        exclude: extendedOccluders ? content.closest("[data-browser-fullscreen-dialog]") : null,
        doc: content.ownerDocument,
        extendedOccluders,
      });
      boundsSync.sync(bounds, view.devicePixelRatio, occluded);
    };

    watcher = observeBrowserBounds({
      content,
      view,
      extendedOccluders,
      onSync: syncBounds,
      onInvalidate: () => boundsSync.invalidate(),
    });

    const resetNativeView = async () => {
      await browser.hide?.({ preserveShortcutFocus: true });

      if (disposed) {
        return;
      }

      ready = true;
      watcher?.schedule();
    };

    void resetNativeView();

    return () => {
      disposed = true;
      watcher?.dispose();
      boundsSync.dispose();
    };
  }, [isAvailable, sessionId, reportFailure, extendedOccluders]);

  return (
    <PublicPart path="session.panel.browser" value={{ mode: presentation?.mode ?? "side", available: isAvailable, suspended, busy }}>
      {failure?.owner === failureOwner ? (
        <PublicPart path="session.panel.browser.failure" value={{ kind: "command" }}>
          <div className="shrink-0 px-3 py-2">
            <TaskRecovery compact title={failure.title} technicalDetails={failure.details} actions={
              <PublicPart path="session.panel.browser.failure.dismiss" value={{ label: "Dismiss" }}>
                {({ label }) => <Button variant="ghost" size="xs" onClick={() => setFailure(null)}>{label}</Button>}
              </PublicPart>
            } />
          </div>
        </PublicPart>
      ) : null}
      <PublicPart path="session.panel.browser.toolbar" value={{ available: isAvailable }}>
        <SidePaneToolbar>
          {isAvailable ? (
            <div data-browser-shortcut-tab={tab.id} className="flex min-w-0 flex-1 items-center gap-1">
              <PublicPart path="session.panel.browser.back"
                value={{ label: "Go back", title: "Back", Icon: ArrowLeft, disabled: suspended || busy || !tab.canGoBack }}>
                {({ label, title, Icon, disabled }) => (
                  <Tooltip>
                    <TooltipTrigger render={(
                      <Button variant="ghost" size="icon-sm" onClick={back} disabled={disabled} aria-label={label}>
                        <Icon />
                      </Button>
                    )} />
                    <TooltipContent>{title}</TooltipContent>
                  </Tooltip>
                )}
              </PublicPart>
              <PublicPart path="session.panel.browser.forward"
                value={{ label: "Go forward", title: "Forward", Icon: ArrowRight, disabled: suspended || busy || !tab.canGoForward }}>
                {({ label, title, Icon, disabled }) => (
                  <Tooltip>
                    <TooltipTrigger render={(
                      <Button variant="ghost" size="icon-sm" onClick={forward} disabled={disabled} aria-label={label}>
                        <Icon />
                      </Button>
                    )} />
                    <TooltipContent>{title}</TooltipContent>
                  </Tooltip>
                )}
              </PublicPart>
              <PublicPart path="session.panel.browser.reload"
                value={{ label: "Reload page", title: "Reload", Icon: RotateCw, disabled: busy, loading: tab.status === "loading" || busy }}>
                {({ label, title, Icon, disabled, loading }) => (
                  <Tooltip>
                    <TooltipTrigger render={(
                      <Button variant="ghost" size="icon-sm" onClick={reload} disabled={disabled} aria-label={label}>
                        {loading ? <Loader2 className="animate-spin" /> : <Icon />}
                      </Button>
                    )} />
                    <TooltipContent>{title}</TooltipContent>
                  </Tooltip>
                )}
              </PublicPart>
              <PublicPart path="session.panel.browser.address" value={{
                placeholder: addressSearch ? "Search Google or enter an address" : "Enter URL...",
                Icon: Globe, disabled: suspended || busy, search: addressSearch,
              }}>
                {({ placeholder, Icon, disabled }) => (
                  <InputGroup className="mx-1 h-7 flex-1 rounded-md">
                    <InputGroupInput
                      ref={urlInputRef}
                      type="text"
                      className="h-7"
                      value={urlInput}
                      disabled={disabled}
                      onChange={(event) => setUrlInput(event.target.value)}
                      onKeyDown={handleUrlKeyDown}
                      onFocus={() => {
                        urlFocusedRef.current = true;
                        urlInputRef.current?.select();
                      }}
                      onBlur={() => {
                        urlFocusedRef.current = false;
                      }}
                      aria-label={addressSearch ? "Search Google or enter an address" : "Website address"}
                      placeholder={placeholder}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <InputGroupAddon align="inline-start" className="ps-2">
                      <Icon />
                    </InputGroupAddon>
                  </InputGroup>
                )}
              </PublicPart>
              <PageSizeMenu tabId={tab.id} viewport={tab.agentViewport ?? null} />
              {tab.siteToolCount > 0 ? (
                <PublicPart path="session.panel.browser.siteTools" value={{ count: tab.siteToolCount }}>
                  <Popover>
                    <PopoverTrigger
                      render={(
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 shrink-0 rounded-md bg-muted/60 px-2 text-[11px] font-medium"
                          aria-label={`${tab.siteToolCount} site ${tab.siteToolCount === 1 ? "tool" : "tools"} available; inspect site tools and activity`}
                        >
                          {tab.siteToolCount} {tab.siteToolCount === 1 ? "tool" : "tools"}
                        </Button>
                      )}
                    />
                    <PopoverContent align="end" side="bottom" sideOffset={8} className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-0">
                      <div className="border-b border-border px-4 py-3">
                        <p className="text-sm font-semibold">Site tools</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Actions offered by this page. Review the website and the requested action before allowing it.
                        </p>
                      </div>
                      <div className="max-h-64 overflow-y-auto px-4 py-2">
                        {(tab.siteTools ?? []).map((tool) => (
                          <PublicPart key={`${tool.origin}:${tool.name}`} path="session.panel.browser.siteTools.entry" value={{ readOnly: tool.readOnly }}>
                            <div className="border-b border-border/60 py-2 last:border-b-0">
                              <div className="flex items-center justify-between gap-3">
                                <p className="min-w-0 truncate text-xs font-medium">{tool.title || tool.name}</p>
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {tool.readOnly ? "Site says read-only" : "May change data"}
                                </span>
                              </div>
                              <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{tool.name}</p>
                              <p className="truncate text-[10px] text-muted-foreground">{tool.origin}</p>
                            </div>
                          </PublicPart>
                        ))}
                      </div>
                      {(tab.siteToolActivity ?? []).length > 0 ? (
                        <PublicPart path="session.panel.browser.siteTools.activity" value={{ count: tab.siteToolActivity.length }}>
                          <div className="border-t border-border px-4 py-3">
                            <p className="mb-1.5 text-xs font-semibold">Recent activity</p>
                            {(tab.siteToolActivity ?? []).slice(0, 5).map((activity, index) => (
                              <div key={`${activity.at}:${activity.name}:${index}`} className="flex items-center justify-between gap-3 py-1 text-[10px]">
                                <span className="min-w-0 truncate font-mono">{activity.name}</span>
                                <span className={activity.status === "completed" ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>
                                  {activity.status === "completed" ? "Returned" : activity.code || "Failed"}
                                </span>
                              </div>
                            ))}
                            <p className="mt-1 text-[10px] text-muted-foreground">Arguments and results are not retained in this activity view.</p>
                          </div>
                        </PublicPart>
                      ) : null}
                    </PopoverContent>
                  </Popover>
                </PublicPart>
              ) : null}
            </div>
          ) : (
            <PublicPart path="session.panel.browser.unavailable" value={{ label: "Browser panel is only available in the desktop app." }}>
              {({ label }) => <p className="px-2 text-sm text-muted-foreground">{label}</p>}
            </PublicPart>
          )}
          {isAvailable && presentation && presentation.mode !== "fullscreen" ? <BrowserModeButtons {...presentation} /> : null}
          {presentation?.mode === "fullscreen" || presentation?.mode === "window" ? null : (
            <PublicPart path="session.panel.close" value={{ label: "Close panel", Icon: X }}>
              {({ label, Icon }) => (
                <Button variant="ghost" size="icon-sm" onClick={onClose} title={label} aria-label={label}>
                  <Icon />
                </Button>
              )}
            </PublicPart>
          )}
        </SidePaneToolbar>
      </PublicPart>
      {tab.loadError && !pageFailure && !blockedSite ? (
        <PublicPart path="session.panel.browser.failure" value={{ kind: "tab" }}>
          <div data-browser-shortcut-tab={tab.id} role="alert" className="shrink-0 border-b border-border bg-muted px-3 py-2 text-xs">
            {tab.loadError.message}
          </div>
        </PublicPart>
      ) : null}
      <PublicPart path="session.panel.browser.surface" value={{ suspended, blocked: Boolean(blockedSite), failed: Boolean(pageFailure) }}>
        <SidePanePage>
          {isAvailable ? (
            <div ref={contentRef} data-browser-shortcut-tab={tab.id} className={`h-full overflow-hidden${tab.agentViewport ? " bg-muted" : ""}`}>
              {blockedSite && !suspended ? (
                <BlockedSitePage url={blockedSite.url} message={blockedSite.message} errorDescription={blockedSite.errorDescription} />
              ) : pageFailure && !suspended ? (
                <PublicPart path="session.panel.browser.failure" value={{ kind: "page" }}>
                  <div className="flex h-full items-center justify-center p-6" data-testid="browser-page-load-error">
                    <TaskRecovery
                      compact
                      title={pageFailure.message}
                      technicalDetails={`${pageFailure.errorDescription} (${pageFailure.errorCode})\n${pageFailure.url}`}
                      actions={
                        <PublicPart path="session.panel.browser.retry" value={{ label: "Reload", disabled: tab.status === "loading" || busy, suspended: false }}>
                          {({ label, disabled }) => <Button variant="outline" size="sm" disabled={disabled} onClick={reload}>{label}</Button>}
                        </PublicPart>
                      }
                    />
                  </div>
                </PublicPart>
              ) : suspended ? (
                <PublicPart path="session.panel.browser.suspended" value={{}}>
                  <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                    <p className="text-sm font-medium">Tab suspended</p>
                    <p className="text-sm text-muted-foreground">Reload opens the saved URL, not the previous page state.</p>
                    <PublicPart path="session.panel.browser.retry" value={{ label: "Reload", disabled: false, suspended: true }}>
                      {({ label }) => <Button variant="outline" size="sm" onClick={reload}>{label}</Button>}
                    </PublicPart>
                  </div>
                </PublicPart>
              ) : null}
            </div>
          ) : null}
        </SidePanePage>
      </PublicPart>
    </PublicPart>
  );
}


export function SidePanel({
  sessionId,
  client,
  workspaceId,
  workspaceRoot,
  onOpenTarget,
  isLocalWorkspace,
  runPages,
  fileService,
  unifiedFileActionsEnabled,
  fileActionController,
  onClose,
  onOpenExtensions,
  emptyView,
  onShowEmptyChooser,
  onOpenFiles,
  browserPresentation,
  browserShownElsewhere = false,
  onOpenRemoteTask,
  compactChrome = false,
  titlebar = false,
  files,
  onOpenFile,
  onOpenBrowser,
}: SidePanelProps) {
  const { tabs } = useSessionPanelState(sessionId);
  const activeTab = useActivePanelTab(sessionId);
  const isBrowserAvailable = Boolean(getElectronBrowser());

  const { createTab, closeTab, selectTab, reorderTabs } = useSidePanelTabs(sessionId);

  const seedArtifactOverflowControlAction = React.useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.artifact_tabs.seed_overflow",
      label: "Seed artifact tab overflow eval data",
      description: "Create many markdown artifacts and open them in the right-side artifact tab strip.",
      sideEffect: "mutation",
      disabled: !client || !workspaceId,
      args: [
        { name: "count", type: "number", description: "Number of artifact tabs to create." },
        { name: "longNameLast", type: "boolean", description: "Give the last (active) artifact a very long filename to exercise header truncation." },
      ],
      previewArgs: { count: 18 },
      execute: async (args) => {
        if (!client || !workspaceId) return { ok: false, error: "Workspace client is not ready." };

        let count = 18;
        if (args && typeof args === "object" && "count" in args && typeof args.count === "number") {
          count = Math.max(12, Math.min(30, Math.floor(args.count)));
        }
        const longNameLast = Boolean(args && typeof args === "object" && "longNameLast" in args && args.longNameLast);

        const targets: OpenTarget[] = [];
        const store = usePanelTabStore.getState();

        for (let index = 1; index <= count; index += 1) {
          const padded = String(index).padStart(2, "0");
          const baseName = longNameLast && index === count
            ? `openwork-self-managed-subscription-and-licensing-overview-very-long-${padded}`
            : `overflow-tab-${padded}`;
          const value = `artifacts/${baseName}.md`;
          const label = `${baseName}.md`;
          const content = `# Overflow tab ${padded}\n\nGenerated by the artifact tab overflow eval.\n`;

          await client.writeWorkspaceFile(workspaceId, { path: value, content, baseUpdatedAt: null });

          const target: OpenTarget = {
            id: `file:${value}`,
            kind: "file",
            value,
            name: label,
            preview: "markdown",
            confidence: 100,
            reason: "eval",
            exists: true,
            size: content.length,
          };

          targets.push(target);
          store.openTab(sessionId, {
            id: target.id,
            type: "artifact",
            label: target.name,
            preview: target.preview,
          });
        }

        store.syncTranscriptArtifacts(sessionId, targets);
        store.selectTab(sessionId, targets[targets.length - 1]?.id ?? "");

        return { ok: true, count: targets.length, activeTabId: targets[targets.length - 1]?.id ?? null };
      },
    };
  }, [client, sessionId, workspaceId]);
  useControlAction(seedArtifactOverflowControlAction);

  const seedMarkdownPrimitiveArtifactControlAction = React.useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.markdown_primitive.seed_artifact",
      label: "Seed markdown primitive artifact proof",
      description: "Create a deterministic markdown artifact and open it in the preview panel.",
      sideEffect: "mutation",
      disabled: !client || !workspaceId,
      execute: async (args) => {
        if (!client || !workspaceId) return { ok: false, error: "Workspace client is not ready." };

        const standalone = Boolean(args && typeof args === "object" && "standalone" in args && args.standalone);
        const value = standalone ? "artifacts/standalone-mermaid-proof.mmd" : "artifacts/markdown-primitive-proof.md";
        const name = standalone ? "standalone-mermaid-proof.mmd" : "markdown-primitive-proof.md";
        const content = standalone ? STANDALONE_MERMAID_ARTIFACT_CONTENT : MARKDOWN_PRIMITIVE_ARTIFACT_CONTENT;
        await client.writeWorkspaceFile(workspaceId, {
          path: value,
          content,
          baseUpdatedAt: null,
        });

        const target: OpenTarget = {
          id: `file:${value}`,
          kind: "file",
          value,
          name,
          preview: "markdown",
          confidence: 100,
          reason: "eval",
          exists: true,
          size: content.length,
        };

        const store = usePanelTabStore.getState();
        store.syncTranscriptArtifacts(sessionId, [target]);
        store.openTab(sessionId, { id: target.id, type: "artifact", label: target.name, preview: target.preview });
        store.selectTab(sessionId, target.id);

        return { ok: true, activeTabId: target.id, path: value };
      },
    };
  }, [client, sessionId, workspaceId]);
  useControlAction(seedMarkdownPrimitiveArtifactControlAction);

  const seedPdfArtifactControlAction = React.useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.artifact_tabs.seed_pdf",
      label: "Seed a PDF artifact",
      description: "Write a small valid PDF and open it as an artifact tab to verify inline PDF rendering.",
      sideEffect: "mutation",
      disabled: !client || !workspaceId,
      execute: async () => {
        if (!client || !workspaceId) return { ok: false, error: "Workspace client is not ready." };

        const pdfBase64 =
          "JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFI+PgplbmRvYmoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PgplbmRvYmoKMyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDIgMCBSL01lZGlhQm94WzAgMCAzMDAgMTQ0XS9SZXNvdXJjZXM8PC9Gb250PDwvRjEgNCAwIFI+Pj4+L0NvbnRlbnRzIDUgMCBSPj4KZW5kb2JqCjQgMCBvYmoKPDwvVHlwZS9Gb250L1N1YnR5cGUvVHlwZTEvQmFzZUZvbnQvSGVsdmV0aWNhPj4KZW5kb2JqCjUgMCBvYmoKPDwvTGVuZ3RoIDQ0Pj4Kc3RyZWFtCkJUCi9GMSAyNCBUZgo3MiA3MCBUZAooT3BlbldvcmsgUERGKSBUagpFVAplbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0MSAwMDAwMCBuIAowMDAwMDAwMzEyIDAwMDAwIG4gCnRyYWlsZXIKPDwvU2l6ZSA2L1Jvb3QgMSAwIFI+PgpzdGFydHhyZWYKNDA2CiUlRU9G";
        const binary = atob(pdfBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

        const value = "artifacts/sample-document.pdf";
        await client.writeWorkspaceBinaryFile(workspaceId, { path: value, data: bytes.buffer, baseUpdatedAt: null });

        const target: OpenTarget = {
          id: `file:${value}`,
          kind: "file",
          value,
          name: "sample-document.pdf",
          preview: "pdf",
          confidence: 100,
          reason: "eval",
          exists: true,
          size: bytes.length,
        };

        const store = usePanelTabStore.getState();
        store.syncTranscriptArtifacts(sessionId, [target]);
        store.openTab(sessionId, { id: target.id, type: "artifact", label: target.name, preview: target.preview });
        store.selectTab(sessionId, target.id);

        return { ok: true, activeTabId: target.id };
      },
    };
  }, [client, sessionId, workspaceId]);
  useControlAction(seedPdfArtifactControlAction);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.key !== "Tab" || tabs.length < 2) {
        return;
      }

      const activeIndex = activeTab ? tabs.findIndex((tab) => tab.id === activeTab.id) : -1;
      if (activeIndex === -1) {
        return;
      }

      event.preventDefault();
      const offset = event.shiftKey ? -1 : 1;
      selectTab(tabs[(activeIndex + offset + tabs.length) % tabs.length].id);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTab, selectTab, tabs]);

  return (
    <TooltipProvider delay={1000}>
      <PublicPart path="session.panel" value={{ selected: activeTab?.type ?? null, count: tabs.length }}>
        <div
          className="flex h-full flex-col"
          onKeyDownCapture={(event) => {
            if (!handlePanelEscape(event.key, onClose)) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {titlebar || !(tabs.length === 1 && (activeTab?.type === "mcp-app" || activeTab?.type === "remote-thread")) ? (
            <SidePaneTitlebar titlebar={Boolean(titlebar)} onClose={onClose}>
              <PublicPart path="session.panel.tabs" value={{ count: tabs.length, detached: false }}>
                <SidePaneTabs titlebar={Boolean(titlebar)}>
                  <PanelTabList
                    values={tabs.map((tab) => tab.id)}
                    onReorder={reorderTabs}
                  >
                    {tabs.map((tab) => (
                      <SidePanelTab
                        key={tab.id}
                        tab={tab}
                        active={tab.id === activeTab?.id}
                        onSelect={selectTab}
                        onClose={closeTab}
                      />
                    ))}
                  </PanelTabList>
                </SidePaneTabs>
              </PublicPart>
              {!activeTab ? <span className="sr-only">Panel destinations</span> : null}
              {activeTab && (isBrowserAvailable || compactChrome) ? (
                <PublicPart path="session.panel.tabs.newTab"
                  value={{ label: compactChrome ? "Choose panel destination" : "New tab", Icon: Plus, chooser: compactChrome }}>
                  {({ label, Icon }) => (
                    <Tooltip>
                      <TooltipTrigger
                        render={(
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => {
                              if (compactChrome) usePanelTabStore.getState().selectTab(sessionId, null);
                              else void createTab();
                            }}
                            aria-label={label}
                          >
                            <Icon />
                          </Button>
                        )}
                      />
                      <TooltipContent>{label}</TooltipContent>
                    </Tooltip>
                  )}
                </PublicPart>
              ) : !activeTab && !titlebar ? (
                <PublicPart path="session.panel.close" value={{ label: "Close panel", Icon: X }}>
                  {({ label, Icon }) => (
                    <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={label}>
                      <Icon />
                    </Button>
                  )}
                </PublicPart>
              ) : null}
            </SidePaneTitlebar>
          ) : null}
          <SidePaneCard titlebar={Boolean(titlebar)}>
            {!activeTab ? (
              <PanelEmpty
                view={emptyView}
                onShowChooser={onShowEmptyChooser}
                onOpenFiles={onOpenFiles}
                compact={compactChrome}
                files={files}
                onOpenFile={onOpenFile}
                fileActionController={unifiedFileActionsEnabled ? fileActionController : undefined}
                workspaceTree={compactChrome && client && workspaceId && onOpenFile ? (
                  <React.Suspense fallback={<div className="h-80 rounded-xl border border-border bg-background" />}>
                    <WorkspaceFileTree
                      client={client}
                      workspaceId={workspaceId}
                      workspaceName={workspaceRoot.split(/[/\\]/).filter(Boolean).pop() ?? "Workspace"}
                      selectedPath=""
                      unifiedMenu={unifiedFileActionsEnabled && fileActionController ? { controller: fileActionController, surface: "working-folder-tree" } : undefined}
                      className="h-80 w-full overflow-hidden rounded-xl border border-border bg-background"
                      onOpenFile={(entry) => {
                        const target = openTargetFromWorkspaceFile(entry.path, { size: entry.size, updatedAt: entry.mtimeMs });
                        if (target) onOpenFile(unifiedFileActionsEnabled ? { ...target, fileScope: "workspace" } : target);
                      }}
                    />
                  </React.Suspense>
                ) : undefined}
                onOpenBrowser={isBrowserAvailable ? onOpenBrowser ?? createTab : undefined}
                onOpenExtensions={onOpenExtensions}
              />
            ) : null}
            {activeTab?.type === "browser" ? (
              browserShownElsewhere ? null : (
                <BrowserPanelContent
                  sessionId={sessionId}
                  tab={activeTab}
                  onClose={onClose}
                  presentation={browserPresentation ? { ...browserPresentation, mode: "side" } : undefined}
                />
              )
            ) : activeTab?.type === "mcp-app" ? (
              <BuiltMcpAppPanel key={activeTab.id} tab={activeTab} onClose={onClose} />
            ) : activeTab?.type === "remote-thread" ? (
              <div className="min-h-0 flex-1 overflow-hidden">
                <RemoteThreadPanel
                  key={activeTab.id}
                  tab={activeTab}
                  onClose={onClose}
                  onExpand={onOpenRemoteTask ? () => {
                    onClose();
                    onOpenRemoteTask(activeTab.threadKey);
                  } : undefined}
                />
              </div>
            ) : activeTab?.type === "app" ? (
              <div className="min-h-0 flex-1 overflow-hidden"><AppArtifact key={activeTab.id} appId={activeTab.appId} revisionId={activeTab.revisionId} receiptId={activeTab.receiptId} onClose={onClose} /></div>
            ) : activeTab?.type === "artifact" ? (
              <div className="min-h-0 flex-1 overflow-hidden">
                <ArtifactPanel
                  sessionId={sessionId}
                  tab={activeTab}
                  client={fileService ?? client}
                  readOnly={Boolean(fileService)}
                  workspaceId={workspaceId}
                  workspaceRoot={workspaceRoot}
                  onOpenTarget={onOpenTarget}
                  isLocalWorkspace={isLocalWorkspace}
                  runPages={runPages}
                  tabNamesFile={Boolean(titlebar && fileService)}
                  unifiedFileActionsEnabled={unifiedFileActionsEnabled}
                  fileActionController={fileActionController}
                  onClose={onClose}
                />
              </div>
            ) : null}
          </SidePaneCard>
        </div>
      </PublicPart>
    </TooltipProvider>
  );
}

function siteHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function BlockedSitePage({ url, message, errorDescription }: { url: string; message: string; errorDescription: string }) {
  return (
    <PublicPart path="session.panel.browser.blocked" value={{}}>
      <div className="flex h-full items-center justify-center p-6" data-testid="browser-blocked-site" role="alert">
        <div className="flex max-w-sm flex-col items-start gap-3">
          <ShieldOff className="size-8 text-muted-foreground" aria-hidden="true" strokeWidth={1.5} />
          <h2 className="text-lg font-medium text-foreground">
            <span className="break-all">{siteHost(url)}</span> is blocked
          </h2>
          <p className="text-sm text-muted-foreground">{message}</p>
          <p className="font-mono text-xs text-muted-foreground">{errorDescription}</p>
        </div>
      </div>
    </PublicPart>
  );
}
