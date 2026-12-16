import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  attachComputerPopoutWindow,
  attachFloatingViewWindow,
  computerPopoutWindowOptions,
  floatingViewWindowOptions,
  titleBarOverlayOptions,
} from "./floating-view-window.mjs";

function fakeChildWindow() {
  const listeners = new Map();
  let windowOpenHandler = null;
  const calls = [];
  return {
    calls,
    listeners,
    getWindowOpenHandler: () => windowOpenHandler,
    setAlwaysOnTop: (...args) => calls.push(["setAlwaysOnTop", ...args]),
    setVisibleOnAllWorkspaces: (...args) => calls.push(["setVisibleOnAllWorkspaces", ...args]),
    showInactive: () => calls.push(["showInactive"]),
    webContents: {
      setWindowOpenHandler: (fn) => { windowOpenHandler = fn; },
      on: (event, fn) => listeners.set(event, fn),
    },
  };
}

describe("floatingViewWindowOptions", () => {
  it("allows only about:blank under the reserved floating-view prefix with same-sandbox portal preferences", () => {
    const options = floatingViewWindowOptions({
      url: "about:blank",
      frameName: "openwork-floating-browser",
      dark: true,
      platform: "darwin",
    });
    assert.ok(options);
    assert.deepEqual(options.webPreferences, {
      preload: undefined,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    });
  });

  it("reserves artifact portal windows for Mac", () => {
    const frameName = "openwork-floating-artifact-1";
    const request = { url: "about:blank", frameName };
    assert.ok(floatingViewWindowOptions({ ...request, platform: "darwin" }));
    for (const platform of ["linux", "win32"]) {
      assert.equal(floatingViewWindowOptions({ ...request, platform }), null);
    }
    assert.equal(floatingViewWindowOptions({ url: "https://example.com", frameName, platform: "darwin" }), null);
    assert.equal(floatingViewWindowOptions({ url: "about:blank", frameName: "openwork-floating-artifact-anything", platform: "darwin" }), null);
  });

  it("rejects remote URLs and non-matching frame names", () => {
    assert.equal(floatingViewWindowOptions({ url: "https://example.com", frameName: "openwork-floating-browser" }), null);
    assert.equal(floatingViewWindowOptions({ url: "file:///tmp/x.html", frameName: "openwork-floating-browser" }), null);
    assert.equal(floatingViewWindowOptions({ url: "about:blank", frameName: "other-window" }), null);
  });
});

describe("titleBarOverlayOptions", () => {
  it("colors the Windows and Linux window buttons like the header in each theme", () => {
    assert.deepEqual(titleBarOverlayOptions(true), { height: 40, color: "#111113", symbolColor: "#edeef0" });
    assert.deepEqual(titleBarOverlayOptions(false), { height: 40, color: "#fcfcfd", symbolColor: "#1c2024" });
  });

  it("gives a popped-out browser on Windows the same themed buttons", () => {
    const options = floatingViewWindowOptions({
      url: "about:blank",
      frameName: "openwork-floating-browser",
      dark: true,
      platform: "win32",
    });
    assert.deepEqual(options.titleBarOverlay, titleBarOverlayOptions(true));
  });
});

describe("computerPopoutWindowOptions", () => {
  it("allows only about:blank under the reserved computer-popout frame name with same-sandbox portal preferences", () => {
    const options = computerPopoutWindowOptions({
      url: "about:blank",
      frameName: "openwork-computer-view-1",
    });
    assert.ok(options);
    assert.deepEqual(options.webPreferences, {
      preload: undefined,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    });
  });

  it("rejects remote URLs and non-matching frame names", () => {
    assert.equal(computerPopoutWindowOptions({ url: "https://example.com", frameName: "openwork-computer-view-1" }), null);
    assert.equal(computerPopoutWindowOptions({ url: "about:blank", frameName: "openwork-computer-view-abc" }), null);
    assert.equal(computerPopoutWindowOptions({ url: "about:blank", frameName: "openwork-floating-browser" }), null);
  });
});

describe("pop-out window navigation lockdown", () => {
  it("allows the artifact's direct sandbox proxy and inert subframes without allowing redirects or new windows", () => {
    const child = fakeChildWindow();
    attachFloatingViewWindow(child, "artifact");
    const navigate = child.listeners.get("will-frame-navigate");
    const redirects = child.listeners.get("will-redirect");
    const mainFrame = { parent: null };
    const proxyFrame = { parent: mainFrame };
    const previewFrame = { parent: proxyFrame };
    const proxy = "https://worker.example/mcp-apps/sandbox.html?hostOrigin=null&csp=%7B%7D";
    const prevented = (handler, options) => {
      let blocked = false;
      handler({ isMainFrame: false, frame: proxyFrame, initiator: mainFrame, url: proxy,
        ...options, preventDefault: () => { blocked = true; } });
      return blocked;
    };
    assert.equal(prevented(navigate, {}), false);
    assert.equal(prevented(navigate, { frame: previewFrame, url: "about:srcdoc" }), false);
    assert.equal(prevented(navigate, { isMainFrame: true }), true);
    assert.equal(prevented(navigate, { frame: previewFrame, initiator: proxyFrame }), true);
    assert.equal(prevented(navigate, { initiator: proxyFrame }), true);
    assert.equal(prevented(navigate, { url: "https://worker.example/other.html" }), true);
    assert.equal(prevented(navigate, { url: "file:///mcp-apps/sandbox.html?hostOrigin=null&csp=%7B%7D" }), true);
    assert.equal(prevented(redirects, {}), true);
    assert.deepEqual(child.getWindowOpenHandler()(), { action: "deny" });
  });

  for (const [name, attach] of [
    ["attachFloatingViewWindow", attachFloatingViewWindow],
    ["attachComputerPopoutWindow", attachComputerPopoutWindow],
  ]) {
    it(`${name} denies child popups, navigations, subframe navigations, and redirects`, () => {
      const child = fakeChildWindow();
      attach(child);
      assert.deepEqual(child.getWindowOpenHandler()(), { action: "deny" });
      for (const eventName of ["will-navigate", "will-frame-navigate", "will-redirect"]) {
        const handler = child.listeners.get(eventName);
        assert.equal(typeof handler, "function", `${name} must register ${eventName}`);
        let prevented = false;
        handler({ preventDefault: () => { prevented = true; } });
        assert.equal(prevented, true, `${name} must prevent ${eventName}`);
      }
    });
  }
});
