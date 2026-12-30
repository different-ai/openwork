/** @jsxImportSource react */

import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { t } from "@/i18n";
import { replySelection } from "./selection-quote";

const actionClass = "h-auto min-h-7 shrink rounded-none border-0 px-2 text-[13px] font-normal whitespace-normal hover:bg-muted focus-visible:bg-muted";

export function SelectionSideChat({ scope, onStart, onAdd }: {
  scope: HTMLElement | null;
  onAdd?: (text: string) => void;
  onStart: (text: string) => void;
}) {
  const [picked, setPicked] = useState<{ text: string; range: Range } | null>(null);

  useEffect(() => {
    if (!scope) return;
    let timer = 0;
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPicked(replySelection(document.getSelection(), scope)), 0);
    };
    const clear = () => {
      if (document.getSelection()?.isCollapsed !== false) setPicked(null);
    };
    scope.addEventListener("pointerup", settle);
    scope.addEventListener("keyup", settle);
    document.addEventListener("selectionchange", clear);
    return () => {
      window.clearTimeout(timer);
      scope.removeEventListener("pointerup", settle);
      scope.removeEventListener("keyup", settle);
      document.removeEventListener("selectionchange", clear);
      setPicked(null);
    };
  }, [scope]);

  const anchor = useMemo(() => {
    if (!picked || !scope) return null;
    let last = picked.range.getBoundingClientRect();
    return {
      contextElement: scope,
      getBoundingClientRect: () => {
        const rect = picked.range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) last = rect;
        return last;
      },
    };
  }, [picked, scope]);

  if (!picked || !anchor) return null;
  const apply = (action: (text: string) => void) => {
    document.getSelection()?.removeAllRanges();
    setPicked(null);
    action(picked.text);
  };
  return (
    <Popover open onOpenChange={(open) => { if (!open) setPicked(null); }}>
      <PopoverContent
        anchor={anchor}
        side="top"
        align="center"
        sideOffset={6}
        initialFocus={false}
        finalFocus={false}
        data-selection-side-chat=""
        onMouseDown={(event) => event.preventDefault()}
        className="w-max flex-row gap-0 overflow-hidden rounded-[10px] p-0 shadow-md data-open:animate-none data-closed:animate-none"
      >
        {onAdd ? (
          <>
            <Button variant="ghost" size="xs" className={actionClass} onClick={() => apply(onAdd)}>
              {t("session_tree.add_to_chat")}
            </Button>
            <span aria-hidden="true" className="w-px shrink-0 bg-border" />
          </>
        ) : null}
        <Button variant="ghost" size="xs" className={actionClass} onClick={() => apply(onStart)}>
          {t("session_tree.ask_in_side_chat")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
