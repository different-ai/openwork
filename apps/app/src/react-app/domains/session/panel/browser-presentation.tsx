/** @jsxImportSource react */
import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Globe, Minimize2, PanelRight, PictureInPicture2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { BrowserWindow } from "./browser-window";
import { useFloatingWindow, useScreenFullscreen } from "./floating-window";
import { BrowserPanelContent } from "./side-panel";
import type { BrowserPresentationController } from "./use-browser-presentation";
import { getElectronBrowser } from "./utils";
import { t } from "@/i18n";

type BrowserFullscreenDialogProps = {
  sessionId: string;
  controller: BrowserPresentationController;
};

function BrowserFullscreenDialog({ sessionId, controller }: BrowserFullscreenDialogProps) {
  const exitRef = React.useRef<HTMLButtonElement>(null);
  const { tab, status, needsYou, present, exitFullscreen, fullscreenReturnFocus } = controller;
  const open = controller.mode === "fullscreen" && tab !== null;
  useScreenFullscreen(open ? document : null, open, exitFullscreen);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) exitFullscreen(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup
          data-testid="browser-fullscreen-dialog"
          data-browser-fullscreen-dialog=""
          initialFocus={exitRef}
          finalFocus={() => {
            const previous = fullscreenReturnFocus.current;
            fullscreenReturnFocus.current = null;
            return previous?.isConnected && previous.getClientRects().length > 0 ? previous : true;
          }}
          className="fixed inset-0 z-50 flex h-dvh w-dvw flex-col overflow-hidden bg-background text-foreground outline-none data-closed:hidden"
        >
          <TooltipProvider delay={1000}>
            <header className="window-titlebar flex shrink-0 items-center gap-2 border-b border-border px-3 electron:titlebar-drag mac:mac-window-controls-inset windows:pr-[max(0.75rem,calc(100vw_-_env(titlebar-area-x,0px)_-_env(titlebar-area-width,100vw)))] linux:pr-[max(0.75rem,calc(100vw_-_env(titlebar-area-x,0px)_-_env(titlebar-area-width,100vw)))]">
              <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <DialogPrimitive.Title className="text-sm font-medium">{t("settings.browser_title")}</DialogPrimitive.Title>
              <span role="status" className={cn("min-w-0 flex-1 truncate text-xs", needsYou ? "text-amber-11" : "text-muted-foreground")}>
                {status}
              </span>
              <div className="flex shrink-0 items-center gap-1 titlebar-no-drag">
                <Tooltip>
                  <TooltipTrigger
                    render={(
                      <Button variant="ghost" size="icon-sm" aria-label={t("session.open_beside_chat")} data-testid="browser-mode-side" onClick={() => present("side")}>
                        <PanelRight />
                      </Button>
                    )}
                  />
                  <TooltipContent>{t("session.open_beside_chat")}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={(
                      <Button variant="ghost" size="icon-sm" aria-label={t("session.pop_out_browser")} data-testid="browser-mode-float" onClick={() => present("floating")}>
                        <PictureInPicture2 />
                      </Button>
                    )}
                  />
                  <TooltipContent>{t("session.pop_out_into_its_own_window")}</TooltipContent>
                </Tooltip>
                <DialogPrimitive.Close
                  ref={exitRef}
                  render={<Button variant="outline" size="sm" data-testid="browser-fullscreen-exit" />}
                >
                  <Minimize2 />
                  {t("session.exit_full_screen")}
                  <kbd className="ml-1 font-sans text-[11px] text-muted-foreground">esc</kbd>
                </DialogPrimitive.Close>
              </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col">
              {tab ? (
                <BrowserPanelContent
                  sessionId={sessionId}
                  tab={tab}
                  onClose={exitFullscreen}
                  presentation={{ mode: "fullscreen", onPresent: present }}
                />
              ) : null}
            </div>
          </TooltipProvider>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function BrowserPresentationSurfaces({ sessionId, controller }: BrowserFullscreenDialogProps) {
  const { mode, tab, browserTabs, present, focusWindowOnOpen } = controller;
  const poppedOut = controller.enabled && mode === "floating" && tab !== null;
  const slot = useFloatingWindow("browser", poppedOut, {
    title: t("session.browser", { label: tab?.label ?? t("session.new_tab") }),
    width: 1280,
    height: 900,
    onClosed: () => present("side"),
  });

  React.useEffect(() => {
    if (!slot || !focusWindowOnOpen.current) return;
    focusWindowOnOpen.current = false;
    void getElectronBrowser()?.focusWindow?.().catch(() => undefined);
  }, [focusWindowOnOpen, slot]);

  if (!controller.enabled) return null;
  return (
    <>
      {poppedOut && tab && slot ? (
        <BrowserWindow
          slot={slot}
          sessionId={sessionId}
          tab={tab}
          tabs={browserTabs}
          onPresent={(next) => { window.focus(); present(next); }}
        />
      ) : null}
      <BrowserFullscreenDialog sessionId={sessionId} controller={controller} />
    </>
  );
}

export function BrowserRailButton({ controller }: { controller: BrowserPresentationController }) {
  const shown = controller.mode === "side";
  const label = t("session.browser_2", { status: controller.status });
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn(
              "relative rounded-xl transition-colors hover:bg-muted hover:text-foreground",
              shown && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
            )}
            aria-label={label}
            aria-pressed={shown}
            data-testid="session-browser-toggle"
            data-browser-mode={controller.mode}
            onClick={controller.toggle}
          >
            <Globe size={15} />
            {controller.needsYou ? (
              <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-amber-9" data-testid="session-browser-needs-you" aria-hidden="true" />
            ) : null}
          </Button>
        )}
      />
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}
