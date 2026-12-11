import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { trackWindowInView } from "./window-in-view.mjs";

// The main window keeps backgroundThrottling off so agent runs continue while
// it is hidden. That also makes the page always report "visible", so the main
// process is the only place that knows whether the window is really on screen.
function tracked(options = {}) {
  const window = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const published = [];
  const tracker = trackWindowInView({ window, powerMonitor, publish: (inView) => published.push(inView), ...options });
  return { window, powerMonitor, published, tracker };
}

describe("trackWindowInView", () => {
  it("starts in view and publishes nothing until the state changes", () => {
    const { window, published, tracker } = tracked();
    assert.equal(tracker.inView(), true);
    window.emit("show");
    window.emit("focus");
    assert.deepEqual(published, []);
  });

  it("reports a minimized window as out of view until it is restored", () => {
    const { window, published, tracker } = tracked();
    window.emit("minimize");
    assert.equal(tracker.inView(), false);
    window.emit("restore");
    assert.deepEqual(published, [false, true]);
  });

  it("reports a hidden or covered window as out of view until it shows again", () => {
    // macOS sends hide/show when another app's window covers this one, while
    // isVisible() keeps answering true, so the events are the source of truth.
    const { window, published } = tracked();
    window.emit("hide");
    window.emit("hide");
    window.emit("show");
    assert.deepEqual(published, [false, true]);
  });

  it("reports a locked screen as out of view until it unlocks", () => {
    const { powerMonitor, published } = tracked();
    powerMonitor.emit("lock-screen");
    powerMonitor.emit("unlock-screen");
    assert.deepEqual(published, [false, true]);
  });

  it("stays out of view until every reason has cleared", () => {
    const { window, powerMonitor, published, tracker } = tracked();
    window.emit("minimize");
    powerMonitor.emit("lock-screen");
    powerMonitor.emit("unlock-screen");
    assert.equal(tracker.inView(), false);
    window.emit("restore");
    assert.deepEqual(published, [false, true]);
  });

  it("treats a focused window as in view even when an earlier event was missed", () => {
    const { window, powerMonitor, published, tracker } = tracked();
    powerMonitor.emit("lock-screen");
    window.emit("hide");
    window.emit("focus");
    assert.equal(tracker.inView(), true);
    assert.deepEqual(published, [false, true]);
  });

  it("always reports in view when asked to, so a driven window keeps polling while covered", () => {
    const { window, powerMonitor, published, tracker } = tracked({ alwaysInView: true });
    window.emit("minimize");
    window.emit("hide");
    powerMonitor.emit("lock-screen");
    assert.equal(tracker.inView(), true);
    assert.deepEqual(published, []);
  });

  it("stops listening to the power monitor once disposed", () => {
    const { powerMonitor, published, tracker } = tracked();
    tracker.dispose();
    assert.equal(powerMonitor.listenerCount("lock-screen"), 0);
    assert.equal(powerMonitor.listenerCount("unlock-screen"), 0);
    powerMonitor.emit("lock-screen");
    assert.deepEqual(published, []);
  });
});
