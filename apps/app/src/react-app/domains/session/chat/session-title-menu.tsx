import { t } from "@/i18n";
import type { ReactNode } from "react";
import type { Glyph } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { ChevronDown, TextSearch } from "lucide-react";
import { isMacPlatform } from "@/app/utils";
import { Button } from "@/components/ui/button";
import { ActionMenuItems } from "@/components/ui/action-menu-items";
import type { MenuAction } from "@/components/ui/action-menu-model";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { COMPACT_MENU_CONTENT_CLASS } from "../sidebar/compact-menu-style";
import { useSessionFindStore } from "../surface/find-store";

export function SessionTitleFind({ sessionId, main, layoutActive }: { sessionId: string; main: boolean; layoutActive?: boolean }) {
  return (
    <PublicPart path="session.header.menu.find" active={layoutActive} value={{
      label: t("session_management.find_in_conversation"), Icon: TextSearch, main,
      invoke: () => useSessionFindStore.getState().openFind({ sessionId }),
    }}>
      {({ label, Icon, invoke }) => <DropdownMenuItem onClick={invoke}>
        <Icon className="size-4" />{label}
        <DropdownMenuShortcut>{isMacPlatform() ? "⌘F" : "Ctrl+F"}</DropdownMenuShortcut>
      </DropdownMenuItem>}
    </PublicPart>
  );
}

export function SessionTitleMenu({ title, sessionId, actions, leading, main = false, focused = true, onFocus, onOpen, layoutActive }: {
  title: string;
  sessionId?: string | null;
  actions?: readonly MenuAction[];
  leading?: ReactNode;
  main?: boolean;
  focused?: boolean;
  onFocus?: () => void;
  onOpen?: () => void;
  layoutActive?: boolean;
}) {
  const trigger = (Icon: Glyph, label: string) => (
    <DropdownMenuTrigger render={
      <Button variant="ghost" size="sm" className={cn("h-7 min-w-0 max-w-full shrink overflow-hidden gap-1 rounded-lg px-1.5 font-normal text-dls-text titlebar-no-drag", !main && "justify-start")}
        aria-label={label} data-session-header-menu={main || undefined}>
        {leading ? <span className="inline-flex shrink-0 items-center">{leading}</span> : null}
        {main ? <h1 data-session-header-title className="min-w-0 truncate text-[13px] font-medium" title={title}>{title}</h1>
          : <span className={cn("min-w-0 truncate text-[13px]", focused ? "font-medium text-foreground" : "font-normal text-muted-foreground")} title={title}>{title}</span>}
        <Icon className="size-3.5 shrink-0 text-dls-secondary" />
      </Button>
    } />
  );
  return <DropdownMenu onOpenChange={open => { if (open) { onFocus?.(); onOpen?.(); } }}>
    {main ? (
      <PublicPart path="session.header.menu" active={layoutActive} value={{ label: t("session_management.session_menu"), Icon: ChevronDown }}>
        {({ Icon, label }) => trigger(Icon, label)}
      </PublicPart>
    ) : (
      <PublicPart path="session.pane.menu" active={layoutActive} value={{ Icon: ChevronDown, focused }}>
        {({ Icon }) => trigger(Icon, t("session_management.named_session_menu", { title }))}
      </PublicPart>
    )}
    <DropdownMenuContent align="start" className={cn("w-56", COMPACT_MENU_CONTENT_CLASS)}>
      {sessionId ? <SessionTitleFind sessionId={sessionId} main={main} layoutActive={layoutActive} /> : null}
      {sessionId && actions?.length ? <DropdownMenuSeparator /> : null}
      {actions ? <ActionMenuItems actions={actions} variant="dropdown" /> : null}
    </DropdownMenuContent>
  </DropdownMenu>;
}
