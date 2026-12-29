/** @jsxImportSource react */
import { ArrowLeft, ArrowRight, Search, SquarePen } from "lucide-react";
import type { PartProps } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { resolveExtensionIconSrc } from "../design-system/extension-icon-src";
import { glyph, SourceBoundary, useSourceUI } from "../kernel/modules/composition";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isMacPlatform } from "@/app/utils";
import { t } from "@/i18n";
import { NotificationBell } from "./notification-center";
import { useShellConfig } from "./shell-config";
import { useViewHistory, type HistoryControls } from "./view-history";

export function SidebarBrand({ name }: { name: string }) {
  return <div data-sidebar-brand className="flex h-11 min-w-0 flex-1 items-center gap-1.5 pl-4 pr-1">
    <img src={resolveExtensionIconSrc("/openwork-sidebar-mark.svg")} alt="" className="size-5 shrink-0 object-contain dark:invert" />
    <span className="truncate text-[15px] font-medium tracking-[-0.4px]" title={name}>{name}</span>
  </div>;
}

export function SidebarNewSession({ onCreate, disabled, label = t("session.new_task") }: { onCreate: () => void; disabled?: boolean; label?: string }) {
  const mac = isMacPlatform();
  const change = useSourceUI()?.resolved.newSession;
  const Icon = glyph(change?.icon, SquarePen);
  label = change?.label ?? label;
  return <SidebarMenuItem>
    <SidebarMenuButton type="button" data-sidebar-new-chat data-public-ui="sidebar.newSession" className="text-sidebar-foreground/70"
      aria-label={label} tooltip={disabled ? undefined : label} disabled={disabled} onClick={onCreate}
      aria-keyshortcuts={mac ? "Meta+N" : "Control+N"}>
      <SourceBoundary fallback={<SquarePen className="size-4" />}><Icon className="size-4" /></SourceBoundary>
      <span className="flex-1 truncate">{label}</span>
      <kbd className="ml-auto font-sans text-[11px] text-sidebar-foreground/50 max-lg:hidden pointer-coarse:hidden">
        {mac ? "⌘N" : "Ctrl+N"}
      </kbd>
    </SidebarMenuButton>
  </SidebarMenuItem>;
}

export function SidebarToggle({ surface }: { surface: "sidebar" | "main" }) {
  const { open, openMobile, isMobile } = useSidebar();
  return (
    <SidebarTrigger
      data-sidebar-toggle={surface}
      data-testid={`${surface}-sidebar-toggle`}
      className="size-8! rounded-lg text-muted-foreground transition-colors hover:bg-muted titlebar-no-drag"
      aria-expanded={isMobile ? openMobile : open}
      aria-keyshortcuts={isMacPlatform() ? "Meta+B" : "Control+B"}
      title={`Toggle sidebar (${isMacPlatform() ? "⌘B" : "Ctrl+B"})`}
      onClick={() => {
        if (isMobile) return;
        requestAnimationFrame(() => {
          document.querySelector<HTMLButtonElement>(`[data-sidebar-toggle="${open ? "main" : "sidebar"}"]`)?.focus({ preventScroll: true });
        });
      }}
    />
  );
}

export function SidebarTitlebar({ history }: { history?: HistoryControls }) {
  const views = useViewHistory();
  return (
    <div data-sidebar-titlebar className="window-titlebar mac-window-controls-inset flex shrink-0 items-center gap-1 px-2 titlebar-drag">
      <SidebarToggle surface="sidebar" />
      <HistoryArrows history={history ?? views} />
    </div>
  );
}

export function HistoryArrows({ history, settings }: { history?: HistoryControls; settings?: "titlebar" | "pane" }) {
  if (!history) return null;
  const className = "rounded-lg text-muted-foreground transition-colors hover:bg-muted";
  const embedded = settings === "pane";
  const arrow = (direction: "back" | "forward", { label, Icon, invoke, disabled }: PartProps<"settings.frame.history.back">) => (
    <Button type="button" variant="ghost" size="icon-sm" className={className}
      aria-label={label} title={label} data-conversation-history-control={direction} disabled={disabled} onClick={invoke}>
      <Icon strokeWidth={1.5} />
    </Button>
  );
  return (
    <div className="ml-auto flex shrink-0 gap-0.5 titlebar-no-drag" role="group" aria-label="Navigation history">
      {settings ? <>
        <PublicPart path="settings.frame.history.back" value={{
          embedded, disabled: !history.canGoBack, label: t("common.back"), Icon: ArrowLeft, invoke: () => history.onNavigate("back"),
        }}>
          {props => arrow("back", props)}
        </PublicPart>
        <PublicPart path="settings.frame.history.forward" value={{
          embedded, disabled: !history.canGoForward, label: t("agents.desktop_forward"), Icon: ArrowRight, invoke: () => history.onNavigate("forward"),
        }}>
          {props => arrow("forward", props)}
        </PublicPart>
      </> : <>
        <Button variant="ghost" size="icon-sm" className={className}
          aria-label={t("common.back")} title={t("common.back")}
          data-conversation-history-control="back" disabled={!history.canGoBack} onClick={() => history.onNavigate("back")}>
          <ArrowLeft strokeWidth={1.5} />
        </Button>
        <Button variant="ghost" size="icon-sm" className={className}
          aria-label={t("agents.desktop_forward")} title={t("agents.desktop_forward")}
          data-conversation-history-control="forward" disabled={!history.canGoForward} onClick={() => history.onNavigate("forward")}>
          <ArrowRight strokeWidth={1.5} />
        </Button>
      </>}
    </div>
  );
}

export function SidebarActions({ onOpenSessionSearch }: { onOpenSessionSearch?: () => void }) {
  return (
    <div data-sidebar-actions className="flex shrink-0 items-center gap-0.5 titlebar-no-drag">
      {onOpenSessionSearch ? (
        <Tooltip>
          <TooltipTrigger render={
            <Button variant="ghost" size="icon-sm" className="rounded-lg text-muted-foreground transition-colors hover:bg-muted"
              aria-label={t("workspace_list.search_sessions")}
              aria-keyshortcuts={isMacPlatform() ? "Meta+Shift+F" : "Control+Shift+F"}
              onClick={onOpenSessionSearch}>
              <Search strokeWidth={1.5} />
            </Button>
          } />
          <TooltipContent>{t("workspace_list.search_sessions")} ({isMacPlatform() ? "⌘⇧F" : "Ctrl+Shift+F"})</TooltipContent>
        </Tooltip>
      ) : null}
      <NotificationBell align="start" />
    </div>
  );
}

export function MainSidebarControls({ onOpenSessionSearch }: { onOpenSessionSearch?: () => void }) {
  const history = useViewHistory();
  const { open, isMobile, openMobile } = useSidebar();
  const { config } = useShellConfig();
  if (open && !isMobile) return null;
  return (
    <div className="flex shrink-0 items-center gap-1 titlebar-no-drag">
      <SidebarToggle surface="main" />
      {!openMobile && <HistoryArrows history={history} />}
      {isMobile && openMobile ? (
        <div aria-hidden="true" className="flex gap-0.5">
          {onOpenSessionSearch ? <span className="size-8" /> : null}
          {config.notifications ? <span className="size-8" /> : null}
        </div>
      ) : <SidebarActions onOpenSessionSearch={onOpenSessionSearch} />}
    </div>
  );
}
