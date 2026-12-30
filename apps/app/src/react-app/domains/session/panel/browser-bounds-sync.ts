export type BrowserBounds = { x: number; y: number; width: number; height: number };

function validRect(rect: DOMRect) {
  return [rect.left, rect.top, rect.right, rect.bottom, rect.width, rect.height].every(Number.isFinite)
    && rect.width >= 0 && rect.height >= 0;
}

export function computeBrowserBounds(el: HTMLElement): BrowserBounds | null {
  const { defaultView: win, fullscreenElement } = el.ownerDocument;
  if (fullscreenElement && !fullscreenElement.contains(el)) return null;
  if (!el.isConnected || !win || ![win.innerWidth, win.innerHeight].every(Number.isFinite)
    || win.innerWidth <= 0 || win.innerHeight <= 0) return null;
  const rect = el.getBoundingClientRect();
  if (!validRect(rect)) return null;
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(win.innerWidth, rect.right);
  let bottom = Math.min(win.innerHeight, rect.bottom);

  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = win.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return null;
    if (style.display === "contents") {
      if (node === el) return null;
      continue;
    }
    if (style.opacity === "0" || style.contentVisibility === "hidden") return null;
    const paintClip = style.contentVisibility === "auto" || /\b(paint|strict|content)\b/.test(style.contain);
    const clipX = paintClip || /^(hidden|clip|scroll|auto|overlay)$/.test(style.overflowX);
    const clipY = paintClip || /^(hidden|clip|scroll|auto|overlay)$/.test(style.overflowY);
    if (node === el || (!clipX && !clipY)) continue;
    const parent = node.getBoundingClientRect();
    if (!validRect(parent)
      || (clipX && ![node.offsetWidth, node.clientLeft, node.clientWidth].every(value => Number.isFinite(value) && value >= 0))
      || (clipY && ![node.offsetHeight, node.clientTop, node.clientHeight].every(value => Number.isFinite(value) && value >= 0))) return null;
    const scaleX = node.offsetWidth > 0 ? parent.width / node.offsetWidth : 1;
    const scaleY = node.offsetHeight > 0 ? parent.height / node.offsetHeight : 1;
    if (clipX) {
      const x = parent.left + node.clientLeft * scaleX;
      left = Math.max(left, x);
      right = Math.min(right, x + node.clientWidth * scaleX);
    }
    if (clipY) {
      const y = parent.top + node.clientTop * scaleY;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + node.clientHeight * scaleY);
    }
  }
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export type BrowserBoundsTarget = "window" | undefined;

type BrowserBoundsBridge = {
  show?: (bounds: BrowserBounds, sessionId: string, target?: BrowserBoundsTarget) => Promise<boolean | void>;
  setBounds?: (bounds: BrowserBounds, target?: BrowserBoundsTarget) => Promise<boolean | void>;
  hide?: () => Promise<void>;
};

type Geometry = { bounds: BrowserBounds; pixelRatio: number };

export function createBrowserBoundsSync(
  browser: BrowserBoundsBridge,
  sessionId: string,
  onError: (error: unknown) => void,
  target?: BrowserBoundsTarget,
  onShowSettled?: () => void,
) {
  let disposed = false;
  let shown = false;
  let visibleIntent = false;
  let showInFlight: Geometry | null = null;
  let pendingResync = false;
  let lastGeometry: Geometry | null = null;
  let failedShow: Geometry | null = null;

  function sameGeometry(geometry: Geometry | null, bounds: BrowserBounds, pixelRatio: number) {
    return geometry !== null && geometry.pixelRatio === pixelRatio
      && geometry.bounds.x === bounds.x && geometry.bounds.y === bounds.y
      && geometry.bounds.width === bounds.width && geometry.bounds.height === bounds.height;
  }

  async function send(geometry: Geometry, show: boolean) {
    if (show) showInFlight = geometry;
    try {
      const accepted = await (show
        ? browser.show?.(geometry.bounds, sessionId, target)
        : browser.setBounds?.(geometry.bounds, target));
      if (disposed || lastGeometry !== geometry) return;
      if (accepted === false) {
        lastGeometry = null;
        if (show) failedShow = geometry;
      } else if (show) {
        shown = true;
        failedShow = null;
      }
    } catch (error) {
      if (disposed || lastGeometry !== geometry) return;
      lastGeometry = null;
      if (show) {
        failedShow = geometry;
        onError(error);
      }
    } finally {
      if (show) {
        showInFlight = null;
        if (!disposed && pendingResync) {
          pendingResync = false;
          onShowSettled?.();
        }
      }
    }
  }

  return {
    sync(bounds: BrowserBounds | null, pixelRatio: number, occluded: boolean) {
      if (disposed) return;
      const validBounds = bounds
        && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
        && bounds.width >= 1 && bounds.height >= 1 && !occluded
        ? bounds
        : null;
      if (!validBounds || (showInFlight && visibleIntent && !sameGeometry(showInFlight, validBounds, pixelRatio))) {
        if (validBounds && showInFlight) pendingResync = true;
        if (visibleIntent) void browser.hide?.();
        visibleIntent = false;
        shown = false;
        lastGeometry = null;
        failedShow = null;
        return;
      }
      if (showInFlight) {
        if (!sameGeometry(showInFlight, validBounds, pixelRatio) || !visibleIntent) pendingResync = true;
        return;
      }
      if (sameGeometry(lastGeometry, validBounds, pixelRatio)
        || (!shown && sameGeometry(failedShow, validBounds, pixelRatio))) return;
      const geometry = { bounds: validBounds, pixelRatio };
      lastGeometry = geometry;
      visibleIntent = true;
      void send(geometry, !shown);
    },
    invalidate() {
      lastGeometry = null;
      failedShow = null;
      if (showInFlight) pendingResync = true;
    },
    dispose() {
      disposed = true;
      pendingResync = false;
      lastGeometry = null;
      void browser.hide?.();
    },
  };
}

const SIDE_OCCLUDER_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const EXTENDED_OCCLUDER_SELECTOR = '[role="dialog"], [role="alertdialog"], dialog, [role="menu"], [role="listbox"], [role="tooltip"]';
const OCCLUDER_ATTRIBUTE_FILTER = ["role", "open", "hidden", "aria-hidden", "style", "class", "data-state", "data-open", "data-closed", "inert"];
const LAYOUT_TRANSITION_PROPERTIES = new Set([
  "transform", "translate", "scale", "width", "height", "left", "right", "top", "bottom", "inset",
  "margin", "margin-left", "margin-right", "margin-top", "margin-bottom",
  "padding", "padding-left", "padding-right", "padding-top", "padding-bottom",
  "flex", "flex-basis", "max-width", "min-width", "max-height", "min-height",
  "opacity", "visibility", "clip-path",
]);
const TRANSITION_SAFETY_MS = 1000;

function asElement(node: Node, ElementCtor: typeof Element): Element | null {
  if (node instanceof ElementCtor || node instanceof Element) return node;
  return null;
}

function nodeAffectsOccluder(node: Node, selector: string, ElementCtor: typeof Element) {
  const el = asElement(node, ElementCtor);
  if (!el) return false;
  return el.matches(selector) || el.querySelector(selector) !== null;
}

function isRelevantMutation(record: MutationRecord, content: HTMLElement, selector: string, ElementCtor: typeof Element) {
  if (record.type === "childList") {
    if (record.target.contains(content)) return true;
    for (const node of record.addedNodes) {
      if (nodeAffectsOccluder(node, selector, ElementCtor)) return true;
    }
    for (const node of record.removedNodes) {
      if (nodeAffectsOccluder(node, selector, ElementCtor)) return true;
    }
    return false;
  }
  if (record.type === "attributes") {
    if (record.attributeName === "role") return true;
    if (record.target.contains(content)) return true;
    const el = asElement(record.target, ElementCtor);
    if (el) {
      if (el.matches(selector) || el.closest(selector) !== null) return true;
      if (el.querySelector(selector) !== null) return true;
    }
  }
  return false;
}

function transitionPropertyName(event: Event): string | null {
  const value = Reflect.get(event, "propertyName");
  return typeof value === "string" ? value : null;
}

function resolveWindowCtor<T>(view: Window, key: string, fallback: T): T {
  const candidate = Reflect.get(view, key);
  return typeof candidate === "function" ? candidate : fallback;
}

export type BrowserBoundsObserverOptions = {
  content: HTMLElement;
  view: Window;
  hostWindow?: Window;
  extendedOccluders: boolean;
  onSync: () => void;
  onInvalidate: () => void;
};

export function observeBrowserBounds({
  content,
  view,
  hostWindow = window,
  extendedOccluders,
  onSync,
  onInvalidate,
}: BrowserBoundsObserverOptions) {
  const doc = content.ownerDocument;
  const occluderSelector = extendedOccluders ? EXTENDED_OCCLUDER_SELECTOR : SIDE_OCCLUDER_SELECTOR;
  const NodeCtor = resolveWindowCtor(view, "Node", Node);
  const ElementCtor = resolveWindowCtor(view, "Element", Element);
  const ResizeObserverCtor = resolveWindowCtor(view, "ResizeObserver", ResizeObserver);
  const MutationObserverCtor = resolveWindowCtor(view, "MutationObserver", MutationObserver);

  let disposed = false;
  let frame: number | null = null;
  let activeMotionCount = 0;
  const motionSafetyTimers = new Set<ReturnType<typeof setTimeout>>();

  const schedule = () => {
    if (disposed || frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      if (disposed) return;
      onSync();
      if (activeMotionCount > 0) schedule();
    });
  };

  const handleInvalidate = () => {
    if (disposed) return;
    onInvalidate();
    schedule();
  };

  const handleResize = () => {
    if (disposed) return;
    // This delivery already has the current layout. Keep following animations
    // that can move the panel without changing its size.
    if (frame !== null && activeMotionCount === 0) {
      view.cancelAnimationFrame(frame);
      frame = null;
    }
    onSync();
  };

  const resizeObserver = new ResizeObserverCtor(handleResize);
  for (let node: HTMLElement | null = content; node; node = node.parentElement) {
    resizeObserver.observe(node);
  }

  const mutationObserver = new MutationObserverCtor((mutations) => {
    if (disposed) return;
    for (const record of mutations) {
      if (isRelevantMutation(record, content, occluderSelector, ElementCtor)) {
        schedule();
        return;
      }
    }
  });
  mutationObserver.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: OCCLUDER_ATTRIBUTE_FILTER,
  });

  const handleScroll = (event: Event) => {
    const target = event.target;
    if (target === doc || (target instanceof NodeCtor && target.contains(content))) {
      schedule();
    }
  };

  const affectsContentAncestor = (target: EventTarget | null) =>
    target instanceof NodeCtor && target.contains(content);

  const startMotion = () => {
    activeMotionCount += 1;
    const timer = setTimeout(() => {
      motionSafetyTimers.delete(timer);
      if (activeMotionCount > 0) activeMotionCount -= 1;
    }, TRANSITION_SAFETY_MS);
    motionSafetyTimers.add(timer);
    schedule();
  };

  const endMotion = () => {
    if (activeMotionCount > 0) activeMotionCount -= 1;
    schedule();
  };

  const handleTransitionRun = (event: Event) => {
    const property = transitionPropertyName(event);
    if (affectsContentAncestor(event.target) && (!property || LAYOUT_TRANSITION_PROPERTIES.has(property))) {
      startMotion();
    }
  };

  const handleTransitionEnd = (event: Event) => {
    const property = transitionPropertyName(event);
    if (affectsContentAncestor(event.target) && (!property || LAYOUT_TRANSITION_PROPERTIES.has(property))) {
      endMotion();
    }
  };

  const handleAnimationStart = (event: Event) => {
    if (affectsContentAncestor(event.target)) startMotion();
  };

  const handleAnimationEnd = (event: Event) => {
    if (affectsContentAncestor(event.target)) endMotion();
  };

  let dprQuery: MediaQueryList | null = null;
  const handleDprChange = () => {
    bindDprQuery();
    handleInvalidate();
  };
  const bindDprQuery = () => {
    dprQuery?.removeEventListener?.("change", handleDprChange);
    if (disposed || typeof view.matchMedia !== "function") {
      dprQuery = null;
      return;
    }
    dprQuery = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
    dprQuery.addEventListener?.("change", handleDprChange);
  };
  bindDprQuery();

  view.addEventListener("resize", schedule);
  view.visualViewport?.addEventListener("resize", schedule);
  view.visualViewport?.addEventListener("scroll", schedule);
  hostWindow.addEventListener("openwork:browser:bounds-invalidated", handleInvalidate);
  doc.addEventListener("fullscreenchange", schedule);
  doc.addEventListener("scroll", handleScroll, { capture: true, passive: true });
  doc.addEventListener("transitionrun", handleTransitionRun, true);
  doc.addEventListener("transitionend", handleTransitionEnd, true);
  doc.addEventListener("transitioncancel", handleTransitionEnd, true);
  doc.addEventListener("animationstart", handleAnimationStart, true);
  doc.addEventListener("animationend", handleAnimationEnd, true);
  doc.addEventListener("animationcancel", handleAnimationEnd, true);

  return {
    schedule,
    dispose() {
      disposed = true;
      activeMotionCount = 0;
      for (const timer of motionSafetyTimers) clearTimeout(timer);
      motionSafetyTimers.clear();
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      dprQuery?.removeEventListener?.("change", handleDprChange);
      dprQuery = null;
      view.removeEventListener("resize", schedule);
      view.visualViewport?.removeEventListener("resize", schedule);
      view.visualViewport?.removeEventListener("scroll", schedule);
      hostWindow.removeEventListener("openwork:browser:bounds-invalidated", handleInvalidate);
      doc.removeEventListener("fullscreenchange", schedule);
      doc.removeEventListener("scroll", handleScroll, true);
      doc.removeEventListener("transitionrun", handleTransitionRun, true);
      doc.removeEventListener("transitionend", handleTransitionEnd, true);
      doc.removeEventListener("transitioncancel", handleTransitionEnd, true);
      doc.removeEventListener("animationstart", handleAnimationStart, true);
      doc.removeEventListener("animationend", handleAnimationEnd, true);
      doc.removeEventListener("animationcancel", handleAnimationEnd, true);
      if (frame !== null) {
        view.cancelAnimationFrame(frame);
        frame = null;
      }
    },
  };
}
