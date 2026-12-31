import { expect, mock, test } from "bun:test";
import type { BrowserPanelTab, BrowserStatePayload } from "@openwork/browser-tabs";
import { subscribeBrowserSession } from "../src/react-app/domains/session/panel/browser-session-state";

function tab(id: string, ownerSessionId: string | null): BrowserPanelTab {
  return { type: "browser", id, ownerSessionId, status: "ready", label: id, url: "", canGoBack: false, canGoForward: false, favicon: null, siteToolCount: 0, siteTools: [], siteToolActivity: [] };
}

test("all panels share one subscription and an old initial reply cannot undo a newer event", async () => {
  const first = Promise.withResolvers<BrowserStatePayload>();
  const off = mock();
  const bridge = { getState: mock(() => first.promise), onStateChange: mock((_notify: (state: BrowserStatePayload) => void) => off) };
  const left = mock();
  const right = mock();
  const closeLeft = subscribeBrowserSession(bridge, "left", left);
  const closeRight = subscribeBrowserSession(bridge, "right", right);
  expect(bridge.onStateChange).toHaveBeenCalledTimes(1);
  expect(bridge.getState).toHaveBeenCalledTimes(1);
  const notify = bridge.onStateChange.mock.calls[0]![0];
  const shared = tab("shared", null);
  const owned = tab("owned", "left");
  notify({ tabs: [owned, shared], activeTabId: "owned", phonePasskeyShown: true });
  expect(left).toHaveBeenCalledWith([owned, shared], "owned", true);
  expect(right).toHaveBeenCalledWith([shared], "shared", true);
  const later = mock();
  const closeLater = subscribeBrowserSession(bridge, "left", later);
  expect(later).toHaveBeenCalledWith([owned, shared], "owned", false);
  first.resolve({ tabs: [] });
  await first.promise;
  expect(left).toHaveBeenCalledTimes(1);
  closeLeft();
  closeLater();
  expect(off).not.toHaveBeenCalled();
  notify({ tabs: [] });
  expect(right).toHaveBeenCalledWith([], null, false);
  expect(left).toHaveBeenCalledTimes(1);
  closeRight();
  expect(off).toHaveBeenCalledTimes(1);
});

test("closing all panes during startup discards a late snapshot", async () => {
  const initial = Promise.withResolvers<BrowserStatePayload>();
  const callback = mock();
  const close = subscribeBrowserSession({ getState: () => initial.promise }, "chat", callback);
  close();
  initial.resolve({ tabs: [tab("closing", "chat")] });
  await initial.promise;
  expect(callback).not.toHaveBeenCalled();
});

test("the initial snapshot is shared across hooks and preserves the active tab per owner", async () => {
  const a = tab("a", "owner");
  const b = tab("b", "owner");
  const shared = tab("common", null);
  const bridge = { getState: mock(async () => ({ tabs: [shared, a, b], activeTabIdByOwner: { owner: "b" } })) };
  const panel = mock();
  const presentation = mock();
  const close = subscribeBrowserSession(bridge, "owner", panel);
  await Promise.resolve();
  const stop = subscribeBrowserSession(bridge, "owner", presentation);
  expect(panel).toHaveBeenCalledWith([shared, a, b], "b", false);
  expect(presentation.mock.calls).toEqual(panel.mock.calls);
  expect(bridge.getState).toHaveBeenCalledTimes(1);
  stop();
  close();
});
