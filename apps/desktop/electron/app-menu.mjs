import { menuLabel, menuRole } from "./menu-language.mjs";

// Native application menu: template installation, the macOS/system menu
// actions that forward into the renderer (settings, updates, sidebar, zoom),
// and Windows/Linux menu-bar visibility. Extracted from main.mjs as a
// factory (createRuntimeManager pattern); the NATIVE_MENU_* channels are
// consumed by the preload bridge.
import { BrowserWindow, Menu, shell } from "electron";
import { runDetachedTask } from "./process-resilience.mjs";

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
      label: menuLabel("Close", "关闭"),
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
                { role: "about" },
                {
                  label: menuLabel("Check for Updates...", "检查更新…"),
                  click: () => {
                    runDetachedTask("check for updates from menu", checkForUpdatesFromNativeMenu);
                  },
                },
                { type: "separator" },
                {
                  label: menuLabel("Settings...", "设置…"),
                  accelerator: "Command+,",
                  click: () => {
                    runDetachedTask("open settings from menu", openSettingsFromNativeMenu);
                  },
                },
                { type: "separator" },
                menuRole("services"),
                { type: "separator" },
                { role: "hide" },
                menuRole("hideOthers"),
                menuRole("unhide"),
                { type: "separator" },
                { role: "quit" },
              ],
            },
          ]
        : []),
      {
        label: menuLabel("File", "文件"),
        submenu: [
          ...(isMac
            ? []
            : [
                {
                  label: menuLabel("Settings", "设置"),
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
        label: menuLabel("Edit", "编辑"),
        submenu: [
          menuRole("undo"),
          menuRole("redo"),
          { type: "separator" },
          menuRole("cut"),
          menuRole("copy"),
          menuRole("paste"),
          ...(isMac
            ? [
                menuRole("pasteAndMatchStyle"),
                menuRole("delete"),
                menuRole("selectAll"),
                { type: "separator" },
                {
                  label: menuLabel("Speech", "朗读"),
                  submenu: [
                    menuRole("startSpeaking"),
                    menuRole("stopSpeaking"),
                  ],
                },
                { type: "separator" },
                {
                  label: menuLabel("Settings...", "设置…"),
                  click: () => {
                    runDetachedTask("open settings from menu", openSettingsFromNativeMenu);
                  },
                },
              ]
            : [
                menuRole("delete"),
                { type: "separator" },
                menuRole("selectAll"),
              ]),
        ],
      },
      {
        label: menuLabel("View", "视图"),
        submenu: [
          {
            label: menuLabel("Toggle Sidebar", "显示或隐藏侧边栏"),
            accelerator: "CommandOrControl+B",
            click: () => {
              runDetachedTask("toggle sidebar from menu", toggleSidebarFromNativeMenu);
            },
          },
          { type: "separator" },
          menuRole("reload"),
          menuRole("forceReload"),
          menuRole("toggleDevTools"),
          { type: "separator" },
          {
            label: menuLabel("Actual Size", "实际大小"),
            accelerator: "CommandOrControl+0",
            click: () => {
              runDetachedTask("reset zoom from menu", () => zoomFromNativeMenu("reset"));
            },
          },
          {
            label: menuLabel("Zoom In", "放大"),
            accelerator: "CommandOrControl+Plus",
            click: () => {
              runDetachedTask("zoom in from menu", () => zoomFromNativeMenu("in"));
            },
          },
          {
            label: menuLabel("Zoom Out", "缩小"),
            accelerator: "CommandOrControl+-",
            click: () => {
              runDetachedTask("zoom out from menu", () => zoomFromNativeMenu("out"));
            },
          },
          { type: "separator" },
          menuRole("togglefullscreen"),
        ],
      },
      {
        label: menuLabel("Window", "窗口"),
        submenu: [
          menuRole("minimize"),
          menuRole("zoom"),
          ...(isMac
            ? [
                { type: "separator" },
                menuRole("front"),
                { type: "separator" },
                menuRole("window"),
              ]
            : [
                closeItem,
              ]),
        ],
      },
      {
        ...menuRole("help"),
        submenu: [
          ...(isMac
            ? []
            : [
                {
                  label: menuLabel("Check for Updates...", "检查更新…"),
                  click: () => {
                    runDetachedTask("check for updates from menu", checkForUpdatesFromNativeMenu);
                  },
                },
                { type: "separator" },
              ]),
          {
            label: menuLabel("Docs", "使用文档"),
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
