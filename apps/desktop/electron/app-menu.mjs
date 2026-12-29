// Native application menu: template installation, the macOS/system menu
// actions that forward into the renderer (settings, updates, sidebar, zoom),
// and Windows/Linux menu-bar visibility. Extracted from main.mjs as a
// factory (createRuntimeManager pattern); the NATIVE_MENU_* channels are
// consumed by the preload bridge.
import { BrowserWindow, Menu, shell } from "electron";
import { runDetachedTask } from "./process-resilience.mjs";
import { nativeRole, nativeText } from "./native-language.mjs";

const NATIVE_MENU_OPEN_SETTINGS_EVENT = "openwork:native-menu:open-settings";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "openwork:native-menu:toggle-sidebar";
const NATIVE_MENU_CHECK_UPDATES_EVENT = "openwork:native-menu:check-updates";
const NATIVE_MENU_ZOOM_EVENT = "openwork:native-menu:zoom";

export function createApplicationMenu({ appName, docsUrl, getWindow, closeBrowserTab, helpDebugItems = () => [] }) {
  let applicationMenuVisible = process.platform === "darwin";
  let currentAppName = appName;

  async function openSettingsFromNativeMenu() {
    const win = await getWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(NATIVE_MENU_OPEN_SETTINGS_EVENT);
  }

  async function checkForUpdatesFromNativeMenu() {
    const win = await getWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(NATIVE_MENU_CHECK_UPDATES_EVENT);
  }

  async function toggleSidebarFromNativeMenu() {
    const win = await getWindow();
    win.webContents.send(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT);
  }

  // Zoom must flow through the renderer's font-zoom pathway so the persisted
  // preference and the applied webContents zoom factor never drift apart. The
  // built-in resetZoom/zoomIn/zoomOut roles bypass that pathway (and zoom
  // whichever webContents is focused, including the embedded browser view).
  async function zoomFromNativeMenu(action) {
    const win = await getWindow();
    win.webContents.send(NATIVE_MENU_ZOOM_EVENT, action);
  }

  function install() {
    const isMac = process.platform === "darwin";
    const closeItem = {
      label: nativeText("Close"),
      accelerator: "CommandOrControl+W",
      click: (_item, focusedWindow) => {
        const host = focusedWindow ?? BrowserWindow.getFocusedWindow();
        if (host && !closeBrowserTab?.(host)) host.close();
      },
    };
    const template = /** @type {import("electron").MenuItemConstructorOptions[]} */ ([
      ...(isMac
        ? [
            {
              label: currentAppName,
              submenu: [
                nativeRole("about", { name: currentAppName }),
                {
                  label: nativeText("Check for Updates..."),
                  click: () => {
                    runDetachedTask("check for updates from menu", checkForUpdatesFromNativeMenu);
                  },
                },
                { type: "separator" },
                {
                  label: nativeText("Settings..."),
                  accelerator: "Command+,",
                  click: () => {
                    runDetachedTask("open settings from menu", openSettingsFromNativeMenu);
                  },
                },
                { type: "separator" },
                nativeRole("services"),
                { type: "separator" },
                nativeRole("hide", { name: currentAppName }),
                nativeRole("hideOthers"),
                nativeRole("unhide"),
                { type: "separator" },
                nativeRole("quit", { name: currentAppName }),
              ],
            },
          ]
        : []),
      {
        label: nativeText("File"),
        submenu: [
          ...(isMac
            ? []
            : [
                {
                  label: nativeText("Settings"),
                  accelerator: "Control+,",
                  click: () => {
                    runDetachedTask("open settings from menu", openSettingsFromNativeMenu);
                  },
                },
                { type: "separator" },
              ]),
          closeItem,
        ],
      },
      {
        label: nativeText("Edit"),
        submenu: [
          nativeRole("undo"),
          nativeRole("redo"),
          { type: "separator" },
          nativeRole("cut"),
          nativeRole("copy"),
          nativeRole("paste"),
          ...(isMac
            ? [
                nativeRole("pasteAndMatchStyle"),
                nativeRole("delete"),
                nativeRole("selectAll"),
                { type: "separator" },
                {
                  label: nativeText("Speech"),
                  submenu: [
                    nativeRole("startSpeaking"),
                    nativeRole("stopSpeaking"),
                  ],
                },
                { type: "separator" },
                {
                  label: nativeText("Settings..."),
                  click: () => {
                    runDetachedTask("open settings from menu", openSettingsFromNativeMenu);
                  },
                },
              ]
            : [
                nativeRole("delete"),
                { type: "separator" },
                nativeRole("selectAll"),
              ]),
        ],
      },
      {
        label: nativeText("View"),
        submenu: [
          {
            label: nativeText("Toggle Sidebar"),
            accelerator: "CommandOrControl+B",
            click: () => {
              runDetachedTask("toggle sidebar from menu", toggleSidebarFromNativeMenu);
            },
          },
          { type: "separator" },
          nativeRole("reload"),
          nativeRole("forceReload"),
          nativeRole("toggleDevTools"),
          { type: "separator" },
          {
            label: nativeText("Actual Size"),
            accelerator: "CommandOrControl+0",
            click: () => {
              runDetachedTask("reset zoom from menu", () => zoomFromNativeMenu("reset"));
            },
          },
          {
            label: nativeText("Zoom In"),
            accelerator: "CommandOrControl+Plus",
            click: () => {
              runDetachedTask("zoom in from menu", () => zoomFromNativeMenu("in"));
            },
          },
          {
            label: nativeText("Zoom Out"),
            accelerator: "CommandOrControl+-",
            click: () => {
              runDetachedTask("zoom out from menu", () => zoomFromNativeMenu("out"));
            },
          },
          { type: "separator" },
          nativeRole("togglefullscreen"),
        ],
      },
      {
        label: nativeText("Window"),
        submenu: [
          nativeRole("minimize"),
          nativeRole("zoom"),
          ...(isMac
            ? [
                { type: "separator" },
                nativeRole("front"),
                { type: "separator" },
                { role: "window" },
              ]
            : [
                closeItem,
              ]),
        ],
      },
      {
        ...nativeRole("help"),
        submenu: [
          ...(isMac
            ? []
            : [
                {
                  label: nativeText("Check for Updates..."),
                  click: () => {
                    runDetachedTask("check for updates from menu", checkForUpdatesFromNativeMenu);
                  },
                },
                { type: "separator" },
              ]),
          {
            label: nativeText("Docs"),
            click: () => {
              runDetachedTask("open documentation from menu", () => shell.openExternal(docsUrl));
            },
          },
          ...helpDebugItems(),
        ],
      },
    ]);

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function applyVisibility(window) {
    if (process.platform === "darwin") return;
    window.setAutoHideMenuBar(false);
    window.setMenuBarVisibility(applicationMenuVisible);
  }

  function setVisible(visible) {
    applicationMenuVisible = visible === true;
    for (const window of BrowserWindow.getAllWindows()) {
      applyVisibility(window);
    }
    return applicationMenuVisible;
  }

  function setAppName(nextAppName) {
    currentAppName = typeof nextAppName === "string" && nextAppName.trim() ? nextAppName.trim() : appName;
    install();
    return currentAppName;
  }

  return { install, applyVisibility, setVisible, setAppName };
}
