import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import { installBrowserShortcutFocusTracking } from "./browser-shortcut-focus.mjs";
import { DESKTOP_STREAM_FETCH_CHANNEL } from "./stream-http-fetch.mjs";
import {
  LOCAL_BACKEND_CONNECT_CHANNEL, LOCAL_BACKEND_DISABLE_CHANNEL, LOCAL_BACKEND_ENABLE_CHANNEL,
  LOCAL_BACKEND_REGISTER_CHANNEL, LOCAL_BACKEND_STATUS_CHANNEL, LOCAL_BACKEND_SYNC_CHANNEL,
} from "./local-backends/channels.mjs";

const NATIVE_DEEP_LINK_EVENT = "openwork:deep-link-native";
const NATIVE_MENU_OPEN_SETTINGS_EVENT = "openwork:native-menu:open-settings";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "openwork:native-menu:toggle-sidebar";
const NATIVE_MENU_CHECK_UPDATES_EVENT = "openwork:native-menu:check-updates";
const NATIVE_MENU_ZOOM_EVENT = "openwork:native-menu:zoom";
const AUTOMATION_RUNNER_CREDENTIAL_REJECTED_EVENT = "openwork:automation-runner:credential-rejected";
const BROWSER_BOUNDS_INVALIDATED_EVENT = "openwork:browser:bounds-invalidated";

let lastBrowserGeometry = null;
let windowFullscreen = ipcRenderer.sendSync("openwork:window-fullscreen-sync") === true;
let windowInView = ipcRenderer.sendSync("openwork:window-in-view-sync") !== false;
const windowInViewListeners = new Set();

async function sendBrowserGeometry(channel, bounds, ...args) {
  // Capture zoom in the same renderer turn as the CSS measurement, not after IPC.
  const geometry = { ...bounds, zoomFactor: webFrame.getZoomFactor() };
  if (channel === "openwork:browser:bounds" && lastBrowserGeometry
    && ["x", "y", "width", "height", "zoomFactor"].every((key) => geometry[key] === lastBrowserGeometry[key])) {
    return true;
  }
  lastBrowserGeometry = geometry;
  try {
    const accepted = await ipcRenderer.invoke(channel, geometry, ...args);
    if (accepted === false && lastBrowserGeometry === geometry) lastBrowserGeometry = null;
    return accepted;
  } catch (error) {
    if (lastBrowserGeometry === geometry) lastBrowserGeometry = null;
    throw error;
  }
}

function normalizePlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  if (value === "win32") return "windows";
  return "linux";
}

function applyShellDocumentMarkers() {
  try {
    const root = document?.documentElement;
    if (!root) return false;

    root.dataset.openworkShell = "electron";
    root.dataset.windowFullscreen = String(windowFullscreen);
    root.classList.add("openwork-electron");
    if (process.platform === "darwin") {
      root.classList.add("openwork-platform-mac");
    } else if (process.platform === "win32") {
      root.classList.add("openwork-platform-windows");
    } else if (process.platform === "linux") {
      root.classList.add("openwork-platform-linux");
    }
    return true;
  } catch {
    return false;
  }
}

function notifyMenuOverlayDismiss() {
  ipcRenderer.send("openwork:menu-overlay:dismiss");
}

function installMenuOverlayDismissListeners() {
  try {
    const target = window;
    target.addEventListener("pointerdown", notifyMenuOverlayDismiss, { capture: true });
    target.addEventListener("wheel", notifyMenuOverlayDismiss, { capture: true, passive: true });
    target.addEventListener("keydown", notifyMenuOverlayDismiss, { capture: true });
    return true;
  } catch {
    return false;
  }
}

function linkOpenPreferences() {
  // Read at activation so Settings changes and reloads use the same saved
  // preference as the renderer, without a second main-process preference store.
  try {
    const prefs = JSON.parse(window.localStorage.getItem("openwork.preferences"));
    return { external: prefs?.linkOpenDestination === "external", ask: prefs?.askBeforeOpeningLinks !== false };
  } catch {
    return { external: false, ask: true };
  }
}

function openLink(url, sessionId) {
  ipcRenderer.send("openwork:browser:linkClick", { url, sessionId, ...linkOpenPreferences() });
}

if (process.isMainFrame) {
  // Only signal a change in session scope. The native host already holds the
  // runner credential; nothing from these events is forwarded to it.
  let denScope;
  const revokeTerminalSharing = () => ipcRenderer.send("openwork:computer-terminal:session-changed");
  window.addEventListener("openwork-den-settings-changed", (event) => {
    const { baseUrl, apiBaseUrl, activeOrgId } = /** @type {CustomEvent} */ (event).detail?.settings ?? {};
    const nextScope = JSON.stringify([baseUrl, apiBaseUrl, activeOrgId]);
    if (nextScope === denScope) return;
    denScope = nextScope;
    revokeTerminalSharing();
  });
  window.addEventListener("openwork-den-session-updated", (event) => {
    const status = /** @type {CustomEvent} */ (event).detail?.status;
    if (status === "signed_out" || status === "success") revokeTerminalSharing();
  });

  installBrowserShortcutFocusTracking(window, (tabId) => {
    ipcRenderer.send("openwork:browser:shortcut-focus", tabId);
  });
  window.addEventListener("click", (event) => {
    if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
    if (!anchor || anchor.isContentEditable || anchor.hasAttribute("download")) return;
    if (!/^(https?:)?\/\//i.test(anchor.getAttribute("href") ?? "")) return;
    let url;
    try { url = new URL(anchor.href); } catch { return; }
    if (!["http:", "https:"].includes(url.protocol)) return;
    if (url.origin === location.origin && url.pathname === location.pathname && url.search === location.search) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openLink(url.href, anchor.closest("[data-session-surface-id]")?.getAttribute("data-session-surface-id") ?? null);
  }, { capture: true });
}

// Selected text and ordinary editors use Chromium's native context-menu event.
// Explicit editor action menus compose their own editing + formatting menu.
window.addEventListener("contextmenu", (event) => {
  const eventPath = event.composedPath();
  const composedEditor = eventPath.some((node) => node instanceof HTMLElement && node.hasAttribute("data-native-context-menu-editable"));
  const editable = eventPath.some((node) => node instanceof HTMLElement && (
    node.isContentEditable || node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
  ));
  const selection = window.getSelection();
  const selectedTarget = event.target instanceof Node && selection?.toString() && selection.containsNode(event.target, true);
  if (!composedEditor && (editable || selectedTarget)) {
    event.stopImmediatePropagation();
    return;
  }
  if (composedEditor) return;
  // Preserve Chromium's image hit-test and pixel clipboard operation, including
  // linked images. Do not let surrounding message/link menus swallow it.
  if (eventPath.some((node) => node instanceof HTMLImageElement)) {
    event.stopImmediatePropagation();
    return;
  }
  const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
  if (!anchor || anchor.isContentEditable || anchor.hasAttribute("download")) return;
  const href = anchor.getAttribute("href") ?? "";
  if (!/^(https?:)?\/\//i.test(href)) return;
  let url;
  try { url = new URL(anchor.href); } catch { return; }
  if (!["http:", "https:"].includes(url.protocol)) return;
  if (url.origin === location.origin && url.pathname === location.pathname && url.search === location.search) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  ipcRenderer.send("openwork:browser:linkContextMenu", {
    url: url.href,
    point: { x: event.clientX, y: event.clientY },
    sessionId: anchor.closest("[data-session-surface-id]")?.getAttribute("data-session-surface-id") ?? null,
  });
}, { capture: true });

let desktopBootstrap = null;
let desktopDistribution = null;
try {
  desktopBootstrap = ipcRenderer.sendSync("openwork:desktop-bootstrap-sync");
  desktopDistribution = ipcRenderer.sendSync("openwork:desktop-distribution-sync");
} catch {
  desktopBootstrap = null;
  desktopDistribution = null;
}

let durableAnalyticsEnabled = false;

function openDesktopFetchStream(url, init, notify) {
  const { port1, port2 } = new MessageChannel();
  let closed = false;
  const cancel = () => {
    if (closed) return;
    closed = true;
    port1.close();
  };
  const disconnected = () => {
    if (closed) return;
    cancel();
    notify({ type: "error", message: "Desktop stream disconnected." });
  };
  port1.onmessage = ({ data }) => {
    if (closed) return;
    if (data.type === "error" || data.type === "end" || (data.type === "headers" && !data.hasBody)) cancel();
    notify(data);
  };
  port1.onmessageerror = disconnected;
  port1.addEventListener("close", disconnected);
  try {
    ipcRenderer.postMessage(DESKTOP_STREAM_FETCH_CHANNEL, [url, init], [port2]);
  } catch (error) {
    cancel();
    port2.close();
    throw error;
  }
  return { pull: () => { if (!closed) port1.postMessage("pull"); }, cancel };
}

function pickApplicationAudio(notify) {
  if (!navigator.userActivation.isActive || !document.hasFocus()) throw new Error("Choose an app from the main window.");
  const { port1, port2 } = new MessageChannel();
  let closed = false;
  const cancel = () => { closed = true; port1.close(); };
  port1.onmessage = ({ data }) => {
    if (closed) return;
    try {
      notify(data);
      if (data instanceof ArrayBuffer) port1.postMessage("next");
      else if (data !== "ready") cancel();
    } catch { cancel(); }
  };
  const disconnected = () => { if (!closed) { cancel(); notify("failed"); } };
  port1.addEventListener("close", disconnected);
  port1.onmessageerror = disconnected;
  ipcRenderer.postMessage("openwork:media:application-audio", null, [port2]);
  return cancel;
}

contextBridge.exposeInMainWorld("__OPENWORK_ELECTRON__", {
  ...(process.isMainFrame && process.platform === "darwin" && ipcRenderer.sendSync("openwork:media:application-available") === true ? { pickApplicationAudio } : {}),
  ...(process.isMainFrame ? { openFetchStream: openDesktopFetchStream, floatingSurfaces: process.platform === "darwin" } : {}),
  invokeDesktop(command, ...args) {
    return ipcRenderer.invoke("openwork:desktop", command, ...args);
  },
  analytics: {
    launchId: ipcRenderer.sendSync("openwork:analytics:launch-id"),
    configure(config) {
      durableAnalyticsEnabled = ipcRenderer.sendSync("openwork:analytics:configure", config) === true;
    },
    enqueue(event, properties) {
      return durableAnalyticsEnabled
        ? ipcRenderer.invoke("openwork:analytics:enqueue", event, properties) : false;
    },
    flush() { if (durableAnalyticsEnabled) ipcRenderer.send("openwork:analytics:flush"); },
  },
  windowInView: {
    get() { return windowInView; },
    onChange(callback) {
      windowInViewListeners.add(callback);
      return () => windowInViewListeners.delete(callback);
    },
  },
  sessionPins: {
    read() { return ipcRenderer.sendSync("openwork:session-pins:read"); },
    update(change) { return ipcRenderer.sendSync("openwork:session-pins:update", change); },
  },
  computer: {
    // The agent needs computer use the chat does not have yet; null when answered.
    onRequest(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:computer:request", handler);
      return () => ipcRenderer.removeListener("openwork:computer:request", handler);
    },
    onPrivateValues(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:computer:private-values", handler);
      return () => ipcRenderer.removeListener("openwork:computer:private-values", handler);
    },
  },
  dictation: {
    onEvent(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:dictation:event", handler);
      return () => ipcRenderer.removeListener("openwork:dictation:event", handler);
    },
  },
  automationRunner: {
    onRunLifecycle(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:automation-runner:lifecycle", handler);
      return () => ipcRenderer.removeListener("openwork:automation-runner:lifecycle", handler);
    },
    onCredentialRejected(callback) {
      const handler = (_event, rejection) => callback(rejection);
      ipcRenderer.on(AUTOMATION_RUNNER_CREDENTIAL_REJECTED_EVENT, handler);
      return () => ipcRenderer.removeListener(AUTOMATION_RUNNER_CREDENTIAL_REJECTED_EVENT, handler);
    },
  },
  remoteSessionAccess: {
    get() {
      return ipcRenderer.invoke("openwork:remote-session-access:get");
    },
    set(mode) {
      return ipcRenderer.invoke("openwork:remote-session-access:set", mode);
    },
  },
  ...(process.isMainFrame ? {
    computerTerminal: {
      /** @param {string} [chatSourceId] */
      start(chatSourceId) { return ipcRenderer.invoke("openwork:computer-terminal:start", chatSourceId); },
      stop() { return ipcRenderer.invoke("openwork:computer-terminal:stop"); },
      status() { return ipcRenderer.invoke("openwork:computer-terminal:status"); },
    },
    localBackends: {
      syncSession(payload) { return ipcRenderer.invoke(LOCAL_BACKEND_SYNC_CHANNEL, payload); },
      status(scope) { return ipcRenderer.invoke(LOCAL_BACKEND_STATUS_CHANNEL, scope); },
      register(payload) { return ipcRenderer.invoke(LOCAL_BACKEND_REGISTER_CHANNEL, payload); },
      enable(payload) { return ipcRenderer.invoke(LOCAL_BACKEND_ENABLE_CHANNEL, payload); },
      disable(scope) { return ipcRenderer.invoke(LOCAL_BACKEND_DISABLE_CHANNEL, scope); },
      connect(payload, onMessage, onClose) {
        const { port1, port2 } = new MessageChannel();
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          port1.close();
        };
        port1.onmessage = ({ data }) => { if (!closed) onMessage(data); };
        port1.onmessageerror = () => { if (!closed) { close(); onClose(); } };
        port1.addEventListener("close", () => { if (!closed) { close(); onClose(); } });
        try {
          ipcRenderer.postMessage(LOCAL_BACKEND_CONNECT_CHANNEL, payload, [port2]);
        } catch (error) {
          close();
          port2.close();
          throw error;
        }
        return { postMessage: (data) => { if (!closed) port1.postMessage(data); }, close };
      },
    },
  } : {}),
  fileSystem: {
    getPathForFile(file) {
      return webUtils.getPathForFile(file);
    },
  },
  shell: {
    openExternal(url) {
      return ipcRenderer.invoke("openwork:shell:openExternal", url);
    },
    relaunch() {
      return ipcRenderer.invoke("openwork:shell:relaunch");
    },
  },
  system: {
    getArchitectureInfo() {
      return ipcRenderer.invoke("openwork:system:architecture");
    },
  },
  migration: {
    readSnapshot() {
      return ipcRenderer.invoke("openwork:migration:read");
    },
    ackSnapshot() {
      return ipcRenderer.invoke("openwork:migration:ack");
    },
  },
  brandIcon: {
    apply(url) {
      return ipcRenderer.invoke("openwork:desktop", "__applyBrandIcon", url ?? null);
    },
    getState() {
      return ipcRenderer.invoke("openwork:desktop", "__getBrandIconState");
    },
  },
  dev: {
    evalRelaunch() {
      return ipcRenderer.invoke("openwork:desktop", "__evalRelaunch");
    },
  },
  updater: {
    getChannel() {
      return ipcRenderer.invoke("openwork:updater:getChannel");
    },
    setChannel(channel) {
      return ipcRenderer.invoke("openwork:updater:setChannel", channel);
    },
    check(channel, targetVersion, options) {
      return ipcRenderer.invoke("openwork:updater:check", channel, targetVersion, options);
    },
    download() {
      return ipcRenderer.invoke("openwork:updater:download");
    },
    discardStaged(version) {
      return ipcRenderer.invoke("openwork:updater:discardStaged", version);
    },
    installAndRestart() {
      return ipcRenderer.invoke("openwork:updater:installAndRestart");
    },
    /** Subscribe to incremental download progress from electron-updater. */
    onDownloadProgress(callback) {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on("openwork:updater:download-progress", handler);
      return () => {
        ipcRenderer.removeListener("openwork:updater:download-progress", handler);
      };
    },
  },
  recovery: {
    recordHealthy() {
      ipcRenderer.send("openwork:analytics:ready");
      return ipcRenderer.invoke("openwork:recovery:recordHealthy");
    },
    list(policy) {
      return ipcRenderer.invoke("openwork:recovery:list", policy);
    },
    restorePrevious() {
      return ipcRenderer.invoke("openwork:recovery:restorePrevious");
    },
    use(id) {
      return ipcRenderer.invoke("openwork:recovery:use", id);
    },
  },
  browser: {
    openLink,
    chooseLinkDestination(id, destination) { return ipcRenderer.invoke("openwork:browser:chooseLinkDestination", id, destination); },
    onLinkOpenRequest(callback) {
      const handler = (_event, request) => callback(request);
      ipcRenderer.on("openwork:browser:link-open-request", handler);
      return () => ipcRenderer.removeListener("openwork:browser:link-open-request", handler);
    },
    show(bounds, sessionId, target) { return sendBrowserGeometry("openwork:browser:show", bounds, sessionId, target); },
    hide(options) {
      lastBrowserGeometry = null;
      return ipcRenderer.invoke("openwork:browser:hide", options);
    },
    openUrl(url, provider, options) { return ipcRenderer.invoke("openwork:browser:openUrl", url, provider, options); },
    setVisibleSession(sessionId) { return ipcRenderer.invoke("openwork:browser:setVisibleSession", sessionId); },
    setPresentation(sessionId, mode) { return ipcRenderer.invoke("openwork:browser:presentation", { sessionId, mode }); },
    focusWindow() { return ipcRenderer.invoke("openwork:browser:focusWindow"); },
    claimDraftTabs(sessionId) { return ipcRenderer.invoke("openwork:browser:claimDraftTabs", sessionId); },
    navigate(url) { return ipcRenderer.invoke("openwork:browser:navigate", url); },
    back() { return ipcRenderer.invoke("openwork:browser:back"); },
    forward() { return ipcRenderer.invoke("openwork:browser:forward"); },
    reload() { return ipcRenderer.invoke("openwork:browser:reload"); },
    setBounds(bounds, target) { return sendBrowserGeometry("openwork:browser:bounds", bounds, target); },
    getState() { return ipcRenderer.invoke("openwork:browser:state"); },
    createTab(url, sessionId) { return ipcRenderer.invoke("openwork:browser:createTab", url, sessionId); },
    closeTab(tabId) { return ipcRenderer.invoke("openwork:browser:closeTab", tabId); },
    suspendTab(tabId) { return ipcRenderer.invoke("openwork:browser:suspendTab", tabId); },
    restoreTab(tabId, sessionId) { return ipcRenderer.invoke("openwork:browser:restoreTab", tabId, sessionId); },
    releaseTab(tabId, sessionId) { return ipcRenderer.invoke("openwork:browser:releaseTab", tabId, sessionId); },
    closeSessionTabs(sessionId) { return ipcRenderer.invoke("openwork:browser:closeSessionTabs", sessionId); },
    selectTab(tabId) { return ipcRenderer.invoke("openwork:browser:selectTab", tabId); },
    reorderTabs(tabIds) { return ipcRenderer.invoke("openwork:browser:reorderTabs", tabIds); },
    setProxy(proxy) { return ipcRenderer.invoke("openwork:browser:setProxy", proxy); },
    setControlEnabled(enabled) { return ipcRenderer.invoke("openwork:browser:setControlEnabled", enabled); },
    setPhonePasskeysEnabled(enabled) { return ipcRenderer.invoke("openwork:browser:setPhonePasskeysEnabled", enabled); },
    setTabPageSize(tabId, key) { return ipcRenderer.invoke("openwork:browser:setTabPageSize", tabId, key); },
    startAgentTurn(sessionId) { return ipcRenderer.invoke("openwork:browser:startAgentTurn", sessionId); },
    endAgentTurn(sessionId) { return ipcRenderer.invoke("openwork:browser:endAgentTurn", sessionId); },
    setAgentPermissionRules(rules) { return ipcRenderer.invoke("openwork:browser:setAgentPermissionRules", rules); },
    showTabContextMenu(tabId, point) { return ipcRenderer.invoke("openwork:browser:tabContextMenu", tabId, point); },
    destroy() {
      lastBrowserGeometry = null;
      return ipcRenderer.invoke("openwork:browser:destroy");
    },
    onStateChange(callback) {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on("openwork:browser:state", handler);
      return () => ipcRenderer.removeListener("openwork:browser:state", handler);
    },
    onPanelOpened(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:browser:panel-opened", handler);
      return () => ipcRenderer.removeListener("openwork:browser:panel-opened", handler);
    },
    onPanelClosed(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:browser:panel-closed", handler);
      return () => ipcRenderer.removeListener("openwork:browser:panel-closed", handler);
    },
    onPresentationExit(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:browser:presentation-exit", handler);
      return () => ipcRenderer.removeListener("openwork:browser:presentation-exit", handler);
    },
  },
  // Development-only observation of native popup menus; main registers no handler otherwise.
  ...(process.env.OPENWORK_DEV_MODE === "1" ? {
    contextMenu: {
      inspect() { return ipcRenderer.invoke("openwork:context-menu:inspect"); },
      choose(id) { return ipcRenderer.invoke("openwork:context-menu:choose", id); },
      dismiss() { return ipcRenderer.invoke("openwork:context-menu:dismiss"); },
    },
  } : {}),
  terminal: {
    create(options) { return ipcRenderer.invoke("openwork:terminal:create", options); },
    write(terminalId, data) { return ipcRenderer.invoke("openwork:terminal:write", terminalId, data); },
    resize(terminalId, cols, rows) { return ipcRenderer.invoke("openwork:terminal:resize", terminalId, cols, rows); },
    kill(terminalId) { return ipcRenderer.invoke("openwork:terminal:kill", terminalId); },
    onData(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:terminal:data", handler);
      return () => ipcRenderer.removeListener("openwork:terminal:data", handler);
    },
    onExit(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("openwork:terminal:exit", handler);
      return () => ipcRenderer.removeListener("openwork:terminal:exit", handler);
    },
  },
  meta: {
    desktopBootstrap,
    distribution: desktopDistribution,
    initialDeepLinks: [],
    platform: normalizePlatform(process.platform),
    arch: process.arch,
    osVersion: typeof process.getSystemVersion === "function" ? process.getSystemVersion() : null,
    isPackaged: ipcRenderer.sendSync("openwork:app-packaged-sync") === true,
    version: process.versions.electron,
    evalFatalBootstrapFailure: process.env.OPENWORK_EVAL_FATAL_DESKTOP_BOOTSTRAP_FAILURE ?? null,
  },
});

if (
  process.env.OPENWORK_EVAL_FATAL_DESKTOP_BOOTSTRAP_FAILURE
  && (process.env.OPENWORK_EVAL_RECOVERY_CANDIDATES || process.env.OPENWORK_EVAL_RECOVERY_RELEASES)
) {
  contextBridge.exposeInMainWorld("__openworkRecoveryControl", {
    snapshot() {
      return ipcRenderer.invoke("openwork:recovery:evalSnapshot");
    },
    select(id) {
      return ipcRenderer.invoke("openwork:recovery:use", id);
    },
  });
}

ipcRenderer.on(NATIVE_DEEP_LINK_EVENT, (_event, urls) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(NATIVE_DEEP_LINK_EVENT, { detail: urls }));
});

ipcRenderer.on(NATIVE_MENU_OPEN_SETTINGS_EVENT, () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NATIVE_MENU_OPEN_SETTINGS_EVENT));
});

ipcRenderer.on(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT, () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT));
});

ipcRenderer.on(NATIVE_MENU_CHECK_UPDATES_EVENT, () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NATIVE_MENU_CHECK_UPDATES_EVENT));
});

ipcRenderer.on(NATIVE_MENU_ZOOM_EVENT, (_event, action) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(NATIVE_MENU_ZOOM_EVENT, { detail: action }));
});

ipcRenderer.on(BROWSER_BOUNDS_INVALIDATED_EVENT, () => {
  lastBrowserGeometry = null;
  window.dispatchEvent(new Event(BROWSER_BOUNDS_INVALIDATED_EVENT));
});

ipcRenderer.on("openwork:window-in-view", (_event, inView) => {
  windowInView = inView !== false;
  for (const listener of windowInViewListeners) listener(windowInView);
});

ipcRenderer.on("openwork:window-fullscreen", (_event, fullscreen) => {
  windowFullscreen = fullscreen === true;
  applyShellDocumentMarkers();
});

if (!applyShellDocumentMarkers() && typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", applyShellDocumentMarkers, { once: true });
}

if (!installMenuOverlayDismissListeners() && typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", installMenuOverlayDismissListeners, { once: true });
}
