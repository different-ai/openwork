import * as React from "react";
import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  SIDEBAR_ROW_BASE_PAD_PX,
  SIDEBAR_ROW_NEST_STEP_PX,
  sidebarRowPaddingInlineStart,
} from "./sidebar-lane-metrics";

export {
  SIDEBAR_ROW_BASE_PAD_PX,
  SIDEBAR_ROW_NEST_STEP_PX,
  sidebarRowPaddingInlineStart,
};

export const SIDEBAR_ROW_LANE = "ps-3";

export const SIDEBAR_SECTION_LANE = "mx-2 ps-2.5 pe-2";

export const SIDEBAR_SECTION_LABEL =
  "text-[11px] font-light text-muted-foreground";

export const SIDEBAR_HEADER_ICON_BUTTON = "flex size-5 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-popup-open:bg-sidebar-accent data-popup-open:text-foreground";

const GLYPH_SLOT = "flex size-4 shrink-0 items-center justify-center";

export function SidebarDisclosureChevron({ expanded }: { expanded: boolean }) {
  return <ChevronRight aria-hidden="true" className={cn(
    "size-3! shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
    expanded ? "rotate-90" : "rtl:rotate-180",
  )} />;
}

export function SidebarGlyphSlot({ children, className }: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <span aria-hidden={children ? undefined : "true"} className={cn(GLYPH_SLOT, className)}>
      {children}
    </span>
  );
}
