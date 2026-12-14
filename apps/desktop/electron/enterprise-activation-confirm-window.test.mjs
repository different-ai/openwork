import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { createEnterpriseActivationConfirmWindow } from "./enterprise-activation-confirm-window.mjs";
import { buildEnterpriseActivationConfirmationView } from "./enterprise-activation-confirm.mjs";

const frameInset = process.platform === "darwin" ? 32 : 0;

function setup({ loadError = false, createError = false, dark = false } = {}) {
  let sheet;
  const sizes = [];
  const handlers = new Map();
  const ipcMain = {
    handleOnce(channel, handler) {
      assert.ok(!handlers.has(channel));
      handlers.set(channel, (...args) => {
        handlers.delete(channel);
        return handler(...args);
      });
    },
    removeHandler: (channel) => handlers.delete(channel),
  };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      if (createError) throw new Error("Create failed");
      sheet = this;
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler: (handler) => { this.open = handler; },
      });
    }
    async loadFile(file, { query }) {
      assert.match(file, /enterprise-activation-confirm\.html$/);
      this.id = query.id;
      if (loadError) throw new Error("Load failed");
    }
    setContentSize(width, height) { sizes.push([width, height]); }
    show() { this.shownAt = sizes.at(-1); }
    isDestroyed() { return this.destroyed === true; }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }
  const parent = Object.assign(new EventEmitter(), {
    destroyed: false,
    isDestroyed() { return this.destroyed === true; },
    destroy({ closeChild = false } = {}) {
      this.destroyed = true;
      if (closeChild && sheet && !sheet.isDestroyed()) sheet.destroy();
      this.emit("closed");
    },
  });
  const view = buildEnterpriseActivationConfirmationView({ origin: "https://portal.example.test", apiOrigin: "https://api-portal.example.test" });
  const outcome = createEnterpriseActivationConfirmWindow({ BrowserWindow, ipcMain, nativeTheme: { shouldUseDarkColors: dark } })(parent, view);
  const event = sheet && { sender: sheet.webContents, senderFrame: sheet.webContents.mainFrame };
  const invoke = (action, source, ...args) => handlers.get(`enterprise-activation-confirm:${sheet.id}:${action}`)(source, ...args);
  const open = async (height = 284) => {
    const { nonce } = invoke("view", event);
    assert.equal(invoke("resize", event, nonce, height), true);
    await setImmediate();
    return nonce;
  };
  const cleaned = () => {
    assert.equal(handlers.size, 0);
    assert.equal(parent.listenerCount("closed"), 0);
    if (sheet) assert.equal(sheet.isDestroyed(), true);
  };
  return { sheet, parent, view, event, invoke, outcome, open, cleaned };
}

test("parented sheet is sandboxed and sized before showing, with navigation denied", async () => {
  const s = setup({ dark: true });
  const { webPreferences, ...options } = s.sheet.options;
  assert.deepEqual(options, { parent: s.parent, modal: true, show: false, width: 480, height: 220, useContentSize: true,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, frame: false,
    transparent: false, backgroundColor: "#18191b", title: s.view.heading });
  assert.match(webPreferences.preload, /enterprise-activation-confirm-preload\.cjs$/);
  assert.deepEqual({ ...webPreferences, preload: null }, { sandbox: true, contextIsolation: true, nodeIntegration: false,
    webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, preload: null });
  let prevented = false;
  s.sheet.webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(s.sheet.open(), { action: "deny" });
  assert.equal(s.sheet.shownAt, undefined);
  const nonce = await s.open(900);
  assert.deepEqual(s.sheet.shownAt, [480, 520 + frameInset]);
  assert.equal(s.invoke("decision", s.event, nonce, "declined"), true);
  assert.deepEqual(await s.outcome, { status: "declined" });
  s.cleaned();
});

test("only the sheet's main frame receives the immutable view or can resize and decide with its nonce", async () => {
  const s = setup();
  const wrongSender = { ...s.event, sender: {} };
  const wrongFrame = { ...s.event, senderFrame: {} };
  for (const event of [wrongSender, wrongFrame]) assert.equal(s.invoke("view", event), false);
  const original = structuredClone(s.view);
  s.view.rows[0].value = "https://api.other-vendor.org";
  const { view, nonce } = s.invoke("view", s.event);
  assert.deepEqual(view, original);
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.rows) && view.rows.every(Object.isFrozen));
  assert.match(nonce, /^[0-9a-f-]{36}$/);
  assert.throws(() => s.invoke("view", s.event));
  assert.equal(s.invoke("decision", s.event, nonce, "approved"), false);
  for (const event of [wrongSender, wrongFrame]) assert.equal(s.invoke("resize", event, nonce, 240), false);
  assert.equal(s.invoke("resize", s.event, "wrong", 240), false);
  assert.equal(s.invoke("resize", s.event, nonce, NaN), false);
  assert.equal(s.invoke("resize", s.event, nonce, 100), true);
  await setImmediate();
  assert.deepEqual(s.sheet.shownAt, [480, 220 + frameInset]);
  for (const event of [wrongSender, wrongFrame]) assert.equal(s.invoke("decision", event, nonce, "approved"), false);
  assert.equal(s.invoke("decision", s.event, "wrong", "approved"), false);
  assert.equal(s.invoke("decision", s.event, nonce, "unavailable"), false);
  assert.equal(s.invoke("decision", s.event, nonce, "approved"), true);
  assert.deepEqual(await s.outcome, { status: "approved" });
  s.cleaned();
});

test("concurrent sheets use distinct channels and cannot reuse a nonce", async () => {
  const a = setup();
  const b = setup();
  const first = await a.open();
  const second = await b.open();
  assert.notEqual(a.sheet.id, b.sheet.id);
  assert.notEqual(first, second);
  assert.equal(b.invoke("decision", b.event, first, "approved"), false);
  a.sheet.destroy();
  b.sheet.destroy();
  assert.deepEqual(await Promise.all([a.outcome, b.outcome]), [{ status: "declined" }, { status: "declined" }]);
  a.cleaned();
  b.cleaned();
});

test("Escape declines and removes the decision handler", async () => {
  const s = setup();
  await s.open();
  let prevented = false;
  s.sheet.webContents.emit("before-input-event", { preventDefault: () => { prevented = true; } }, { type: "keyDown", key: "Escape" });
  assert.equal(prevented, true);
  assert.deepEqual(await s.outcome, { status: "declined" });
  s.cleaned();
});

for (const failure of ["loadError", "createError", "renderer exit"]) {
  test(`${failure} reports unavailable and cleans up the sheet`, async () => {
    const s = setup({ [failure]: true });
    if (failure === "renderer exit") s.sheet.webContents.emit("render-process-gone");
    assert.deepEqual(await s.outcome, { status: "unavailable" });
    s.cleaned();
  });
}

test("closing before the view arrives declines and removes unused handlers", async () => {
  const s = setup();
  s.sheet.destroy();
  assert.deepEqual(await s.outcome, { status: "declined" });
  s.cleaned();
});

for (const [phase, openFirst] of [["before show", false], ["after show", true]]) {
  for (const [label, closeChild] of [["child closes", true], ["child survives", false]]) {
    test(`parent destruction ${phase} (${label}) reports unavailable and cleans up`, async () => {
      const s = setup();
      if (openFirst) await s.open();
      s.parent.destroy({ closeChild });
      assert.deepEqual(await s.outcome, { status: "unavailable" });
      s.cleaned();
    });
  }
}
