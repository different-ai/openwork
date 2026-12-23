import { describe, expect, test } from "bun:test";

import {
  activeBrowserTabIdForSession,
  browserTabsForSession,
  createBrowserTabRegistry,
  DRAFT_OWNER_KEY,
} from "../../../packages/browser-tabs/index.mjs";

function setupTabs(sessionId = "session-a") {
  const registry = createBrowserTabRegistry();
  registry.setVisibleSession(sessionId);
  registry.add({ tabId: "owned-a", ownerSessionId: sessionId });
  registry.add({ tabId: "owned-b", ownerSessionId: "session-b" });
  registry.add({ tabId: "shared" });
  registry.select("shared");

  return {
    registry,
    payload: () => ({
      visibleSessionId: registry.visibleSessionId(),
      activeTabId: registry.onScreenTabId(),
      activeTabIdByOwner: registry.activeTabIdByOwner(),
    }),
    tabsFor: (id: string) => browserTabsForSession(registry.list(), id)
      .map(({ tabId }) => ({ id: tabId })),
  };
}

describe("activeBrowserTabIdForSession", () => {
  test("reflects the on-screen shared tab in the visible session", () => {
    const { payload, tabsFor } = setupTabs();

    expect(activeBrowserTabIdForSession(payload(), "session-a", tabsFor("session-a"))).toBe("shared");
  });

  test("keeps the background session's selected tab", () => {
    const { payload, tabsFor } = setupTabs();

    expect(activeBrowserTabIdForSession(payload(), "session-b", tabsFor("session-b"))).toBe("owned-b");
  });

  test("falls back when the on-screen tab is outside the session's tab list", () => {
    const { payload, tabsFor } = setupTabs();
    const state = { ...payload(), activeTabId: "owned-b" };

    expect(activeBrowserTabIdForSession(state, "session-a", tabsFor("session-a"))).toBe("owned-a");
  });

  test("uses per-session selection when a payload omits the visible session", () => {
    const { payload, tabsFor } = setupTabs();
    const { activeTabId, activeTabIdByOwner } = payload();

    expect(activeBrowserTabIdForSession({ activeTabId, activeTabIdByOwner }, "session-a", tabsFor("session-a")))
      .toBe("owned-a");
  });

  test("reflects the shared tab in the draft conversation", () => {
    const { payload, tabsFor } = setupTabs(DRAFT_OWNER_KEY);

    expect(activeBrowserTabIdForSession(payload(), DRAFT_OWNER_KEY, tabsFor(DRAFT_OWNER_KEY))).toBe("shared");
  });

  test("returns to the owned tab after closing the shared tab", () => {
    const { registry, payload, tabsFor } = setupTabs();
    registry.remove("shared");

    expect(activeBrowserTabIdForSession(payload(), "session-a", tabsFor("session-a"))).toBe("owned-a");
  });

  test("returns null when there are no visible tabs", () => {
    const { payload } = setupTabs();

    expect(activeBrowserTabIdForSession(payload(), "session-a", [])).toBeNull();
  });
});
