import { cn } from "@/lib/utils";

import type { SessionTreeGuide } from "./session-tree";
import { SIDEBAR_ROW_BASE_PAD_PX } from "./sidebar-lane-metrics";

const GLYPH_PX = 16;
const GLYPH_GAP_PX = 8;
const ROW_GAP_PX = 2;
const ARM_PX = 14;
const ARM_GAP_PX = 4;
const LINE_UNDER_TITLE_PX = 4;
const NESTED_ROW_MIDDLE_PX = 16;
const LINE = "pointer-events-none absolute border-sidebar-foreground/15";

export function sessionTreeTitleX(indent: number): number {
  return indent <= 0 ? SIDEBAR_ROW_BASE_PAD_PX + GLYPH_PX + GLYPH_GAP_PX : sessionTreeLineX(indent) + ARM_PX;
}

function sessionTreeLineX(indent: number): number {
  return sessionTreeTitleX(indent - 1) + LINE_UNDER_TITLE_PX;
}

export function SessionTreeGuides({ indent, guide, childLineTop }: {
  indent: number;
  guide: SessionTreeGuide;
  childLineTop: number;
}) {
  const runOn = { bottom: -ROW_GAP_PX };
  return (
    <span aria-hidden="true" data-session-tree-guides className="pointer-events-none absolute inset-0">
      {guide.ancestorLinesContinue.map((continues, level) => continues ? (
        <span key={level} data-session-tree-line="ancestor" className={cn(LINE, "top-0 border-s")} style={{ ...runOn, insetInlineStart: sessionTreeLineX(level + 1) }} />
      ) : null)}
      {indent > 0 ? (
        <>
          {guide.lastSibling ? null : (
            <span data-session-tree-line="sibling" className={cn(LINE, "top-0 border-s")} style={{ ...runOn, insetInlineStart: sessionTreeLineX(indent) }} />
          )}
          <span
            data-session-tree-line="elbow"
            className={cn(LINE, "top-0 rounded-es-[6px] border-s border-b")}
            style={{ insetInlineStart: sessionTreeLineX(indent), height: NESTED_ROW_MIDDLE_PX, width: ARM_PX - ARM_GAP_PX }}
          />
        </>
      ) : null}
      {guide.childrenFollow ? (
        <span data-session-tree-line="children" className={cn(LINE, "border-s")} style={{ ...runOn, top: childLineTop, insetInlineStart: sessionTreeLineX(indent + 1) }} />
      ) : null}
    </span>
  );
}
