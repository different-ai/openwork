import { describe, expect, test } from "bun:test";

import type { SidebarSessionItem } from "../src/app/types";
import { sessionActivityAt, sessionLastActivityAt } from "../src/react-app/domains/session/sidebar/session-activity";
import { buildSessionFeed, type SessionFeedContext } from "../src/react-app/domains/session/sidebar/session-feed";
import { sessionSelectionKey } from "../src/react-app/domains/session/sidebar/session-selection-store";
import { buildCommandPaletteSessions } from "../src/react-app/shell/command-palette-sessions";
import type { RouteSession, RouteWorkspace } from "../src/react-app/shell/route-workspaces";

const created = new Date(2026, 10, 24, 12).getTime();
const earlier = new Date(2026, 10, 25, 12).getTime();
const threeDaysAgo = new Date(2026, 10, 30, 12).getTime();
const yesterday = new Date(2026, 11, 2, 12).getTime();
const updated = new Date(2026, 11, 3, 11, 6).getTime();
const now = new Date(2026, 11, 3, 12).getTime();

const workspace: RouteWorkspace = {
  id: "ws", name: "Example", displayNameResolved: "Example", path: "/example", workspaceType: "local", preset: "default",
};
const context: SessionFeedContext = {
  pinnedIds: new Set(), attachedSideChatKeys: new Set(), selectedSessionId: null, unreadIds: new Set(),
  workedAtById: {}, placementById: {}, statusById: {}, now, feedFolders: [], groupsByWorkspace: {},
  groupBy: "day", sortBy: "activity",
};
const activity = (time: SidebarSessionItem["time"]) => sessionActivityAt({ id: "chat", time });
const oldChat = { id: "old", title: "Old chat", time: { created, updated, idle: earlier } };
const recentChat = { id: "recent", title: "Recent chat", time: { created, updated: yesterday, busy: yesterday, idle: threeDaysAgo } };

function feed(sessions: SidebarSessionItem[], overrides: Partial<SessionFeedContext> = {}) {
  return buildSessionFeed([{ workspace, sessions, status: "ready" }], { ...context, ...overrides });
}

function sections(result: ReturnType<typeof feed>) {
  return result.sections.map(({ section, entries }) => [section, entries.map(({ session }) => session.id)]);
}

describe("session activity", () => {
  test("turn completion wins over a newer passive update", () => {
    expect(activity({ created, updated, idle: threeDaysAgo })).toBe(threeDaysAgo);
  });

  test("starting another turn wins over the previous completion", () => {
    expect(activity({ created, updated, idle: threeDaysAgo, busy: yesterday })).toBe(yesterday);
  });

  test("legacy sessions and sessions with no valid turn timestamps fall back to updated or created", () => {
    expect(activity({ created, updated })).toBe(updated);
    expect(activity({ created, updated, busy: null, idle: 0 })).toBe(updated);
    expect(activity({ created, updated, busy: Infinity, idle: NaN })).toBe(updated);
    expect(activity({ created, busy: -1 })).toBe(created);
    expect(activity(undefined)).toBe(0);
  });

  test("a new fork is at least as recent as its creation", () => {
    expect(activity({ created: yesterday, updated, idle: earlier, busy: threeDaysAgo })).toBe(yesterday);
  });

  test("seconds and milliseconds compare on the same scale", () => {
    expect(activity({ created, updated, idle: yesterday / 1000, busy: threeDaysAgo })).toBe(yesterday);
    expect(activity({ created: yesterday / 1000, updated, busy: threeDaysAgo })).toBe(yesterday);
    expect(activity({ created, updated: updated / 1000 })).toBe(updated);
  });

  test("later local work wins over turn activity", () => {
    expect(sessionLastActivityAt(recentChat, updated)).toBe(updated);
    expect(sessionLastActivityAt(recentChat, earlier)).toBe(yesterday);
  });
});

describe("sidebar Feed", () => {
  test("Last activity follows the latest side-chat turn even when the parent is already working", () => {
    const side = { id: "side", title: "Check dates", time: { created: earlier, busy: updated } };
    const newer = { ...recentChat, time: { ...recentChat.time, created: threeDaysAgo } };
    const options: Partial<SessionFeedContext> = {
      groupBy: "none",
      activityChildren: (ws, id) => ws === workspace.id && id === oldChat.id ? [side] : [],
      statusById: { old: "thinking", recent: "thinking" },
    };
    const order = (changes: Partial<SessionFeedContext>) =>
      sections(feed([newer, oldChat], { ...options, ...changes }))[0]?.[1];
    expect(order({})).toEqual(["old", "recent"]);
    expect(order({ workedAtById: { recent: updated + 1 } })).toEqual(["recent", "old"]);
    expect(order({ workedAtById: { recent: updated + 1, side: now } })).toEqual(["old", "recent"]);
    expect(order({ activityChildren: () => [], workedAtById: { side: now } })).toEqual(["recent", "old"]);
    expect(order({ sortBy: "created", workedAtById: { side: now } })).toEqual(["recent", "old"]);
  });

  test("Recent chats sorts by display name, date created or last activity with different results", () => {
    const sessions = [
      { id: "a", title: "Plan 10", time: { created: yesterday, updated: yesterday } },
      { id: "b", title: "plan 2", time: { created, updated } },
      { id: "c", title: "Budget", time: { created: earlier, updated: earlier } },
    ];
    const sorted = (sortBy: SessionFeedContext["sortBy"]) => sections(feed(sessions, { groupBy: "none", sortBy }));
    expect(sorted("name")).toEqual([["all", ["c", "b", "a"]]]);
    expect(sorted("created")).toEqual([["all", ["a", "c", "b"]]]);
    expect(sorted("activity")).toEqual([["all", ["b", "a", "c"]]]);
  });

  test("grouping uses run identity, not titles, and keeps scheduled chats sorted without duplicating pinned or archived runs", () => {
    const groupedRuns = new Map([["ws", new Set(["one", "two", "pinned", "archived"])], ["other", new Set(["manual"])]]);
    const sessions = [
      { id: "one", title: "Automation: Weekly report" }, { id: "two", title: "Daily check" },
      { id: "manual", title: "Automation: Planning ideas" }, { id: "archived", title: "Past", time: { archived: 5 } },
      { id: "pinned", title: "Pinned" },
    ];
    const grouped = feed(sessions, { groupBy: "none", sortBy: "name", groupedRuns, pinnedIds: new Set(["pinned"]) });
    expect(sections(grouped)).toEqual([["all", ["manual"]], ["scheduled", ["two", "one"]]]);
    expect(grouped.sections[1]?.entries[1]?.rowTitle).toBe("Weekly report");
    expect(grouped.sections[1]?.entries[1]?.session.title).toBe("Automation: Weekly report");
    expect(grouped.sections[0]?.entries[0]?.rowTitle).toBeUndefined();
    expect(sections(feed(sessions, { groupBy: "none", hiddenRuns: groupedRuns }))).toEqual([["all", ["manual"]]]);
  });

  test("a chat filed in a section leaves the list, keeps the sort and stays filed while pinned or scheduled", () => {
    const sessions = ["Alpha", "Pinned", "Run", "Loose", "Past"].map((id) => ({ id, title: id, time: { created, archived: id === "Past" ? 5 : undefined } }));
    const result = feed(sessions, {
      groupBy: "none", sortBy: "name", pinnedIds: new Set(["Pinned"]), hiddenRuns: new Map([["ws", new Set(["Run"])]]),
      filedKeys: new Set(["Run", "Pinned", "Alpha", "Past"].map((sessionId) => sessionSelectionKey({ workspaceId: "ws", sessionId }))),
    });
    expect(sections(result)).toEqual([["all", ["Loose"]]]);
    expect(result.filed.map(({ session }) => session.id)).toEqual(["Alpha", "Pinned", "Run"]);
  });

  test("a model change today leaves chats in Earlier and Yesterday based on their last turn", () => {
    const yesterdayChat = { ...recentChat, time: { created, updated, idle: yesterday } };
    expect(sections(feed([oldChat, yesterdayChat]))).toEqual([["yesterday", ["recent"]], ["earlier", ["old"]]]);
  });

  test("local work today moves an older chat to Today", () => {
    expect(sections(feed([oldChat], { workedAtById: { old: now } }))).toEqual([["today", ["old"]]]);
  });

  test("drag placement expires at newer turn activity, not at a passive update", () => {
    for (const [at, key] of [[earlier - 1, earlier], [earlier, now], [earlier + 1, now]]) {
      const result = feed([oldChat], { placementById: { old: { at, key: now } } });
      expect(result.sortKeyById.get("old")).toBe(key);
      expect(sections(result)).toEqual([[key === now ? "today" : "earlier", ["old"]]]);
    }
  });

  test("creation sort ignores turn activity, local work and placement", () => {
    const newer = { ...recentChat, time: { ...recentChat.time, created: earlier } };
    const result = feed([oldChat, newer], {
      sortBy: "created", workedAtById: { old: now }, placementById: { old: { at: now, key: now } },
    });
    expect(result.reorderable).toBe(false);
    expect(sections(result)).toEqual([["earlier", ["recent", "old"]]]);
    expect(result.sortKeyById.get("old")).toBe(created);
  });
});

test("the command palette ranks real activity ahead of passive changes", () => {
  const routeSession = (chat: typeof oldChat | typeof recentChat): RouteSession => ({
    ...chat, slug: chat.id, projectID: "project", version: "v2", directory: workspace.path,
  });
  const options = buildCommandPaletteSessions([workspace], { ws: [routeSession(oldChat), routeSession(recentChat)] }, "ws");
  expect(options.map(({ sessionId, updatedAt }) => [sessionId, updatedAt])).toEqual([["recent", yesterday], ["old", earlier]]);
});
