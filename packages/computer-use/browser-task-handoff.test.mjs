import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { setImmediate } from "node:timers/promises";
import { createPage } from "./browser-page-stand-in.mjs";
import { createBrowserTaskHost } from "./browser-task.mjs";

function scenario(stopAt) {
  const page = createPage([]);
  page.input("Subject", "text");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const effects = [];
  const contents = {
    isDestroyed: () => false, isLoading: () => false, getTitle: () => page.title, getURL: () => page.url,
    async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
      const value = structuredClone(await vm.runInContext(code, page.context));
      if (code.includes("function " + stopAt + "(")) {
        entered.resolve();
        await release.promise;
      }
      return value;
    },
    async insertText(value) { effects.push(value); },
    async captureObservation() { effects.push("screenshot"); return Buffer.from("image"); },
    stop() {},
  };
  const tab = { tabId: "one", webMcpRevision: 1, webMcpToolCount: 0, view: { webContents: contents } };
  const host = createBrowserTaskHost({
    getTab: () => tab, tabsFor: () => [tab], ownerOf: () => "chat", activeFor: () => tab.tabId,
    isVisible: () => true, allowed: async () => true, enabled: () => true, changed() {},
    siteTools: async () => ({ ok: true, tools: [] }), runSiteTool: async () => ({ ok: true }),
  });
  const request = (operation, args) => host.request({ sessionId: "chat", operation, args });
  return { host, request, effects, entered: entered.promise, release: release.resolve };
}

for (const phase of ["observePage", "applyFormAction"]) {
  test("private entry cancels queued " + (phase === "observePage" ? "capture" : "typing"), { timeout: 3000 }, async () => {
    const { host, request, effects, entered, release } = scenario(phase);
    async function dispatch() {
      if (phase === "observePage") return request("observe", { includeImage: true });
      const view = await request("observe", { mode: "interactive" });
      return request("act", { observationId: view.observationId, action: { type: "fill", ref: view.elements[0].ref, text: "pending" } });
    }
    const work = dispatch();
    await Promise.race([entered, work.then(receipt => assert.fail(JSON.stringify(receipt)))]);
    assert.equal((await request("handoff", { tabId: "one" })).ok, true);
    const handle = host.handoffFor("one");
    assert.equal((await work).ok, false);
    host.invalidate("one");
    assert.equal(host.resume("one"), false, "new agent turn cannot take control");
    assert.equal((await request("observe")).code, "paused");
    assert.deepEqual((await request("tabs")).tabs, [{ tabId: "one", status: "paused" }]);
    assert.equal(host.resume("one", handle), true);
    release();
    await setImmediate();
    assert.deepEqual(effects, [], "even resuming before the pending operation returns cannot revive it");
    host.handoff("one");
    assert.equal(host.resume("one", handle), false, "stale hand-back");
    assert.equal(host.resume("one", host.handoffFor("one")), true);
    assert.equal((await request("observe")).ok, true);
  });
}
