// A popped-out browser is a real window of the app that stays in view: the
// person moves, resizes, minimizes and full-screens it like any other, and it
// stays above other windows, so bringing OpenWork forward never buries it. The
// renderer opens an empty same-origin window by name and draws the tabs and
// toolbar into it; the browser panel moves the live page in below them. This
// module decides which window.open requests get that treatment, and applies the
// same local about:blank portal lockdown for the computer watch pop-out window.

export const FLOATING_VIEW_PREFIX = "openwork-floating-";
export const BROWSER_POPOUT_NAME = `${FLOATING_VIEW_PREFIX}browser`;
export const SURFACE_POPOUT_NAME = /^openwork-floating-surface-[1-3]$/;
export const ARTIFACT_POPOUT_NAME = /^openwork-floating-artifact-[1-9]\d*$/;
// Must match COMPUTER_POPOUT_PREFIX in the app's computer-popout.ts.
export const COMPUTER_POPOUT_NAME = /^openwork-computer-view-\d+$/;

function localPortalPopoutWebPreferences(extra = {}) {
  return {
    // No preload: the window has no bridge of its own; the opener owns it.
    // Match the unsandboxed opener solely for allowlisted about:blank React
    // portal pop-outs (Electron 45 isolates sandbox-mismatched window.open
    // children and returns null). Navigation, redirects, and nested popups stay
    // denied; remote content never loads in this document.
    preload: undefined,
    sandbox: false,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    ...extra,
  };
}

/**
 * Windows and Linux draw the minimize, maximize and close buttons over the title
 * bar. Without colors they stay light in dark mode, so they take the header's
 * own surface and text colors (--slate-1 and --slate-12, light and dark).
 * @returns {{ height: number, color: string, symbolColor: string }}
 */
export function titleBarOverlayOptions(dark = false) {
  return dark
    ? { height: 40, color: "#111113", symbolColor: "#edeef0" }
    : { height: 40, color: "#fcfcfd", symbolColor: "#1c2024" };
}

/**
 * BrowserWindow options for a popped-out browser, or null when the request is
 * not one. Only an empty page under the reserved name qualifies: the renderer
 * draws its toolbar itself, so no page ever loads in the window's own document.
 * @returns {import("electron").BrowserWindowConstructorOptions | null}
 */
export function floatingViewWindowOptions({ url, frameName, features = "", dark = false, platform = process.platform }) {
  if (url !== "about:blank" || typeof frameName !== "string") return null;
  if (platform === "darwin" && SURFACE_POPOUT_NAME.test(frameName)) {
    const size = (key, minimum, maximum) => {
      const part = features.split(",").find(item => item.trim().startsWith(key + "="));
      const value = Number(part?.split("=")[1]);
      return Number.isSafeInteger(value) ? Math.min(maximum, Math.max(minimum, value)) : minimum;
    };
    const width = size("width", 200, 640);
    const height = size("height", 48, 480);
    return {
      show: false, frame: false, skipTaskbar: true, resizable: false,
      fullscreenable: false, maximizable: false, minimizable: false,
      width, height, minWidth: width, minHeight: height, maxWidth: width, maxHeight: height,
      backgroundColor: dark ? "#111113" : "#fcfcfd",
      webPreferences: localPortalPopoutWebPreferences({ backgroundThrottling: false }),
    };
  }
  const browser = frameName === BROWSER_POPOUT_NAME;
  const artifact = platform === "darwin" && ARTIFACT_POPOUT_NAME.test(frameName);
  if (!browser && !artifact) return null;
  return {
    show: false,
    // The tab strip sits in the title bar, with the same controls as the app window.
    ...(platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 18 } }
      : { titleBarStyle: "hidden", titleBarOverlay: titleBarOverlayOptions(dark) }),
    minWidth: 480,
    minHeight: 320,
    // The app's --background, so the window never flashes before styles arrive.
    backgroundColor: dark ? "#111113" : "#fcfcfd",
    webPreferences: localPortalPopoutWebPreferences({
      backgroundThrottling: false,
    }),
  };
}

/**
 * BrowserWindow options for the popped-out computer watch view, or null when
 * the request is not one. Only an empty page under the reserved name qualifies.
 * @returns {import("electron").BrowserWindowConstructorOptions | null}
 */
export function computerPopoutWindowOptions({ url, frameName }) {
  if (url !== "about:blank" || typeof frameName !== "string" || !COMPUTER_POPOUT_NAME.test(frameName)) return null;
  return {
    title: "Computer",
    frame: false,
    alwaysOnTop: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    minWidth: 280,
    minHeight: 200,
    webPreferences: localPortalPopoutWebPreferences(),
  };
}

function artifactSandboxNavigation({ isMainFrame, url, frame, initiator }) {
  if (isMainFrame !== false || !frame?.parent) return false;
  if (url === "about:srcdoc" || url === "about:blank") return true;
  // A direct child may load the MCP Apps proxy. The nested artifact document
  // stays opaque (sandbox="allow-scripts") and gets no privileged web contents.
  if (frame.parent.parent || initiator !== frame.parent) return false;
  try {
    const target = new URL(url);
    return (target.protocol === "https:" || target.protocol === "http:")
      && target.pathname.endsWith("/mcp-apps/sandbox.html")
      && target.searchParams.has("hostOrigin") && target.searchParams.has("csp")
      && !target.username && !target.password;
  } catch {
    return false;
  }
}

function lockDownLocalPopoutWebContents(webContents, allowArtifactSandbox = false) {
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  webContents.on("will-navigate", (event) => event.preventDefault());
  webContents.on("will-frame-navigate", (event) => {
    if (!allowArtifactSandbox || !artifactSandboxNavigation(event)) event.preventDefault();
  });
  webContents.on("will-redirect", (event) => event.preventDefault());
}

const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;

/** The zoom an artifact window should use after this key press, or null when the key is not a zoom shortcut. */
export function artifactZoomAfterKey(input, zoom, platform = process.platform) {
  if (input.type !== "keyDown" || input.alt || !(platform === "darwin" ? input.meta : input.control)) return null;
  if (input.key === "0") return 1;
  const step = input.key === "=" || input.key === "+" ? ZOOM_STEP : input.key === "-" || input.key === "_" ? -ZOOM_STEP : 0;
  return step ? Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom + step)) * 100) / 100 : null;
}

function allowArtifactZoom(webContents) {
  webContents.on("before-input-event", (event, input) => {
    const next = artifactZoomAfterKey(input, webContents.getZoomFactor());
    if (next === null) return;
    event.preventDefault();
    webContents.setZoomFactor(next);
  });
  void webContents.setVisualZoomLevelLimits(1, ZOOM_MAX);
}

/**
 * Shows a new window above other apps and on every Space, without taking focus:
 * reopening one with its conversation must not steal the keyboard.
 */
export function attachFloatingViewWindow(child, kind = "browser") {
  child.setAlwaysOnTop(true, "floating");
  // Without skipTransformProcessType, Electron hides the app's Dock icon to float over full screen.
  child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  lockDownLocalPopoutWebContents(child.webContents, kind === "artifact");
  if (kind === "artifact") allowArtifactZoom(child.webContents);
  child.showInactive();
}

/**
 * Configures the popped-out computer watch window so it stays above other apps
 * and never navigates or spawns child windows.
 */
export function attachComputerPopoutWindow(child) {
  child.setAlwaysOnTop(true, "floating");
  lockDownLocalPopoutWebContents(child.webContents);
}
