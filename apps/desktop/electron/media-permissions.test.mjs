import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  installBrowserPartitionPermissionHandlers,
  installMediaPermissionHandlers,
  shouldAllowMainWindowPermission,
} from "./media-permissions.mjs";

const mainWindow = { webContents: { id: 1 } };
const otherContents = { id: 2 };

describe("shouldAllowMainWindowPermission (default session)", () => {
  it("denies display-capture for the main window and rejects non-main webContents", () => {
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "display-capture",
        origin: "file:///Applications/OpenWork.app/Contents/Resources/app-dist/index.html",
        details: {},
        mainWindow,
      }),
      false,
    );
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "display-capture",
        origin: "http://127.0.0.1:5173",
        details: {},
        mainWindow,
      }),
      false,
    );
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: otherContents,
        permission: "display-capture",
        origin: "https://example.com",
        details: {},
        mainWindow,
      }),
      false,
    );
  });

  it("allows audio-only media for local main window and denies video or empty mediaTypes", () => {
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "media",
        origin: "http://localhost:5173",
        details: { mediaTypes: ["audio"] },
        mainWindow,
      }),
      true,
    );
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "media",
        origin: "http://localhost:5173",
        details: { mediaTypes: ["audio", "video"] },
        mainWindow,
      }),
      false,
    );
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "media",
        origin: "http://localhost:5173",
        details: { mediaTypes: [] },
        mainWindow,
      }),
      false,
    );
    assert.equal(
      shouldAllowMainWindowPermission({
        webContents: mainWindow.webContents,
        permission: "media",
        origin: "https://example.com",
        details: { mediaTypes: ["audio"] },
        mainWindow,
      }),
      false,
    );
  });

  it("enforces display-capture denial through both request and check handlers on defaultSession", () => {
    let requestHandler = null;
    let checkHandler = null;
    installMediaPermissionHandlers({
      defaultSession: {
        setPermissionRequestHandler: (fn) => { requestHandler = fn; },
        setPermissionCheckHandler: (fn) => { checkHandler = fn; },
      },
    }, () => mainWindow);

    let requestResult = null;
    requestHandler(mainWindow.webContents, "display-capture", (allowed) => { requestResult = allowed; }, {
      requestingUrl: "http://127.0.0.1:5173/",
    });
    assert.equal(requestResult, false);
    assert.equal(
      checkHandler(mainWindow.webContents, "display-capture", "http://127.0.0.1:5173", {}),
      false,
    );
  });
});

describe("installBrowserPartitionPermissionHandlers (persist:openwork-browser)", () => {
  it("denies display-capture through both request and check handlers while leaving other permissions unchanged", () => {
    let requestHandler = null;
    let checkHandler = null;
    const browserPartitionSession = {
      setPermissionRequestHandler: (fn) => { requestHandler = fn; },
      setPermissionCheckHandler: (fn) => { checkHandler = fn; },
    };

    installBrowserPartitionPermissionHandlers(browserPartitionSession);

    let displayCaptureAllowed = null;
    requestHandler(otherContents, "display-capture", (allowed) => { displayCaptureAllowed = allowed; });
    assert.equal(displayCaptureAllowed, false);
    assert.equal(checkHandler(otherContents, "display-capture"), false);

    let clipboardAllowed = null;
    requestHandler(otherContents, "clipboard-sanitized-write", (allowed) => { clipboardAllowed = allowed; });
    assert.equal(clipboardAllowed, true);
    assert.equal(checkHandler(otherContents, "clipboard-sanitized-write"), true);
  });
});

it("only allows camera during a host capture request in the trusted main frame", () => {
  const input = { webContents: mainWindow.webContents, permission: "media", origin: "http://localhost:5173",
    details: { isMainFrame: true, mediaTypes: ["audio", "video"] }, mainWindow, cameraRequested: true };
  assert.equal(shouldAllowMainWindowPermission(input), true);
  assert.equal(shouldAllowMainWindowPermission({ ...input, cameraRequested: false }), false);
  assert.equal(shouldAllowMainWindowPermission({ ...input, details: { ...input.details, isMainFrame: false } }), false);
  assert.equal(shouldAllowMainWindowPermission({ ...input, origin: "http://mcp-test.localhost:5173" }), false);
});
