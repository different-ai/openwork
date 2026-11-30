import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { installMediaPermissionHandlers, shouldAllowMainWindowPermission } from "./media-permissions.mjs";

const mainWindow = { webContents: { id: 1 } };
const browserTabContents = { id: 2 };

describe("shouldAllowMainWindowPermission", () => {
  it("denies display-capture for the main window and for browser tabs", () => {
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
        webContents: browserTabContents,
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

  it("enforces display-capture denial through both request and check handlers", () => {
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
