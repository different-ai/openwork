import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { showWhenReady } from "./show-when-ready.mjs";

function setup(platform) {
  const window = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
  });
  const calls = { shown: 0 };
  showWhenReady(window, () => { calls.shown += 1; }, platform);
  return { window, calls };
}

test("shows a Linux window that loads without ever painting", () => {
  const { window, calls } = setup("linux");
  window.webContents.emit("did-finish-load");
  assert.equal(calls.shown, 1);
});

test("shows a Linux window once when it both paints and loads", () => {
  const { window, calls } = setup("linux");
  window.emit("ready-to-show");
  window.webContents.emit("did-finish-load");
  assert.equal(calls.shown, 1);
});

test("waits for the first paint on other platforms", () => {
  const { window, calls } = setup("darwin");
  window.webContents.emit("did-finish-load");
  assert.equal(calls.shown, 0);
  window.emit("ready-to-show");
  assert.equal(calls.shown, 1);
});
