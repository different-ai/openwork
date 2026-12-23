import * as React from "react";
import { defaultRangeExtractor, useVirtualizer, type Range, type Virtualizer } from "@tanstack/react-virtual";
import { SidebarMenuSub } from "@/components/ui/sidebar";
import { workbenchSessionKey } from "../chat/workbench-store";
import { useDraggedSession } from "./session-reorder";
import type { VisibleFeedRow } from "./session-feed";

export function feedRowSizing(rows: readonly VisibleFeedRow[], compact = false) {
  return {
    count: rows.length,
    getItemKey: (index: number) => rows[index]?.key ?? index,
    estimateSize: (index: number) => compact ? 32 : rows[index]?.kind === "side-chat" ? 28 : 48,
    gap: 2,
  };
}

export function feedRowRange(range: Range, draggedIndex: number, focusedIndex: number): number[] {
  const indexes = new Set(defaultRangeExtractor(range));
  if (draggedIndex >= 0 && draggedIndex < range.count) indexes.add(draggedIndex);
  if (focusedIndex >= 0 && focusedIndex < range.count) {
    for (let i = Math.max(0, focusedIndex - 1); i <= Math.min(range.count - 1, focusedIndex + 1); i++) indexes.add(i);
  }
  return [...indexes].sort((a, b) => a - b);
}

export function feedListOffset(scrollerTop: number, listTop: number): number {
  return scrollerTop - listTop;
}

type FeedVirtualizer = Virtualizer<HTMLDivElement, Element>;

export function VirtualFeedRows({ rows, children, measureRows = false }: {
  rows: readonly VisibleFeedRow[];
  measureRows?: boolean;
  children: (row: VisibleFeedRow) => React.ReactNode;
}) {
  const root = React.useRef<HTMLUListElement>(null);
  const drag = useDraggedSession();
  const [focusedId, setFocusedId] = React.useState<string | null>(null);
  const syncOffset = React.useRef<() => void>(() => undefined);
  const getScrollElement = React.useCallback(() => root.current?.closest<HTMLDivElement>('[data-sidebar="content"]') ?? null, []);
  const sizing = React.useMemo(() => feedRowSizing(rows, measureRows), [rows, measureRows]);
  const draggedKey = drag.session ? workbenchSessionKey({ workspaceId: drag.session.workspaceId, sessionId: drag.session.id }) : null;
  const draggedIndex = draggedKey ? rows.findIndex((row) => row.key === draggedKey) : -1;
  const focusedIndex = focusedId ? rows.findIndex((row) => row.key === focusedId) : -1;
  const rangeExtractor = React.useCallback((range: Range) => feedRowRange(range, draggedIndex, focusedIndex), [draggedIndex, focusedIndex]);

  const observeElementOffset = React.useCallback((instance: FeedVirtualizer, cb: (offset: number, isScrolling: boolean) => void) => {
    const scroller = instance.scrollElement;
    const list = root.current;
    if (!scroller || !list) return;
    let last = Number.NaN;
    const report = () => {
      const offset = feedListOffset(scroller.getBoundingClientRect().top, list.getBoundingClientRect().top);
      if (Math.abs(offset - last) < 0.5) return;
      last = offset;
      cb(offset, false);
    };
    const resize = new ResizeObserver(report);
    const observeChildren = () => {
      resize.disconnect();
      resize.observe(scroller);
      resize.observe(list);
      for (const child of Array.from(scroller.children)) resize.observe(child);
    };
    const mutations = new MutationObserver(() => {
      observeChildren();
      report();
    });
    observeChildren();
    mutations.observe(scroller, { childList: true });
    scroller.addEventListener("scroll", report, { passive: true });
    syncOffset.current = report;
    report();
    return () => {
      scroller.removeEventListener("scroll", report);
      resize.disconnect();
      mutations.disconnect();
      syncOffset.current = () => undefined;
    };
  }, []);

  const scrollToFn = React.useCallback((offset: number, { adjustments = 0, behavior }: { adjustments?: number; behavior?: ScrollBehavior }, instance: FeedVirtualizer) => {
    const scroller = instance.scrollElement;
    const list = root.current;
    if (!scroller || !list) return;
    const delta = offset + adjustments - feedListOffset(scroller.getBoundingClientRect().top, list.getBoundingClientRect().top);
    if (Math.abs(delta) < 0.5) return;
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior });
  }, []);

  const virtualizer = useVirtualizer({
    ...sizing,
    getScrollElement,
    overscan: 6,
    rangeExtractor,
    observeElementOffset,
    scrollToFn,
  });

  React.useLayoutEffect(() => {
    syncOffset.current();
  });

  return (
    <SidebarMenuSub
      ref={root}
      data-feed-virtual-rows
      className="relative shrink-0"
      style={{ height: virtualizer.getTotalSize() }}
      onFocusCapture={(event) => setFocusedId(event.target.closest<HTMLElement>('[data-feed-row-key]')?.dataset.feedRowKey ?? null)}
      onBlurCapture={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
      }}
    >
      {virtualizer.getVirtualItems().map((item) => {
        const row = rows[item.index];
        if (!row) return null;
        return (
          <li key={item.key} role="presentation" data-feed-row-key={row.key} data-index={item.index}
            ref={measureRows ? virtualizer.measureElement : undefined}
            className="absolute inset-x-0 top-0" style={{ transform: `translateY(${item.start}px)` }}>
            <ul role="presentation">{children(row)}</ul>
          </li>
        );
      })}
    </SidebarMenuSub>
  );
}
