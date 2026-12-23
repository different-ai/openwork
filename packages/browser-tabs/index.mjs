// @openwork/browser-tabs
//
// The built-in browser is one native surface shared by every conversation in
// the desktop app, but each tab belongs to the conversation that opened it.
// This module is the framework-free heart of that rule: which tab is on
// screen, which tabs a conversation may see, and how a tab that belongs to a
// background conversation keeps behaving like a real page while nobody is
// looking at it. The Electron main process and the React renderer both consume
// it; neither owns the policy.

/** Owner of tabs opened in a new thread, before its first message makes it a conversation. */
export const DRAFT_OWNER_KEY = "__openwork_no_session__";

/** Owner key used for tabs that no conversation claimed (legacy/shared tabs). */
export const SHARED_OWNER_KEY = "*";

/** Viewport a background tab lays out and paints at while it is off screen. */
export const BACKGROUND_TAB_VIEWPORT = Object.freeze({ width: 1280, height: 800 });

/**
 * DevTools commands that make a background tab behave like a page the user is
 * looking at: a real viewport for layout, clicks, and screenshots, and focus
 * emulation so typing and `:focus` behave as on a focused page. This is the
 * same recipe headless browsers rely on.
 */
export function backgroundTabEmulationCommands(viewport = BACKGROUND_TAB_VIEWPORT) {
  return [
    {
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: viewport.width, height: viewport.height, deviceScaleFactor: 0, mobile: false },
    },
    { method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } },
  ];
}

/** Undo `backgroundTabEmulationCommands` before a tab returns to the screen. */
export function foregroundTabEmulationCommands() {
  return [
    { method: "Emulation.setFocusEmulationEnabled", params: { enabled: false } },
    { method: "Emulation.clearDeviceMetricsOverride", params: undefined },
  ];
}

/**
 * Sizes a tab lays out at while the agent controls it. Resizing the panel then
 * only rescales the page, so the agent's view of it stays the same. `panel`
 * keeps the size the page already has on screen (`lockedAgentViewport`), so
 * nothing rescales when a turn starts or ends; its size here is the fallback
 * for a page that is off screen.
 */
export const AGENT_VIEWPORTS = Object.freeze({
  panel: Object.freeze({ label: "Normal", width: BACKGROUND_TAB_VIEWPORT.width, height: BACKGROUND_TAB_VIEWPORT.height, mobile: false, fitsPanel: true }),
  desktop: Object.freeze({ label: "Desktop", width: BACKGROUND_TAB_VIEWPORT.width, height: BACKGROUND_TAB_VIEWPORT.height, mobile: false }),
  tablet: Object.freeze({ label: "Tablet", width: 820, height: 1180, mobile: false }),
  phone: Object.freeze({ label: "Phone", width: 390, height: 844, mobile: true }),
});

export const DEFAULT_AGENT_VIEWPORT = "panel";

/** @param {unknown} key */
export function agentViewportFor(key) {
  return typeof key === "string" && Object.hasOwn(AGENT_VIEWPORTS, key) ? AGENT_VIEWPORTS[key] : AGENT_VIEWPORTS[DEFAULT_AGENT_VIEWPORT];
}

/**
 * The size a tab locks to when the agent takes it: the chosen size, or for
 * `panel` the page's on-screen `bounds` (the fallback size when it has none).
 */
export function lockedAgentViewport(key, bounds) {
  const viewport = agentViewportFor(key);
  if (!viewport.fitsPanel || !bounds) return viewport;
  return Object.freeze({ ...viewport, width: bounds.width, height: bounds.height });
}

/**
 * Where a fixed viewport sits inside the panel, like Chrome's device mode:
 * scaled down (never up) to fit, centered horizontally, at the top.
 */
export function fitAgentViewport(viewport, bounds) {
  const scale = Math.min(1, bounds.width / viewport.width, bounds.height / viewport.height);
  const width = Math.max(1, Math.round(viewport.width * scale));
  const height = Math.max(1, Math.round(viewport.height * scale));
  return { scale, bounds: { x: bounds.x + Math.floor((bounds.width - width) / 2), y: bounds.y, width, height } };
}

/** A phone browser's user agent for this Chromium, so sites serve their mobile pages. */
export function mobileUserAgentOverride(chromeVersion) {
  const major = String(chromeVersion).split(".")[0];
  return {
    userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
    userAgentMetadata: { brands: [{ brand: "Chromium", version: major }], platform: "Android", platformVersion: "10.0.0", architecture: "", model: "K", mobile: true },
  };
}

/**
 * Render a tab at `viewport`, drawn at `scale` inside a native view sized to
 * match (`fitAgentViewport`). Chromium maps real input through the scale; CDP
 * input is in view pixels, so callers multiply page coordinates by `scale`.
 * A phone also gets touch and a mobile user agent; the others clear them.
 */
export function agentViewportEmulationCommands(viewport, scale, chromeVersion) {
  return [
    {
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: viewport.width, height: viewport.height, deviceScaleFactor: 0, mobile: viewport.mobile, scale, dontSetVisibleSize: true },
    },
    { method: "Emulation.setTouchEmulationEnabled", params: viewport.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false } },
    { method: "Emulation.setUserAgentOverride", params: viewport.mobile ? mobileUserAgentOverride(chromeVersion) : { userAgent: "" } },
  ];
}

function ownerKey(ownerSessionId) {
  return ownerSessionId ?? SHARED_OWNER_KEY;
}

function normalizeOwner(ownerSessionId) {
  return typeof ownerSessionId === "string" && ownerSessionId.trim() ? ownerSessionId : null;
}

/**
 * Bookkeeping for every open tab: order, owner, the active tab per owner, and
 * the conversation currently on screen. Pure state; no Electron, no React.
 */
export function createBrowserTabRegistry() {
  /** @type {Map<string, { tabId: string, ownerSessionId: string | null }>} */
  const tabs = new Map();
  /** @type {string[]} */
  let order = [];
  /** @type {Map<string, string>} owner key -> active tab id */
  const activeByOwner = new Map();
  /** @type {string | null} */
  let visibleSessionId = null;
  /** The last tab explicitly selected while it could take the screen. */
  /** @type {string | null} */
  let onScreenSelection = null;

  function get(tabId) {
    return tabs.get(tabId) ?? null;
  }

  function has(tabId) {
    return tabs.has(tabId);
  }

  function list() {
    return order.map((tabId) => tabs.get(tabId)).filter(Boolean);
  }

  function tabsFor(ownerSessionId) {
    const owner = normalizeOwner(ownerSessionId);
    return list().filter((tab) => tab.ownerSessionId === owner);
  }

  function ownerOf(tabId) {
    return tabs.get(tabId)?.ownerSessionId ?? null;
  }

  function isOwnerOnScreen(ownerSessionId) {
    return ownerSessionId === null || ownerSessionId === visibleSessionId;
  }

  /**
   * Whether a tab may take the screen right now. Tabs owned by the visible
   * conversation (and shared tabs) surface; everything else stays background.
   */
  function surfacingFor(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return null;
    return isOwnerOnScreen(tab.ownerSessionId) ? "foreground" : "background";
  }

  function add({ tabId, ownerSessionId = null }) {
    if (tabs.has(tabId)) throw new Error(`Duplicate browser tab: ${tabId}`);
    const tab = { tabId, ownerSessionId: normalizeOwner(ownerSessionId) };
    tabs.set(tabId, tab);
    order.push(tabId);
    const key = ownerKey(tab.ownerSessionId);
    if (!activeByOwner.has(key)) activeByOwner.set(key, tabId);
    return tab;
  }

  /**
   * Make a tab the active one for its owner. A tab that may take the screen
   * also becomes the on-screen tab, so a shared tab picked from a
   * conversation's tab strip really shows up.
   */
  function select(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) throw new Error(`Unknown browser tab: ${tabId}`);
    activeByOwner.set(ownerKey(tab.ownerSessionId), tabId);
    if (isOwnerOnScreen(tab.ownerSessionId)) onScreenSelection = tabId;
    return tab;
  }

  /**
   * Forget a tab. Returns which tab should become active for that owner (the
   * neighbour to the right, else the left, else none) and whether the owner
   * has any tabs left.
   */
  function remove(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return null;
    const key = ownerKey(tab.ownerSessionId);
    const siblings = order.filter((id) => tabs.get(id)?.ownerSessionId === tab.ownerSessionId);
    const index = siblings.indexOf(tabId);
    const wasActive = activeByOwner.get(key) === tabId;
    tabs.delete(tabId);
    order = order.filter((id) => id !== tabId);
    if (onScreenSelection === tabId) onScreenSelection = null;
    const remaining = siblings.filter((id) => id !== tabId);
    let nextActiveTabId = activeByOwner.get(key) ?? null;
    if (wasActive) {
      nextActiveTabId = remaining[Math.min(index, remaining.length - 1)] ?? remaining[index - 1] ?? null;
      if (nextActiveTabId) activeByOwner.set(key, nextActiveTabId);
      else activeByOwner.delete(key);
    }
    return { tab, wasActive, nextActiveTabId, ownerHasTabs: remaining.length > 0 };
  }

  /** Every tab of one owner becomes another's, and keeps being the active one. */
  function reassignOwner(fromOwnerSessionId, toOwnerSessionId) {
    const from = normalizeOwner(fromOwnerSessionId);
    const to = normalizeOwner(toOwnerSessionId);
    const moved = tabsFor(from);
    for (const tab of moved) tab.ownerSessionId = to;
    const active = activeByOwner.get(ownerKey(from));
    activeByOwner.delete(ownerKey(from));
    if (active) activeByOwner.set(ownerKey(to), active);
    return moved.map((tab) => tab.tabId);
  }

  function reorder(tabIds) {
    const nextOrder = Array.isArray(tabIds) ? tabIds.map(String) : [];
    if (nextOrder.length !== order.length) {
      throw new Error("Tab order must include every open tab.");
    }
    if (new Set(nextOrder).size !== nextOrder.length) {
      throw new Error("Tab order must not contain duplicate tabs.");
    }
    if (nextOrder.some((tabId) => !tabs.has(tabId))) {
      throw new Error("Tab order contains an unknown tab.");
    }
    order = nextOrder;
    return list();
  }

  function setVisibleSession(sessionId) {
    const next = normalizeOwner(sessionId);
    if (next !== visibleSessionId) onScreenSelection = null;
    visibleSessionId = next;
    return visibleSessionId;
  }

  function getVisibleSessionId() {
    return visibleSessionId;
  }

  function activeTabIdFor(ownerSessionId) {
    return activeByOwner.get(ownerKey(normalizeOwner(ownerSessionId))) ?? null;
  }

  /**
   * The tab that belongs on screen: the last tab picked while it could take
   * the screen, else the visible conversation's active tab, else the shared one.
   */
  function onScreenTabId() {
    if (onScreenSelection && tabs.has(onScreenSelection) && surfacingFor(onScreenSelection) === "foreground") {
      return onScreenSelection;
    }
    if (visibleSessionId !== null) {
      const owned = activeByOwner.get(visibleSessionId);
      if (owned) return owned;
    }
    return activeByOwner.get(SHARED_OWNER_KEY) ?? null;
  }

  function activeTabIdByOwner() {
    return Object.fromEntries(activeByOwner);
  }

  function clear() {
    tabs.clear();
    order = [];
    activeByOwner.clear();
    onScreenSelection = null;
  }

  return {
    add,
    select,
    remove,
    reassignOwner,
    reorder,
    get,
    has,
    list,
    tabsFor,
    ownerOf,
    surfacingFor,
    setVisibleSession,
    visibleSessionId: getVisibleSessionId,
    onScreenTabId,
    activeTabIdFor,
    activeTabIdByOwner,
    clear,
    size: () => tabs.size,
  };
}

/** Tabs a conversation's side panel may show: its own, plus shared (unowned) tabs. */
export function browserTabsForSession(tabs, sessionId) {
  return tabs.filter((tab) => tab.ownerSessionId == null || tab.ownerSessionId === sessionId);
}

/**
 * Prefer the on-screen tab for the visible conversation when it can show
 * that tab. Otherwise try its own active tab, the shared active tab, the
 * on-screen tab, and finally the first tab it may see.
 */
export function activeBrowserTabIdForSession(payload, sessionId, tabs) {
  const { activeTabId, visibleSessionId } = payload;
  if (visibleSessionId === sessionId && activeTabId && tabs.some((tab) => tab.id === activeTabId)) {
    return activeTabId;
  }

  const byOwner = payload.activeTabIdByOwner ?? {};
  const candidates = [byOwner[sessionId], byOwner[SHARED_OWNER_KEY], activeTabId];
  for (const candidate of candidates) {
    if (candidate && tabs.some((tab) => tab.id === candidate)) return candidate;
  }
  return tabs[0]?.id ?? null;
}
