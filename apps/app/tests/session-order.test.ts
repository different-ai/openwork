import { describe, expect, test } from "bun:test";

import type { SidebarSessionItem } from "../src/app/types";
import { getSessionOrder } from "../src/react-app/domains/session/sidebar/session-order";
import { flattenSessionRows } from "../src/react-app/domains/session/sidebar/utils";

const chat = (id: string, time?: SidebarSessionItem["time"]): SidebarSessionItem => ({
  id,
  title: id,
  ...(time ? { time } : {}),
});

describe("workspace session order", () => {
  test("sorts the oldest chat to the top after it is updated", () => {
    const initial = [
      chat("c1", { created: 100, updated: 100 }),
      chat("c2", { created: 200, updated: 200 }),
      chat("c3", { created: 300, updated: 300 }),
    ];
    expect(getSessionOrder(initial, [])).toEqual(["c3", "c2", "c1"]);

    const afterReply = [
      chat("c1", { created: 100, updated: 400, idle: 400 }),
      chat("c2", { created: 200, updated: 200 }),
      chat("c3", { created: 300, updated: 300 }),
    ];
    expect(getSessionOrder(afterReply, [])).toEqual(["c1", "c3", "c2"]);
    expect(flattenSessionRows(afterReply, 10).map((row) => row.session.id)).toEqual(["c1", "c3", "c2"]);
  });

  test("moves a chat to the top on updated timestamp alone or local workedAt", () => {
    const sessions = [
      chat("c1", { created: 100, updated: 500 }),
      chat("c2", { created: 200, updated: 200 }),
      chat("c3", { created: 300, updated: 300 }),
    ];
    expect(getSessionOrder(sessions, [])).toEqual(["c1", "c3", "c2"]);

    const withWorkedAt = [
      chat("c1", { created: 100, updated: 100 }),
      chat("c2", { created: 200, updated: 200 }),
      chat("c3", { created: 300, updated: 300 }),
    ];
    expect(getSessionOrder(withWorkedAt, [], { c1: 600_000 })).toEqual(["c1", "c3", "c2"]);
    expect(flattenSessionRows(withWorkedAt, 10, new Set(), [], undefined, { c1: 600_000 }).map((row) => row.session.id)).toEqual([
      "c1",
      "c3",
      "c2",
    ]);
  });

  test("preserves manual saved order and keeps undated sessions at the end", () => {
    const sessions = [
      chat("undated"),
      chat("saved-1", { created: 100, updated: 900 }),
      chat("saved-2", { created: 200, updated: 200 }),
      chat("new-arrival", { created: 300, updated: 400 }),
    ];
    expect(getSessionOrder(sessions, ["saved-2", "saved-1"])).toEqual([
      "new-arrival",
      "saved-2",
      "saved-1",
      "undated",
    ]);
  });
});
