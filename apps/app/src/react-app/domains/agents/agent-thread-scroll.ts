import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type TouchEvent, type UIEvent, type WheelEvent } from "react";

const AT_BOTTOM_THRESHOLD_PX = 32;
const USER_GESTURE_WINDOW_MS = 350;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export function isScrollContainerAtBottom(el: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">): boolean {
  if (el.scrollHeight <= el.clientHeight + 2) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_THRESHOLD_PX;
}

function isNestedScrollable(target: EventTarget | null, container: HTMLElement | null): boolean {
  if (!(target instanceof Element) || !container) return false;
  const nested = target.closest("[data-scrollable]");
  return Boolean(nested && nested !== container);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useAgentThreadScroll() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const smoothJumpRef = useRef(false);
  const lastKnownScrollTopRef = useRef(0);
  const lastGestureAtRef = useRef(-Infinity);
  const activePointerIdRef = useRef<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const stick = useCallback((el: HTMLElement | null) => {
    if (!el || !pinnedRef.current) return;
    el.style.overflowAnchor = "none";
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (smoothJumpRef.current && typeof el.scrollTo === "function") {
      el.scrollTo({ top: maxTop, behavior: "smooth" });
      return;
    }
    if (Math.abs(el.scrollTop - maxTop) > 1) {
      el.scrollTop = maxTop;
    }
    lastKnownScrollTopRef.current = el.scrollTop;
    setShowJumpToLatest(false);
  }, []);

  const cancelSmoothJump = useCallback(() => {
    if (!smoothJumpRef.current) return;
    smoothJumpRef.current = false;
    const el = containerRef.current;
    if (el && typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollTop, behavior: "instant" });
    }
  }, []);

  const markUserGesture = useCallback((target: EventTarget | null) => {
    if (isNestedScrollable(target, containerRef.current)) return;
    lastGestureAtRef.current = Date.now();
    cancelSmoothJump();
  }, [cancelSmoothJump]);

  const contentRef = useCallback((inner: HTMLDivElement | null) => {
    const el = inner?.parentElement instanceof HTMLDivElement ? inner.parentElement : null;
    if (!inner || !el) return;
    containerRef.current = el;
    stick(el);
    const frame = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => stick(el))
      : null;
    const observer = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => stick(el))
      : null;
    observer?.observe(inner);
    observer?.observe(el);
    const releasePointer = (event: globalThis.PointerEvent) => {
      if (event.pointerId === activePointerIdRef.current) {
        activePointerIdRef.current = null;
      }
    };
    window.addEventListener("pointerup", releasePointer);
    window.addEventListener("pointercancel", releasePointer);
    return () => {
      if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("pointerup", releasePointer);
      window.removeEventListener("pointercancel", releasePointer);
    };
  }, [stick]);

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    containerRef.current = el;
    const prevTop = lastKnownScrollTopRef.current;
    const atBottom = isScrollContainerAtBottom(el);
    const hasGesture = activePointerIdRef.current !== null || Date.now() - lastGestureAtRef.current <= USER_GESTURE_WINDOW_MS;

    if (smoothJumpRef.current) {
      if (atBottom) {
        smoothJumpRef.current = false;
        pinnedRef.current = true;
        el.style.overflowAnchor = "none";
        setShowJumpToLatest(false);
      }
      lastKnownScrollTopRef.current = el.scrollTop;
      return;
    }

    if (pinnedRef.current) {
      const movedUp = el.scrollTop < prevTop - 1;
      if (!atBottom && (movedUp || (hasGesture && el.scrollTop !== prevTop))) {
        pinnedRef.current = false;
        el.style.overflowAnchor = "auto";
        setShowJumpToLatest(true);
      } else if (!atBottom) {
        stick(el);
        return;
      } else {
        setShowJumpToLatest(false);
      }
    } else if (atBottom) {
      pinnedRef.current = true;
      el.style.overflowAnchor = "none";
      setShowJumpToLatest(false);
    } else {
      setShowJumpToLatest(true);
    }

    lastKnownScrollTopRef.current = el.scrollTop;
  }, [stick]);

  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    markUserGesture(event.target);
  }, [markUserGesture]);

  const onTouchMove = useCallback((event: TouchEvent<HTMLDivElement>) => {
    markUserGesture(event.target);
  }, [markUserGesture]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-scrollable], input, textarea, select, [contenteditable=true]")) {
      const nested = event.target.closest("[data-scrollable]");
      if (nested !== event.currentTarget) return;
    }
    activePointerIdRef.current = event.pointerId;
    cancelSmoothJump();
  }, [cancelSmoothJump]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!SCROLL_KEYS.has(event.key)) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    markUserGesture(event.target);
  }, [markUserGesture]);

  const jumpToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = containerRef.current;
    pinnedRef.current = true;
    lastGestureAtRef.current = -Infinity;
    setShowJumpToLatest(false);
    if (!el) return;
    el.style.overflowAnchor = "none";
    const resolved: ScrollBehavior = behavior === "smooth" && !prefersReducedMotion() ? "smooth" : "auto";
    const target = Math.max(0, el.scrollHeight - el.clientHeight);
    if (resolved === "smooth" && typeof el.scrollTo === "function") {
      smoothJumpRef.current = !isScrollContainerAtBottom(el);
      el.scrollTo({ top: target, behavior: "smooth" });
      if (isScrollContainerAtBottom(el)) smoothJumpRef.current = false;
    } else {
      smoothJumpRef.current = false;
      el.scrollTop = target;
      lastKnownScrollTopRef.current = el.scrollTop;
    }
  }, []);

  return {
    containerRef,
    contentRef,
    showJumpToLatest,
    jumpToLatest,
    onScroll,
    onWheel,
    onTouchMove,
    onPointerDown,
    onKeyDown,
  };
}
