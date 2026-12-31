import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserTabUpdates } from "../electron/browser-tab-updates.mjs";

test("a burst from one page rereads only that page and publishes once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  let publications = 0;
  let title = "Original";
  const tabs = Array.from({ length: 30 }, (_, index) => ({
    getURL: () => String(index),
    getTitle: () => { reads++; return index === 2 ? title : String(index); },
    isLoading: () => false,
    canGoBack: () => true,
    canGoForward: () => false,
  }));
  let last;
  const updates = createBrowserTabUpdates(() => {
    publications++;
    last = tabs.map((tab) => updates.read(tab));
  });
  updates.flush();
  assert.equal(reads, 30);
  for (let i = 0; i < 40; i++) {
    title = String(i);
    updates.schedule(tabs[2]);
  }
  t.mock.timers.tick(17);
  assert.equal(publications, 2);
  assert.equal(reads, 31);
  assert.equal(last[2].title, "39");
  updates.schedule(tabs[1]);
  updates.schedule(tabs[2]);
  updates.flush();
  t.mock.timers.tick(20);
  assert.equal(publications, 3);
  assert.equal(reads, 33);
  title = "New";
  assert.equal(updates.read(tabs[2], true).title, "New");
  assert.equal(updates.read(tabs[2]).title, "New");
});
