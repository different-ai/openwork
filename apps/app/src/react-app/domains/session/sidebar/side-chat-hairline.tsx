import { cn } from "@/lib/utils";

import { SIDEBAR_ROW_BASE_PAD_PX } from "./sidebar-lane-metrics";

const GLYPH_PX = 16;
const GLYPH_GAP_PX = 8;
const ROW_GAP_PX = 2;
const LAST_ROW_INSET_PX = 8;
const NESTED_STEP_PX = 14;

const TOP_LEVEL_TITLE_X = SIDEBAR_ROW_BASE_PAD_PX + GLYPH_PX + GLYPH_GAP_PX;
const HAIRLINE_X = TOP_LEVEL_TITLE_X + 2;

export const SIDE_CHAT_TITLE_X = TOP_LEVEL_TITLE_X + NESTED_STEP_PX;

export function SideChatHairline({ last }: { last: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-session-tree-line={last ? "last" : "sibling"}
      className={cn("pointer-events-none absolute top-0 w-px bg-sidebar-foreground/[0.08]")}
      style={{ insetInlineStart: HAIRLINE_X, bottom: last ? LAST_ROW_INSET_PX : -ROW_GAP_PX }}
    />
  );
}
