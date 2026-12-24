// Contract tests for passkeys from a phone in the built-in browser. These use
// a fake session emitter shaped like the upstream Electron events; they prove
// OpenWork's gating, tab binding and cleanup, not the phone or Bluetooth
// transport, which only a real phone and a hybrid-capable Electron can prove.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  PHONE_PASSKEY_COMPLETED_EVENT,
  PHONE_PASSKEY_REQUEST_EVENT,
  PHONE_PASSKEY_UPDATE_EVENT,
  createBrowserPhonePasskeys,
  isPasskeyOrigin,
} from "../electron/browser-phone-passkeys.mjs";
import { openPhonePasskeySheet, phonePasskeyStateLine, renderPhonePasskeySheetHtml } from "../electron/phone-passkey-sheet.mjs";

const QR = `FIDO:/${"0123456789".repeat(20)}`;

function harness({ onScreen = new Set(["tab-1"]), owners = new Map([["tab-1", "ses-a"], ["tab-2", "ses-b"]]), ...options } = {}) {
  const session = new EventEmitter();
  const host = { current: "main" };
  const frames = new Map();
  const sheets = [];
  const requested = [];
  const shown = { count: 0 };
  const passkeys = createBrowserPhonePasskeys({
    getSession: () => session,
    tabForFrame: (frame) => frames.get(frame) ?? null,
    ownerOf: (tabId) => owners.get(tabId),
    isTabOnScreen: (tabId) => onScreen.has(tabId),
    sheetHost: () => host.current,
    onRequested: (tabId) => requested.push(tabId),
    onShown: () => { shown.count += 1; },
    openSheet: (view, actions) => {
      const sheet = { views: [view], actions, closed: false, update(next) { this.views.push(next); }, close() { this.closed = true; } };
      sheets.push(sheet);
      return sheet;
    },
    ...options,
  });
  const ask = (tabId, extra = {}) => {
    const asked = frame(tabId, extra);
    request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: asked, ...extra.details });
    return asked;
  };
  const complete = (details) => session.emit(PHONE_PASSKEY_COMPLETED_EVENT, {}, { relyingPartyId: "example.com", ...details });
  function frame(tabId, { origin = "https://accounts.example.com", processId = 7, routingId = 1 } = {}) {
    const value = { origin, processId, routingId, detached: false };
    if (tabId) frames.set(value, { tabId });
    return value;
  }
  function request(details) {
    session.emit(PHONE_PASSKEY_REQUEST_EVENT, {}, details);
  }
  return { session, passkeys, sheets, frame, request, onScreen, owners, host, ask, complete, requested, shown };
}

test("off by default: no listeners, so Electron never configures hybrid", () => {
  const { session, passkeys } = harness();
  assert.equal(session.listenerCount(PHONE_PASSKEY_REQUEST_EVENT), 0);
  assert.equal(passkeys.setEnabled(true), true);
  assert.equal(session.listenerCount(PHONE_PASSKEY_REQUEST_EVENT), 1);
  assert.equal(passkeys.setEnabled(true), true);
  assert.equal(session.listenerCount(PHONE_PASSKEY_REQUEST_EVENT), 1);
  passkeys.setEnabled(false);
  for (const name of [PHONE_PASSKEY_REQUEST_EVENT, PHONE_PASSKEY_UPDATE_EVENT, PHONE_PASSKEY_COMPLETED_EVENT]) {
    assert.equal(session.listenerCount(name), 0);
  }
});

test("shows Chromium's own QR payload over the on-screen tab that asked, and completes", () => {
  const { passkeys, sheets, frame, request, session } = harness();
  passkeys.setEnabled(true);
  const f = frame("tab-1");
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: f });
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].views[0].qrCode, QR);
  assert.equal(sheets[0].views[0].origin, "https://accounts.example.com");
  // What the host can list never carries the QR payload.
  assert.doesNotMatch(JSON.stringify(passkeys.pending()), /FIDO:/);
  assert.deepEqual(passkeys.pending(), [{ tabId: "tab-1", relyingPartyId: "example.com", requestType: "get", state: "waiting" }]);

  // Browser state broadcasts call refresh() often; the sheet is not redrawn.
  passkeys.refresh();
  passkeys.refresh();
  assert.equal(sheets[0].views.length, 1);
  session.emit(PHONE_PASSKEY_UPDATE_EVENT, {}, { frame: f, state: "phone-connected" });
  assert.equal(sheets[0].views.at(-1).state, "phone-connected");
  passkeys.refresh();
  session.emit(PHONE_PASSKEY_UPDATE_EVENT, {}, { frame: f, state: "made-up" });
  assert.equal(sheets[0].views.length, 2);

  // The frame is often gone at completion.
  f.detached = true;
  session.emit(PHONE_PASSKEY_COMPLETED_EVENT, {}, { relyingPartyId: "example.com", frame: null });
  assert.equal(sheets[0].closed, true);
  assert.deepEqual(passkeys.pending(), []);
});

test("ignores anything that is not a real request from a browser tab", () => {
  const { passkeys, sheets, frame, request } = harness();
  passkeys.setEnabled(true);
  const cases = [
    { relyingPartyId: "example.com", requestType: "get", qrCode: "https://evil.example/qr", frame: frame("tab-1") },
    { relyingPartyId: "example.com", requestType: "get", qrCode: "FIDO:/12ab", frame: frame("tab-1") },
    { relyingPartyId: "example.com", requestType: "sign", qrCode: QR, frame: frame("tab-1") },
    { relyingPartyId: "exa mple.com", requestType: "get", qrCode: QR, frame: frame("tab-1") },
    { relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: null },
    { relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame(null) },
    { relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1", { origin: "http://example.com" }) },
    { relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: Object.assign(frame("tab-1"), { detached: true }) },
    { relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1", { routingId: 1.5 }) },
  ];
  for (const details of cases) request(details);
  assert.equal(sheets.length, 0);
  assert.deepEqual(passkeys.pending(), []);
});

test("a background tab waits: no sheet until the person opens it, and it ends with its owner", () => {
  const { passkeys, sheets, frame, request, onScreen, owners } = harness({ onScreen: new Set() });
  passkeys.setEnabled(true);
  request({ relyingPartyId: "example.com", requestType: "create", qrCode: QR, frame: frame("tab-2"), requestId: "r1" });
  assert.equal(sheets.length, 0);
  onScreen.add("tab-2");
  passkeys.refresh();
  assert.equal(sheets.length, 1);
  onScreen.delete("tab-2");
  passkeys.refresh();
  assert.equal(sheets[0].closed, true);
  assert.equal(passkeys.pending().length, 1);
  // Handed to another conversation: the request is cancelled, not followed.
  owners.set("tab-2", "ses-c");
  passkeys.refresh();
  assert.deepEqual(passkeys.pending(), []);
});

test("cancel ends the WebAuthn request when Electron offers cancel(), and closing the tab cancels", () => {
  const { passkeys, sheets, frame, request } = harness();
  passkeys.setEnabled(true);
  let cancelled = 0;
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1"), requestId: "r1", cancel: () => { cancelled += 1; } });
  sheets[0].actions.cancel();
  assert.equal(cancelled, 1);
  assert.equal(sheets[0].closed, true);
  sheets[0].actions.cancel();
  assert.equal(cancelled, 1);

  passkeys.personActed("tab-1");
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1", { routingId: 2 }), requestId: "r2", cancel: () => { cancelled += 1; } });
  passkeys.tabClosed("tab-1");
  assert.equal(cancelled, 2);
  assert.deepEqual(passkeys.pending(), []);

  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1", { routingId: 3 }), requestId: "r3", cancel: () => { cancelled += 1; } });
  passkeys.setEnabled(false);
  assert.equal(cancelled, 3);
});

test("the code follows its page into the browser's own window, still scannable", () => {
  const { passkeys, sheets, frame, request, host } = harness();
  passkeys.setEnabled(true);
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1") });
  host.current = "pop-out";
  passkeys.refresh();
  assert.equal(sheets[0].closed, true);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1].views[0].qrCode, QR);
  assert.equal(passkeys.pending().length, 1);
});

test("without cancel() from Electron, Cancel closes the code and it does not come back", () => {
  const { passkeys, sheets, frame, request, session } = harness();
  passkeys.setEnabled(true);
  const f = frame("tab-1");
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: f });
  sheets[0].actions.cancel();
  passkeys.refresh();
  assert.equal(sheets[0].closed, true);
  assert.equal(sheets.length, 1);
  session.emit(PHONE_PASSKEY_COMPLETED_EVENT, {}, { relyingPartyId: "example.com", frame: f });
  assert.deepEqual(passkeys.pending(), []);
});

test("one code per tab: a new request cancels and replaces the old one", () => {
  const { passkeys, sheets, frame, request } = harness();
  passkeys.setEnabled(true);
  let cancelledA = 0;
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: frame("tab-1"), requestId: "a", cancel: () => { cancelledA += 1; } });
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: `${QR}1`, frame: frame("tab-1", { routingId: 9 }), requestId: "b" });
  assert.equal(sheets[0].closed, true);
  assert.equal(cancelledA, 1);
  assert.equal(sheets[1].views[0].qrCode, `${QR}1`);
  assert.equal(passkeys.pending().length, 1);
});

test("secure origins only", () => {
  assert.equal(isPasskeyOrigin("https://example.com"), true);
  assert.equal(isPasskeyOrigin("http://localhost:3000"), true);
  assert.equal(isPasskeyOrigin("http://app.localhost:3000"), true);
  assert.equal(isPasskeyOrigin("http://localhost.:3000"), true);
  assert.equal(isPasskeyOrigin("http://example.com"), false);
  assert.equal(isPasskeyOrigin("http://localhost.example.com"), false);
  assert.equal(isPasskeyOrigin("http://notlocalhost"), false);
  assert.equal(isPasskeyOrigin("file:///etc"), false);
  assert.equal(isPasskeyOrigin("https://example.com/path"), false);
});

test("a completion ends only its own request, even when two tabs ask for the same site", () => {
  const { passkeys, sheets, onScreen, ask, complete } = harness();
  passkeys.setEnabled(true);
  const first = ask("tab-1");
  onScreen.clear(); onScreen.add("tab-2");
  passkeys.refresh();
  ask("tab-2", { routingId: 2 });

  // Tab 1 closes; its late completion has no frame and must not touch tab 2.
  passkeys.tabClosed("tab-1");
  first.detached = true;
  complete({ frame: null });
  assert.equal(sheets.at(-1).closed, false);
  assert.deepEqual(passkeys.pending().map((item) => item.tabId), ["tab-2"]);
});

test("a completion without a frame ends the request whose frame is gone and leaves the other", () => {
  const { passkeys, onScreen, ask, complete } = harness({ onScreen: new Set(["tab-1", "tab-2"]) });
  passkeys.setEnabled(true);
  ask("tab-1");
  const second = ask("tab-2", { routingId: 2 });
  complete({ frame: null });
  assert.equal(passkeys.pending().length, 2);
  second.detached = true;
  complete({ frame: null });
  assert.deepEqual(passkeys.pending().map((item) => item.tabId), ["tab-1"]);
  assert.equal(onScreen.size, 2);
});

test("asking again before the old completion arrives keeps the new code", () => {
  const { passkeys, sheets, frame, request, complete } = harness();
  passkeys.setEnabled(true);
  const f = frame("tab-1");
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: QR, frame: f });
  request({ relyingPartyId: "example.com", requestType: "get", qrCode: `${QR}2`, frame: f });
  assert.equal(sheets[0].closed, true);
  complete({ frame: f });
  assert.equal(sheets[1].closed, false);
  complete({ frame: f });
  assert.equal(sheets[1].closed, true);
  assert.deepEqual(passkeys.pending(), []);
});

test("a request id is matched exactly when Electron sends one", () => {
  const { passkeys, ask, complete } = harness({ onScreen: new Set(["tab-1", "tab-2"]) });
  passkeys.setEnabled(true);
  ask("tab-1", { details: { requestId: "a" } });
  ask("tab-2", { routingId: 2, details: { requestId: "b" } });
  complete({ requestId: "b" });
  assert.deepEqual(passkeys.pending().map((item) => item.tabId), ["tab-1"]);
  complete({ requestId: "unknown" });
  assert.equal(passkeys.pending().length, 1);
});

test("navigating, crashing or closing one tab ends only that tab's request", () => {
  const { passkeys, sheets, ask } = harness({ onScreen: new Set(["tab-1", "tab-2"]) });
  passkeys.setEnabled(true);
  ask("tab-1");
  ask("tab-2", { routingId: 2 });
  passkeys.documentGone("tab-1");
  assert.equal(sheets[0].closed, true);
  assert.equal(sheets[1].closed, false);
  passkeys.frameNavigated(7, 99);
  assert.equal(sheets[1].closed, false);
  passkeys.frameNavigated(7, 2);
  assert.equal(sheets[1].closed, true);
  ask("tab-1");
  ask("tab-2", { routingId: 2 });
  passkeys.tabClosed("tab-2");
  assert.deepEqual(passkeys.pending().map((item) => item.tabId), ["tab-1"]);
});

test("a draft that becomes a conversation keeps its sign-in", () => {
  const { passkeys, sheets, owners, ask } = harness({ owners: new Map([["tab-1", "draft"]]) });
  passkeys.setEnabled(true);
  ask("tab-1");
  owners.set("tab-1", "ses-new");
  passkeys.ownerRenamed(["tab-1"], "ses-new");
  passkeys.refresh();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].closed, false);
});

test("a shared tab shows its code", () => {
  const { passkeys, sheets, ask } = harness({ owners: new Map([["tab-1", null]]) });
  passkeys.setEnabled(true);
  ask("tab-1");
  passkeys.refresh();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].closed, false);
});

test("after Cancel a page cannot reopen the code until the person acts on it again", () => {
  const { passkeys, sheets, ask } = harness();
  passkeys.setEnabled(true);
  ask("tab-1");
  sheets[0].actions.cancel();
  ask("tab-1", { routingId: 2 });
  assert.equal(sheets.length, 1);
  passkeys.personActed("tab-1");
  ask("tab-1", { routingId: 3 });
  assert.equal(sheets.length, 2);
});

test("a sheet that fails ends its request instead of failing again on every refresh", () => {
  let opened = 0;
  const { passkeys, ask } = harness({ openSheet: () => { opened += 1; throw new Error("no window"); } });
  const logged = console.error;
  console.error = () => {};
  try {
    passkeys.setEnabled(true);
    ask("tab-1");
    passkeys.refresh();
  } finally { console.error = logged; }
  assert.equal(opened, 1);
  assert.deepEqual(passkeys.pending(), []);
});

test("a request that ends while its sheet opens leaves no sheet behind", () => {
  let closed = 0;
  const h = harness({ openSheet: () => { h.passkeys.refresh(); h.passkeys.tabClosed("tab-1"); return { update() {}, close() { closed += 1; } }; } });
  h.passkeys.setEnabled(true);
  h.ask("tab-1");
  assert.equal(closed, 1);
  assert.deepEqual(h.passkeys.pending(), []);
});

test("cancel() that re-enters runs once", () => {
  let cancelled = 0;
  const { passkeys, ask } = harness();
  passkeys.setEnabled(true);
  ask("tab-1", { details: { cancel: () => { cancelled += 1; passkeys.setEnabled(false); } } });
  passkeys.tabClosed("tab-1");
  assert.equal(cancelled, 1);
});

test("where a phone cannot be offered, turning it on does nothing", () => {
  const { passkeys, session } = harness({ isAvailable: () => false });
  assert.equal(passkeys.setEnabled(true), false);
  assert.equal(session.listenerCount(PHONE_PASSKEY_REQUEST_EVENT), 0);
});

test("the host hears once that a page waits and once that the person saw the code", () => {
  const { passkeys, ask, requested, shown, onScreen } = harness({ onScreen: new Set() });
  passkeys.setEnabled(true);
  ask("tab-1");
  assert.deepEqual(requested, ["tab-1"]);
  assert.equal(shown.count, 0);
  for (const visible of [true, false, true]) { if (visible) onScreen.add("tab-1"); else onScreen.clear(); passkeys.refresh(); }
  assert.equal(shown.count, 1);
});

test("a relying party keeps the trailing dot its page has", () => {
  const { passkeys, sheets, frame, request } = harness();
  passkeys.setEnabled(true);
  request({ relyingPartyId: "example.com.", requestType: "get", qrCode: QR, frame: frame("tab-1", { origin: "https://example.com." }) });
  assert.equal(sheets.length, 1);
});

test("random sequences never leave a code over the wrong tab or after its request", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    let state = seed;
    const pick = (n) => { state = (state * 48271) % 2147483647; return state % n; };
    const h = harness({ onScreen: new Set(["tab-1"]) });
    h.passkeys.setEnabled(true);
    /** Live requests as Electron knows them: one per frame, each owed one completion. */
    const live = [];
    let routing = 10;
    for (let step = 0; step < 120; step += 1) {
      const action = pick(7);
      const tabId = `tab-${1 + pick(2)}`;
      if (action <= 1) live.push({ tabId, frame: h.ask(tabId, { routingId: routing++ }) });
      else if (action === 2 && live.length) { const [done] = live.splice(pick(live.length), 1); h.complete({ frame: done.frame }); }
      else if (action === 3 && live.length) { const [done] = live.splice(pick(live.length), 1); done.frame.detached = true; h.complete({ frame: null }); }
      else if (action === 4) { h.onScreen.clear(); h.onScreen.add(tabId); }
      else if (action === 5) h.host.current = `window-${pick(2)}`;
      else if (action === 6) h.passkeys.tabClosed(tabId);
      h.passkeys.refresh();
      const open = h.sheets.filter((sheet) => !sheet.closed);
      const pending = h.passkeys.pending();
      const expected = pending.filter((item) => h.onScreen.has(item.tabId)).length;
      assert.equal(open.length, expected, `seed ${seed} step ${step}`);
      assert.ok(pending.length <= 2);
      for (const item of pending) assert.ok(live.some((request) => request.tabId === item.tabId), `seed ${seed} step ${step}: code outlived its request`);
    }
  }
});

function fakeWindows() {
  const windows = [];
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      Object.assign(this, { options, destroyed: false, shown: 0, closes: 0, loads: [] });
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        session: { protocol: { isProtocolHandled: () => this.handler !== undefined, handle: (_scheme, handler) => { this.handler = handler; } } },
      });
      windows.push(this);
    }
    isDestroyed() { return this.destroyed; }
    show() { this.shown += 1; }
    close() { this.closes += 1; this.destroyed = true; this.emit("closed"); }
    loadURL(url) { this.loads.push(url); return new Promise((resolve, reject) => { this.failLoad = () => reject(new Error("load")); this.loaded = resolve; }); }
  }
  return { FakeWindow, windows };
}

const VIEW = { relyingPartyId: "example.com", requestType: "get", origin: "https://example.com", topOrigin: null, qrCode: QR, state: "waiting" };

function openFakeSheet() {
  const { FakeWindow, windows } = fakeWindows();
  const parent = Object.assign(new EventEmitter(), { destroyed: false, isDestroyed() { return this.destroyed; } });
  const calls = { cancel: 0, failed: 0 };
  const controller = openPhonePasskeySheet(FakeWindow, parent, VIEW, { cancel: () => { calls.cancel += 1; }, failed: () => { calls.failed += 1; } });
  return { controller, sheet: windows[0], parent, calls };
}

test("the code is never in the sheet's address, title or options", async () => {
  const { controller, sheet } = openFakeSheet();
  assert.equal(sheet.loads.length, 1);
  assert.match(sheet.loads[0], /^openwork-passkey:sheet-\d+$/);
  assert.doesNotMatch(JSON.stringify(sheet.options), /FIDO|svg/i);
  const { webPreferences } = sheet.options;
  assert.equal(webPreferences.devTools, false);
  assert.equal(webPreferences.javascript, false);
  assert.match(await (await sheet.handler({ url: sheet.loads[0] })).text(), /<svg/);
  controller.close();
  assert.equal(sheet.handler({ url: sheet.loads[0] }).status, 404);
});

test("closing by the owner closes the window once and is not a cancel", () => {
  const { controller, sheet, parent, calls } = openFakeSheet();
  controller.close();
  controller.close();
  assert.equal(sheet.closes, 1);
  assert.deepEqual(calls, { cancel: 0, failed: 0 });
  assert.equal(parent.listenerCount("closed"), 0);
  sheet.emit("ready-to-show");
  assert.equal(sheet.shown, 0);
});

test("the sheet fails once when its window, page or load is lost", async () => {
  const lost = [
    ({ parent }) => { parent.destroyed = true; parent.emit("closed"); },
    ({ sheet }) => sheet.webContents.emit("render-process-gone"),
    ({ sheet }) => sheet.failLoad(),
  ];
  for (const lose of lost) {
    const opened = openFakeSheet();
    lose(opened);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(opened.calls, { cancel: 0, failed: 1 });
    assert.equal(opened.sheet.destroyed, true);
    opened.sheet.emit("ready-to-show");
    assert.equal(opened.sheet.shown, 0);
  }
});

test("a redraw that replaces an unfinished load is not a failure", async () => {
  const { controller, sheet, calls } = openFakeSheet();
  const failFirst = sheet.failLoad;
  controller.update({ ...VIEW, state: "phone-connected" });
  failFirst();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, { cancel: 0, failed: 0 });
  assert.equal(sheet.destroyed, false);
});

test("sheet renders a script-free page with the QR, who asked, and the state", () => {
  const html = renderPhonePasskeySheetHtml({ relyingPartyId: "example.com", requestType: "get", origin: "https://login.partner.test", qrCode: QR, state: "waiting" });
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /<svg/);
  assert.match(html, /Sign in to example\.com with your phone/);
  assert.match(html, /Requested by https:\/\/login\.partner\.test/);
  assert.match(html, /openwork-passkey:cancel/);
  const own = renderPhonePasskeySheetHtml({ relyingPartyId: "example.com", requestType: "create", origin: "https://www.example.com", qrCode: QR, state: "bluetooth-off" });
  assert.match(own, /Requested by https:\/\/www\.example\.com</);
  assert.match(own, /class="code dim"/);
  assert.match(own, /aria-label="QR code for saving a passkey on your phone"/);
  const same = renderPhonePasskeySheetHtml(VIEW);
  assert.doesNotMatch(same, /Requested by|Inside a page/);
  assert.match(same, /class="code"/);
  const disguised = `accounts.example.com.${"a".repeat(60)}.attacker.test`;
  const long = renderPhonePasskeySheetHtml({ ...VIEW, relyingPartyId: disguised, origin: `https://login.${disguised}` });
  assert.match(long, /Sign in to …a+\.attacker\.test with your phone/);
  assert.match(long, /Requested by https:\/\/…a+\.attacker\.test</);
  assert.doesNotMatch(long, /accounts\.example\.com/);
  const embedded = renderPhonePasskeySheetHtml({ ...VIEW, topOrigin: "https://portal.example.net" });
  assert.match(embedded, /Inside a page from https:\/\/portal\.example\.net/);
  assert.match(renderPhonePasskeySheetHtml({ ...VIEW, origin: "https://example.com:8443" }), /Requested by https:\/\/example\.com:8443/);
  assert.match(own, /Save a passkey for example\.com on your phone/);
  assert.match(own, /Bluetooth is off/);
  assert.equal(phonePasskeyStateLine("bluetooth-permission-denied").text, "OpenWork can't use Bluetooth");
  const hostile = renderPhonePasskeySheetHtml({ relyingPartyId: "<b>x</b>", requestType: "get", origin: "https://a.test", qrCode: QR, state: "waiting" });
  assert.doesNotMatch(hostile, /<b>x<\/b>/);
});
