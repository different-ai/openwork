import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { app, BrowserWindow, ipcMain, nativeImage, session } from "electron";
import { DRAFT_OWNER_KEY } from "@openwork/browser-tabs";
import { createBrowserPanel } from "../../electron/browser-panel.mjs";

app.setPath("userData", process.env.OPENWORK_BROWSER_TEST_PROFILE);

async function run() {
  await app.whenReady();
  if (process.platform === "darwin") app.dock.hide();
  const loading = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let referenceLoads = 0;
  let offline = false;
  const server = createServer(async (request, response) => {
    if (request.url === "/slow") {
      loading.resolve();
      await finish.promise;
    }
    response.setHeader("Content-Type", "text/html");
    if (request.url.startsWith("/read/")) {
      referenceLoads++;
      if (offline) return response.destroy();
      response.end('<!doctype html><title>Reference</title><p>Reference page</p>');
      return;
    }
    if (request.url === "/marks") {
      response.end('<!doctype html><style>body{margin:0;background:#fff}i{position:absolute;left:420px;top:300px;width:60px;height:40px;background:#f00}</style><i onclick="document.title = [event.clientX, event.clientY]"></i>');
      return;
    }
    response.end('<!doctype html><label>Name<input></label><button onclick="this.textContent=document.querySelector(\'input\').value">Submit</button>');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  const host = new BrowserWindow({ show: false, webPreferences: { preload: path.join(import.meta.dirname, "browser-concurrency-host.cjs") } });
  let websiteRules = [{ action: "webfetch", resource: "*", effect: "deny", source: "Everyone" }];
  const panel = createBrowserPanel({ getWindow: () => host, idleDelayMs: 150, memoryDelayMs: 250, readWebsiteRules: async () => websiteRules });
  panel.registerIpc(ipcMain);
  await host.loadURL("about:blank");
  const ui = (expression) => host.webContents.executeJavaScript(`window.browser.${expression}`);
  const task = async (sessionId, operation, args = {}) => {
    const result = await panel.browserTask({ sessionId, operation, args });
    assert.equal(result.ok, true, `${sessionId} ${operation} failed: ${result.code}`);
    return result;
  };
  const capture = async (sessionId, tabId, label, viewport = { width: 540, height: 400 }) => {
    const started = performance.now();
    let timer;
    try {
      const observation = await Promise.race([
        task(sessionId, "observe", { tabId, includeImage: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Screenshot stalled: ${label}`)), 3000);
        }),
      ]);
      console.log(`${label} in ${Math.round(performance.now() - started)} ms`);
      assert.equal(observation.tabId, tabId);
      assert.ok(observation.image.data.length);
      assert.deepEqual(observation.viewport, viewport);
      return observation;
    } finally {
      clearTimeout(timer);
    }
  };
  const submit = (sessionId, page) => task(sessionId, "act", {
    observationId: page.observationId,
    actions: [
      { type: "fill", ref: page.elements.find(item => item.role === "textbox").ref, text: sessionId },
      { type: "click", ref: page.elements.find(item => item.role === "button").ref },
    ],
  });

  if (process.env.OPENWORK_BROWSER_SCENARIO === "scaled-screenshots") {
    websiteRules = [];
    assert.equal(await ui("refreshWebsiteRules()"), true);
    await ui('selectSession("alpha")');
    await ui('show("alpha")');
    const opened = await task("alpha", "open", { url: url + "marks" });
    const page = host.contentView.children[0].webContents;
    const commands = [];
    const send = page.debugger.sendCommand;
    page.debugger.sendCommand = (method, ...rest) => { commands.push(method); return send.call(page.debugger, method, ...rest); };
    const full = () => commands.splice(0).includes("Page.captureScreenshot");
    const look = async (label) => {
      const { image, observationId } = await capture("alpha", opened.tabId, label);
      const picture = nativeImage.createFromBuffer(Buffer.from(image.data, "base64"));
      const { width, height } = picture.getSize();
      assert.deepEqual([width, height], [540, 400], label);
      const pixels = picture.toBitmap();
      const red = (x, y) => { const at = (y * width + x) * 4; return pixels[at + 2] > 200 && pixels[at + 1] < 60 && pixels[at] < 60; };
      assert.deepEqual([[450, 320], [424, 304], [476, 336], [412, 320], [488, 320], [450, 290], [450, 350]].map(([x, y]) => red(x, y)),
        [true, true, true, false, false, false, false], `${label}: the mark is where the page has it`);
      return observationId;
    };
    await look("page at its own size");
    assert.equal(full(), true, "an unscaled page is asked for in full");
    await ui("resize(432)");
    await delay(200);
    await look("page drawn at 80%");
    assert.equal(full(), false, "a scaled page on screen is copied as drawn");
    await task("alpha", "act", { observationId: await look("page drawn at 80% again"), actions: [{ type: "click", x: 455, y: 325 }] });
    assert.equal(full(), false);
    assert.equal(page.getTitle(), "455,325", "a click placed from the screenshot lands there");
    await ui("resize(150)");
    await delay(200);
    await look("page drawn too small to read");
    assert.equal(full(), true, "a page drawn too small is asked for in full");
    const hold = page.capturePage;
    page.capturePage = () => new Promise(() => {});
    await ui("resize(432)");
    await delay(200);
    await look("page that stopped drawing");
    assert.equal(full(), true, "a page that is not drawing is asked for in full");
    page.capturePage = hold;
    await ui("hide()");
    await look("page off screen");
    assert.equal(full(), true, "a page off screen is asked for in full");
    await ui('closeSession("alpha")');
    panel.destroy();
    server.close();
    console.log("Scaled screenshots stayed still");
    return;
  }

  if (process.env.OPENWORK_BROWSER_SCENARIO === "phone-passkeys") {
    websiteRules = [];
    assert.equal(await ui("refreshWebsiteRules()"), true);
    // Nothing goes on screen: the sheet is made and drawn, never shown, and the
    // host says it is visible unless a step says otherwise.
    BrowserWindow.prototype.show = () => {};
    let minimized = false;
    panel.registerWindowShortcuts(host);
    host.isVisible = () => true;
    host.isMinimized = () => minimized;
    const browserSession = session.fromPartition("persist:openwork-browser");
    const qrCode = `FIDO:/${"0123456789".repeat(17)}`;
    const contents = () => host.contentView.children[0].webContents;
    const frame = () => contents().mainFrame;
    const ask = (from = frame()) => browserSession.emit("webauthn-hybrid-request", {}, { relyingPartyId: "localhost", requestType: "get", qrCode, frame: from });
    const codes = async (expected, label) => {
      await delay(150);
      assert.equal(BrowserWindow.getAllWindows().filter((item) => item !== host && item.getParentWindow() === host).length, expected, label);
    };
    await ui(`selectSession(${JSON.stringify(DRAFT_OWNER_KEY)})`);
    await ui(`show(${JSON.stringify(DRAFT_OWNER_KEY)})`);
    await ui(`createTab(${JSON.stringify(url)}, ${JSON.stringify(DRAFT_OWNER_KEY)})`);
    await delay(300);

    ask();
    await codes(0, "off: no code");
    assert.equal(await ui("phonePasskeys(true)"), true);
    ask();
    await codes(1, "on: one code");
    await ui('claimDraft("chat")');
    await codes(1, "a draft that becomes a conversation keeps its code");
    await ui("hide()");
    await codes(0, "hidden panel: no code");
    await ui('show("chat")');
    await codes(1, "shown panel: the code is back");
    minimized = true;
    host.emit("minimize");
    await codes(0, "minimized window: no code");
    minimized = false;
    host.emit("restore");
    await codes(1, "restored window: the code is back");
    await ui('selectSession("other")');
    await codes(0, "another conversation: no code");
    await ui('selectSession("chat")');
    await ui('show("chat")');
    await codes(1, "back in the conversation: the code is back");
    browserSession.emit("webauthn-hybrid-request-completed", {}, { relyingPartyId: "localhost", frame: frame() });
    await codes(0, "completed: no code");

    ask();
    await codes(1, "asked again");
    await contents().loadURL(`${url}next`);
    await codes(0, "navigated: no code");
    ask();
    await codes(1, "the new page can ask");
    contents().forcefullyCrashRenderer();
    await codes(0, "crashed: no code");
    await contents().loadURL(url);

    const page = await task("chat", "observe", {});
    ask();
    await codes(1, "the person sees the code while an agent works");
    const stopped = await panel.browserTask({ sessionId: "chat", operation: "observe", args: { tabId: page.tabId } });
    assert.equal(stopped.code, "paused", "the agent waits for the person");
    assert.doesNotMatch(JSON.stringify([stopped, await ui("state()")]), /FIDO/);
    assert.equal(await ui("phonePasskeys(false)"), false);
    await codes(0, "turned off: no code");
    console.log("Phone passkey code followed its tab.");
    server.close();
    app.exit(0);
    return;
  }

  if (["memory", "recovery"].includes(process.env.OPENWORK_BROWSER_SCENARIO)) {
    const denyRules = websiteRules;
    websiteRules = [];
    assert.equal(await ui("refreshWebsiteRules()"), true);
    const waitForLiveCount = async (expected) => {
      const deadline = performance.now() + 3000;
      while (panel.liveTabCount() !== expected && performance.now() < deadline) await delay(50);
      assert.equal(panel.liveTabCount(), expected);
    };
    await ui('selectSession("lookup")');
    await ui('show("lookup")');
    const reference = await task("lookup", "open", { url: url + "read/one" });
    if (process.env.OPENWORK_BROWSER_SCENARIO === "recovery") {
      const tabId = reference.tabId;
      await ui('endTurn("lookup")');
      await ui("hide()");
      await waitForLiveCount(0);
      offline = true;
      const failed = await panel.browserTask({ sessionId: "lookup", operation: "observe", args: { tabId } });
      assert.equal(failed.ok, false);
      assert.equal(panel.liveTabCount(), 0);
      const tabs = (await task("lookup", "tabs")).tabs;
      assert.deepEqual(tabs.map(tab => [tab.tabId, tab.status]), [[tabId, "suspended"]]);
      offline = false;
      const retried = await task("lookup", "open", { url: url + "read/one" });
      assert.equal(retried.tabId, tabId);
      await ui('endTurn("lookup")');
      await waitForLiveCount(0);
      const before = referenceLoads;
      websiteRules = denyRules;
      assert.equal(await ui("refreshWebsiteRules()"), true);
      const args = { tabId, url: url + "next" };
      const denied = await panel.browserTask({ sessionId: "lookup", operation: "navigate", args });
      assert.equal(denied.code, "website_blocked");
      assert.equal(panel.liveTabCount(), 0);
      websiteRules = [];
      assert.equal(await ui("refreshWebsiteRules()"), true);
      const moved = await task("lookup", "navigate", args);
      assert.equal(moved.tabId, tabId);
      assert.equal(moved.url, args.url);
      assert.equal(referenceLoads, before, "navigation must not reload the previous site");
      await ui('closeSession("lookup")');
      const other = await task("handoff", "open", { url: url + "read/two" });
      await ui('endTurn("handoff")');
      await waitForLiveCount(0);
      const handed = await task("handoff", "handoff", { tabId: other.tabId });
      assert.equal(handed.status, "paused");
      assert.deepEqual((await task("handoff", "tabs")).tabs, [{ tabId: other.tabId, status: "paused" }]);
      await delay(450);
      assert.equal(panel.liveTabCount(), 1);
      await ui('closeSession("handoff")');
      panel.destroy();
      server.close();
      process.stdout.write("Sleeping tabs recovered\n");
      return;
    }
    const original = host.contentView.children[0].webContents;
    await ui('endTurn("lookup")');
    await delay(450);
    assert.equal(original.isDestroyed(), false, "visible reference pages stay live");
    await ui("hide()");
    await waitForLiveCount(0);
    assert.equal(original.isDestroyed(), true, "completed idle lookup must release its native page");
    assert.equal(panel.liveTabCount(), 0);
    const sleeping = (await task("lookup", "tabs")).tabs;
    assert.equal(sleeping.length, 1);
    assert.equal(sleeping[0].tabId, reference.tabId);
    assert.equal(sleeping[0].status, "suspended");
    const foreign = await panel.browserTask({ sessionId: "other", operation: "observe", args: { tabId: reference.tabId } });
    assert.equal(foreign.ok, false);
    websiteRules = denyRules;
    assert.equal(await ui("refreshWebsiteRules()"), true);
    const denied = await panel.browserTask({ sessionId: "lookup", operation: "observe", args: { tabId: reference.tabId } });
    assert.equal(denied.code, "website_blocked");
    websiteRules = [];
    assert.equal(await ui("refreshWebsiteRules()"), true);
    assert.equal(referenceLoads, 1);
    assert.equal(panel.liveTabCount(), 0);
    await ui('show("lookup")');
    await capture("lookup", reference.tabId, "return to sleeping page");
    assert.equal(referenceLoads, 2);
    const restored = host.contentView.children[0].webContents;
    assert.equal(restored.getURL(), url + "read/one");
    assert.equal((await ui("state()")).activeTabId, reference.tabId);

    await ui('endTurn("lookup")');
    await ui("hide()");
    await waitForLiveCount(0);
    assert.equal(restored.isDestroyed(), true);
    await capture("lookup", reference.tabId, "agent resumes a sleeping page", { width: 1280, height: 800 });
    assert.equal(panel.liveTabCount(), 1);
    assert.equal(referenceLoads, 3);
    await ui('endTurn("lookup")');
    await waitForLiveCount(0);
    const again = await task("lookup", "open", { url: url + "read/one" });
    assert.equal(again.tabId, reference.tabId);
    assert.equal(referenceLoads, 4);
    await ui('closeSession("lookup")');

    await ui('selectSession("guarded")');
    await ui('show("guarded")');
    const form = await task("guarded", "open", { url: url + "form" });
    await ui('endTurn("guarded")');
    await ui(`createTab("${url}read/manual", "guarded")`);
    const manual = host.contentView.children[0].webContents;
    while (manual.getURL() !== url + "read/manual") await once(manual, "did-navigate");
    const guarded = await task("guarded", "open", { url: url + "read/task" });
    await ui("hide()");
    await delay(650);
    assert.equal(panel.liveTabCount(), 3, "forms, personal tabs and unfinished tasks stay live");
    await ui('endTurn("guarded")');
    await ui('show("guarded")');
    await delay(450);
    assert.equal((await ui("state()")).activeTabId, guarded.tabId);
    assert.equal(panel.liveTabCount(), 3, "showing the tab cancels pending suspension");
    await ui("hide()");
    await waitForLiveCount(2);
    assert.equal(manual.isDestroyed(), false);
    await ui(`selectTab("${form.tabId}")`);
    await ui('show("guarded")');
    assert.equal(host.contentView.children[0].webContents.getURL(), url + "form");
    await ui('closeSession("guarded")');
    panel.destroy();
    server.close();
    process.stdout.write("Browser memory saver released and restored idle tabs\n");
    return;
  }

  await ui('selectSession("alpha")');
  await ui('show("alpha")');
  assert.equal(await ui("refreshWebsiteRules()"), true);
  const blocked = await panel.browserTask({ sessionId: "alpha", operation: "open", args: { url } });
  assert.equal(blocked.code, "website_blocked");
  websiteRules = [];
  assert.equal(await ui("refreshWebsiteRules()"), true);
  const a = await task("alpha", "open", { url });
  const view = host.contentView.children[0];
  const firstPage = view.webContents;
  const setVisible = view.setVisible;
  let visibilityWrites = 0;
  view.setVisible = function (visible) {
    visibilityWrites++;
    return setVisible.call(this, visible);
  };
  try {
    for (const width of [510, 420, 540]) {
      assert.equal(await ui(`resize(${width})`), true);
      assert.equal(host.contentView.children[0], view);
      assert.equal(view.getBounds().width, width);
      assert.equal(view.getVisible(), true);
    }
    assert.equal(visibilityWrites, 0);
  } finally {
    view.setVisible = setVisible;
  }
  const first = await capture("alpha", a.tabId, "first conversation");
  await ui("hide()");
  await ui('selectSession("beta")');
  await ui('show("beta")');
  const b = await task("beta", "open", { url });
  assert.notEqual(a.tabId, b.tabId);
  const secondPage = host.contentView.children[0].webContents;
  const second = await capture("beta", b.tabId, "second conversation");
  await Promise.all([submit("alpha", first), submit("beta", second)]);
  const forbidden = await panel.browserTask({ sessionId: "beta", operation: "observe", args: { tabId: a.tabId } });
  assert.equal(forbidden.code, "wrong_conversation");

  // Selection arrives before the new panel has bounds. It may stay collapsed.
  await ui("hide()");
  await ui('selectSession("alpha")');
  const [alpha, beta] = await Promise.all([
    capture("alpha", a.tabId, "return with the panel collapsed"),
    capture("beta", b.tabId, "background conversation"),
  ]);
  assert.ok(alpha.elements.some(item => item.role === "button" && item.name === "alpha"));
  assert.ok(beta.elements.some(item => item.role === "button" && item.name === "beta"));
  const hidden = await ui("state()");
  assert.equal(hidden.backgroundWindowCount, 1);
  assert.equal(hidden.backgroundWindowVisible, false);
  assert.ok(hidden.nativeViews.every(view => !view.attached && !view.poppedOut));

  await ui('show("alpha")');
  // Park an idle page while a different conversation has a capture in flight.
  assert.equal(firstPage.getBackgroundThrottling(), false);
  const read = firstPage.executeJavaScriptInIsolatedWorld;
  firstPage.executeJavaScriptInIsolatedWorld = async (...args) => {
    firstPage.executeJavaScriptInIsolatedWorld = read;
    await ui("hide()");
    await delay(350);
    assert.equal(firstPage.getBackgroundThrottling(), false);
    assert.equal(secondPage.getBackgroundThrottling(), true);
    assert.equal(await secondPage.executeJavaScript("document.hidden"), true);
    return read.apply(firstPage, args);
  };
  await capture("alpha", a.tabId, "active while another hidden tab idles");
  assert.equal(firstPage.executeJavaScriptInIsolatedWorld, read);
  const resumed = await capture("beta", b.tabId, "resumed after idle");
  assert.equal(secondPage.getBackgroundThrottling(), false);
  assert.ok(resumed.elements.some(item => item.role === "button" && item.name === "beta"));
  await delay(350);
  assert.equal(firstPage.getBackgroundThrottling(), true);
  await ui('show("alpha")');
  assert.equal(firstPage.getBackgroundThrottling(), false);
  assert.equal(secondPage.getBackgroundThrottling(), true);
  // Direct browser control also needs a painting page between commands.
  await ui(`restore(${JSON.stringify(b.tabId)}, "beta")`);
  await delay(350);
  assert.equal(secondPage.getBackgroundThrottling(), false);
  await ui(`release(${JSON.stringify(b.tabId)}, "beta")`);
  await delay(350);
  assert.equal(secondPage.getBackgroundThrottling(), true);
  await capture("beta", b.tabId, "wake after releasing direct browser control");
  assert.equal(secondPage.getBackgroundThrottling(), false);

  const extra = await task("alpha", "open", { url: url + "other", disposition: "new" });
  await capture("alpha", a.tabId, "another tab selected");
  const shown = await ui("state()");
  assert.equal(shown.activeTabId, extra.tabId);
  assert.deepEqual(shown.nativeViews.filter(view => view.attached).map(view => view.tabId), [extra.tabId]);

  const opening = task("alpha", "open", { url: url + "slow", disposition: "new" });
  await loading.promise;
  await ui('selectSession("beta")');
  await ui('show("beta")');
  const switching = await ui("state()");
  await ui('endTurn("alpha")');
  finish.resolve();
  const slow = await opening;
  assert.deepEqual(switching.nativeViews.filter(view => view.attached).map(view => view.tabId), [b.tabId]);
  assert.equal(slow.visible, false);
  const loaded = await ui("state()");
  assert.equal(loaded.activeTabId, b.tabId);
  assert.equal(loaded.tabs.find(tab => tab.id === slow.tabId).agentViewport, null);
  const background = await task("alpha", "observe", { tabId: slow.tabId, includeImage: true });
  assert.ok(background.image.data.length);

  await ui('closeSession("alpha")');
  await capture("beta", b.tabId, "last conversation restored");
  assert.equal((await ui("state()")).backgroundWindowCount, 0);
  await ui("hide()");
  await capture("beta", b.tabId, "panel hidden without switching");
  await ui('endTurn("beta")');
  assert.equal((await ui("state()")).backgroundWindowCount, 0);

  // A person's page size survives the turn without keeping an idle page painting.
  await ui('show("beta")');
  const page = host.contentView.children[0].webContents;
  assert.equal(await ui(`size(${JSON.stringify(b.tabId)}, "tablet")`), true);
  await ui("hide()");
  assert.equal((await ui("state()")).backgroundWindowCount, 0);
  const tablet = await task("beta", "observe", { tabId: b.tabId, includeImage: true });
  assert.deepEqual(tablet.viewport, { width: 820, height: 1180 });
  assert.ok(tablet.image.data.length);
  assert.equal((await ui("state()")).backgroundWindowCount, 1);
  await ui('endTurn("beta")');
  const idle = await ui("state()");
  assert.equal(idle.backgroundWindowCount, 0);
  assert.equal(idle.tabs[0].agentViewport.key, "tablet");

  // Deliver the turn boundary between the real DOM read and the native screenshot.
  // This ordering is hard to hit reliably by racing two timers.
  const captureAcrossTurn = async (restart) => {
    const read = page.executeJavaScriptInIsolatedWorld;
    page.executeJavaScriptInIsolatedWorld = async (...args) => {
      page.executeJavaScriptInIsolatedWorld = read;
      const result = await read.apply(page, args);
      await ui('endTurn("beta")');
      const competing = await panel.browserTask({ sessionId: "beta", operation: "observe", args: { tabId: b.tabId } });
      assert.equal(competing.code, "busy");
      assert.equal((await ui("state()")).backgroundWindowCount, 1);
      if (restart) await ui('startTurn("beta")');
      return result;
    };
    await capture("beta", b.tabId, restart ? "new turn during capture" : "turn ends during capture", tablet.viewport);
    assert.equal(page.executeJavaScriptInIsolatedWorld, read);
  };
  await captureAcrossTurn(false);
  const finished = await ui("state()");
  assert.equal(finished.backgroundWindowCount, 0);
  assert.equal(finished.tabs[0].agentViewport.key, "tablet");
  await captureAcrossTurn(true);
  assert.equal((await ui("state()")).backgroundWindowCount, 1);
  await ui('endTurn("beta")');
  assert.equal((await ui("state()")).backgroundWindowCount, 0);
  await ui('closeSession("beta")');
  assert.deepEqual((await ui("state()")).tabs, []);

  // Returning from the agent's phone layout must leave the filled document intact.
  for (const sessionId of ["handoff", "endTurn"]) {
    await ui(`selectSession("${sessionId}")`);
    await ui(`show("${sessionId}")`);
    const { tabId } = await task(sessionId, "open", { url });
    await task(sessionId, "navigate", { tabId, url: url + "draft", pageSize: "phone" });
    const form = host.contentView.children[0].webContents;
    const observation = await task(sessionId, "observe", { tabId });
    const ref = observation.elements.find(item => item.role === "textbox").ref;
    await task(sessionId, "act", {
      observationId: observation.observationId,
      actions: [{ type: "fill", ref, text: "Ready for review" }],
    });
    const readDraft = () => form.executeJavaScript("({ timeOrigin: performance.timeOrigin, value: document.querySelector('input')?.value })");
    const draft = await readDraft();
    assert.equal(draft.value, "Ready for review");
    assert.equal((await ui("state()")).tabs[0].agentViewport.key, "phone");

    let navigated = false;
    form.once("did-start-navigation", () => { navigated = true; });
    if (sessionId === "handoff") assert.equal((await task(sessionId, "handoff", { tabId })).status, "paused");
    else assert.equal(await ui(`endTurn("${sessionId}")`), true);
    const returned = await ui("state()");
    assert.equal(returned.tabs[0].agentViewport, null, sessionId);
    assert.equal(returned.nativeViews[0].visible, true, sessionId);
    assert.equal(returned.nativeViews[0].bounds.width, 540, sessionId);
    assert.deepEqual(await readDraft(), draft, sessionId);
    assert.equal(navigated, false, sessionId);
    await ui(`closeSession("${sessionId}")`);
  }

  // Each conversation visits a sequence of distinct pages on the same site.
  await Promise.all(["left", "right"].map(async (sessionId) => {
    const first = await task(sessionId, "open", { url });
    for (let i = 0; i < 8; i++) {
      const next = await task(sessionId, "open", { url: url + i });
      assert.equal(next.url, url + i);
      assert.equal(next.tabId, first.tabId);
    }
    assert.equal((await task(sessionId, "tabs")).tabs.length, 1);
  }));
  assert.equal((await ui("state()")).nativeViews.length, 2);

  await ui('endTurn("left")');
  const working = await task("left", "open", { url: url + "later" });
  assert.equal((await task("left", "tabs")).tabs.length, 2);
  await ui('selectSession("left")');
  await ui('show("left")');
  const person = await ui(`createTab("${url}manual", "left")`);
  const temporary = (name) => task("left", "open", { url: url + name, disposition: "temporary" });
  const manual = host.contentView.children[0].webContents;
  while (manual.getURL() !== url + "manual") await once(manual, "did-navigate");
  assert.equal(manual.getURL(), url + "manual");
  const scratch = await temporary("manual");
  assert.notEqual(scratch.tabId, person.tabId);
  assert.equal((await temporary("next")).tabId, scratch.tabId);
  const close = (sessionId, tabId) => panel.browserTask({ sessionId, operation: "close", args: { tabId } });
  assert.equal((await close("right", scratch.tabId)).code, "wrong_conversation");
  assert.equal((await close("left", person.tabId)).code, "not_temporary");
  assert.equal((await close("left", working.tabId)).code, "not_temporary");
  assert.equal((await close("left", scratch.tabId)).closed, true);
  assert.equal((await task("left", "tabs")).tabs.length, 3);

  const lookup = await temporary("finish");
  const contents = host.contentView.children[0].webContents;
  assert.equal(contents.getURL(), url + "finish");
  await ui('endTurn("left")');
  assert.ok(contents.isDestroyed());
  const remaining = (await task("left", "tabs")).tabs.map(tab => tab.tabId);
  assert.ok(!remaining.includes(lookup.tabId));
  assert.ok(remaining.includes(person.tabId) && remaining.includes(working.tabId));

  const login = await temporary("login");
  await task("left", "handoff", { tabId: login.tabId });
  await ui('endTurn("left")');
  assert.ok((await task("left", "tabs")).tabs.some(tab => tab.tabId === login.tabId));
  await ui('closeSession("left")');
  await ui('closeSession("right")');
  panel.destroy();
  server.close();
  console.log(`Browser sessions stayed independent in Electron ${process.versions.electron}`);
}

run().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
