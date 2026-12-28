// From apps/desktop: pnpm exec electron test/extension-shortcuts-native.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, globalShortcut, ipcMain } from "electron";
import { registerComputerTerminalIpc } from "../electron/computer-terminal-host.mjs";
import { registerExtensionShortcuts } from "../electron/extension-shortcuts.mjs";

const root = mkdtempSync(join(tmpdir(), "extension-key-"));
app.setPath("userData", root);
app.dock?.hide();
const chord = "CommandOrControl+Alt+Shift+U";
const document = new URL("about:blank");
const result = Promise.withResolvers();
let fire;
let window;
let clear;
let stage = "launch";
const timeout = setTimeout(() => {
  console.error(`Timed out during ${stage}`);
  clear?.();
  app.exit(1);
}, 15000);
app.on("quit", () => rmSync(root, { force: true, recursive: true }));

async function check() {
  await app.whenReady();
  for (const channel of ["window-fullscreen-sync", "window-in-view-sync", "desktop-bootstrap-sync",
    "desktop-distribution-sync", "analytics:launch-id", "app-packaged-sync"]) {
    ipcMain.on(`openwork:${channel}`, event => { event.returnValue = null; });
  }
  window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: fileURLToPath(new URL("../electron/preload.mjs", import.meta.url)),
      sandbox: false, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  const isTrusted = registerComputerTerminalIpc({ ipcMain, getWindow: () => window, document });
  clear = registerExtensionShortcuts({
    ipcMain, isTrusted, assertActivation() {}, isQuitting: () => false,
    globalShortcut: {
      register(key, callback) {
        assert.equal(key, chord);
        if (!globalShortcut.register(key, callback)) {
          result.reject(new Error("Shortcut unavailable"));
          return false;
        }
        fire = callback;
        result.resolve();
        return true;
      },
      unregister: key => globalShortcut.unregister(key),
    },
  });
  const contents = window.webContents;
  stage = "loading the preload";
  contents.on("preload-error", (_, _path, error) => console.error(error));
  contents.on("console-message", details => { if (details.level === "error") console.error(details.message); });
  await window.loadURL(document.href);
  assert.equal(globalShortcut.isRegistered(chord), false);
  stage = "connecting the preload";
  assert.equal(await contents.executeJavaScript("typeof window.__OPENWORK_ELECTRON__?.onExtensionShortcut"), "function");
  await contents.executeJavaScript(`
    window.key = Promise.withResolvers();
    window.disposeKeys = window.__OPENWORK_ELECTRON__.onExtensionShortcut(["U"], window.key.resolve);
    true
  `);
  stage = "registering the native key";
  await Promise.race([result.promise, contents.executeJavaScript("window.key.promise").then(() => {
    throw new Error("The preload refused the shortcut");
  })]);
  assert.equal(globalShortcut.isRegistered(chord), true);
  assert.equal(window.isFocused(), false);
  // Exercise the registered callback without synthesizing input into another app.
  stage = "delivering to the renderer";
  fire();
  assert.equal(await contents.executeJavaScript("window.key.promise"), "U");
  assert.equal(window.isFocused(), false);
  stage = "releasing on reload";
  await window.loadURL("about:blank?reloaded");
  assert.equal(globalShortcut.isRegistered(chord), false);
  fire();
  assert.equal(await contents.executeJavaScript("typeof window.key"), "undefined");
  console.log("Registered while hidden, delivered through the isolated preload, released on reload.");
}

check().then(() => 0, error => { console.error(error); return 1; }).then(status => {
  clearTimeout(timeout);
  clear?.();
  window?.destroy();
  app.exit(status);
});
