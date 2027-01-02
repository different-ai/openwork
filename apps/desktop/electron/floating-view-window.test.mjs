import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  artifactZoomAfterKey,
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
  let zoom = 1;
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
      getZoomFactor: () => zoom,
      setZoomFactor: (next) => { zoom = next; },
      setVisualZoomLevelLimits: async (...args) => { calls.push(["setVisualZoomLevelLimits", ...args]); },
    },
  };
}

describe("artifact window zoom", () => {
  const key = (value, extra = {}) => ({ type: "keyDown", key: value, meta: true, control: false, alt: false, ...extra });
  it("answers only the platform zoom shortcuts and stays in range", () => {
    assert.equal(artifactZoomAfterKey(key("="), 1, "darwin"), 1.1);
    assert.equal(artifactZoomAfterKey(key("-"), 1.1, "darwin"), 1);
    assert.equal(artifactZoomAfterKey(key("0"), 2.4, "darwin"), 1);
    assert.equal(artifactZoomAfterKey(key("+"), 3, "darwin"), 3);
    assert.equal(artifactZoomAfterKey(key("-"), 0.5, "darwin"), 0.5);
    for (const input of [key("s"), key("=", { meta: false }), key("=", { alt: true }), key("=", { type: "keyUp" })]) {
      assert.equal(artifactZoomAfterKey(input, 1, "darwin"), null);
    }
  });
  it("zooms artifact windows only", () => {
    const artifact = fakeChildWindow();
    attachFloatingViewWindow(artifact, "artifact");
    let handled = 0;
    const mod = process.platform === "darwin" ? { meta: true } : { meta: false, control: true };
    artifact.listeners.get("before-input-event")({ preventDefault: () => { handled += 1; } }, key("=", mod));
    assert.equal(artifact.webContents.getZoomFactor(), 1.1);
    assert.equal(handled, 1);
    const recorder = fakeChildWindow();
    attachFloatingViewWindow(recorder, "surface");
    assert.equal(recorder.listeners.has("before-input-event"), false);
  });
});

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

  it("bounds Mac surface sizes and keeps their documents local without an app bridge", () => {
    const frameName = "openwork-floating-surface-1";
    const request = { url: "about:blank", frameName, platform: "darwin", features: "popup,width=360,height=140,left=42,top=30" };
    const options = floatingViewWindowOptions(request);
    assert.ok(options);
    assert.equal(options.frame, false);
    assert.equal(options.resizable, false);
    assert.equal(options.width, 360);
    assert.equal(options.height, 140);
    const bounded = floatingViewWindowOptions({ ...request, features: "width=9999,height=1" });
    assert.equal(bounded.width, 640);
    assert.equal(bounded.height, 48);
    assert.equal(floatingViewWindowOptions({ ...request, frameName: "openwork-floating-surface-4" }), null);
    assert.equal(floatingViewWindowOptions({ ...request, frameName: "openwork-floating-surface-2" }).width, 360);
    assert.equal(floatingViewWindowOptions({ ...request, frameName: "openwork-floating-surface-3" }).height, 140);
    assert.equal(options.webPreferences.nodeIntegration, false);
    assert.equal(options.webPreferences.preload, undefined);
    assert.equal(options.webPreferences.contextIsolation, true);
    assert.equal(floatingViewWindowOptions({ ...request, url: "https://example.org" }), null);
    assert.equal(floatingViewWindowOptions({ ...request, frameName: frameName + "-extra" }), null);
    assert.equal(floatingViewWindowOptions({ ...request, platform: "linux" }), null);
    const child = fakeChildWindow();
    attachFloatingViewWindow(child, "surface");
    assert.deepEqual(child.calls[0], ["setAlwaysOnTop", true, "floating"]);
    assert.deepEqual(child.getWindowOpenHandler()({}), { action: "deny" });
    let denied = false;
    child.listeners.get("will-navigate")({ preventDefault: () => { denied = true; } });
    assert.ok(denied);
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
