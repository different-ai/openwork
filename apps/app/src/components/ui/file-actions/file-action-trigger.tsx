import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import type { FileActionTarget } from "./types";

export function fileActionOverflow(target: FileActionTarget, className?: string) {
  return <DropdownMenuTrigger render={
    <Button type="button" variant="ghost" size="icon-xs" aria-label={t("file_actions.actions_for_file", { name: target.name })} className={className}>
      <MoreHorizontal aria-hidden="true" />
    </Button>
  } />;
}

export function useFileActionTrigger(enabled: boolean, onShow?: () => void, owner?: string) {
  const [open, setOpen] = useState(false);
  const [openOwner, setOpenOwner] = useState(owner);
  const [anchor, setAnchor] = useState<{ getBoundingClientRect: () => DOMRect; contextElement: HTMLElement }>();
  const contextOpen = useRef(false);
  const restoreFocus = useRef(false);
  if (openOwner !== owner || (!enabled && open)) {
    setOpenOwner(owner);
    setOpen(false);
    setAnchor(undefined);
  }

  function openContext(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    if (!enabled) return;
    event.preventDefault();
    event.stopPropagation();
    const source = event.target instanceof Element ? event.target.closest("button") : null;
    const contextElement = source instanceof HTMLElement && event.currentTarget.contains(source) ? source : event.currentTarget;
    const rect = "clientX" in event && (event.clientX || event.clientY)
      ? new DOMRect(event.clientX, event.clientY, 0, 0)
      : DOMRect.fromRect(contextElement.getBoundingClientRect());
    contextOpen.current = true;
    restoreFocus.current = false;
    setAnchor({ contextElement, getBoundingClientRect: () => rect });
    if (!open) onShow?.();
    setOpen(true);
  }

  return {
    handlers: enabled ? {
      onContextMenu: openContext,
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openContext(event);
      },
    } : undefined,
    menu: {
      open,
      modal: false,
      contentProps: { anchor, finalFocus: anchor ? false as const : undefined },
      onOpenChange(next: boolean, details: { reason: string }) {
        if (next && !open) onShow?.();
        if (next && details.reason === "trigger-press") {
          setAnchor(undefined);
          contextOpen.current = false;
        }
        if (!next) restoreFocus.current = contextOpen.current && details.reason !== "outside-press" && details.reason !== "focus-out";
        setOpen(next);
      },
      onOpenChangeComplete(next: boolean) {
        if (next || !contextOpen.current) return;
        if (restoreFocus.current && anchor?.contextElement.isConnected) anchor.contextElement.focus({ preventScroll: true });
        contextOpen.current = false;
        setAnchor(undefined);
      },
    },
  };
}
