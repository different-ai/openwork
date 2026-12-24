import { expect, test } from "bun:test";
import type { Notification } from "@openwork/types/den/notifications";
import { NOTIFY_CATCH_UP_MS, nextWatermark, notificationsToShow } from "../src/react-app/shell/notify-watch";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");

function notification(id: string, createdAt: string, desktop: "queued" | "sent" | null): Notification {
  return {
    id, title: `Title ${id}`, message: "Build is red", link: null, level: "interrupt", source: "tool", createdAt,
    deliveries: desktop ? [{ destination: "desktop", status: desktop, reason: null }] : [{ destination: "slack", status: "sent", reason: null }],
  };
}

test("only waiting desktop deliveries newer than the watermark are shown, oldest first", () => {
  const list = [
    notification("ntf_new", "2026-12-02T11:59:00.000Z", "queued"),
    notification("ntf_old", "2026-12-02T11:00:00.000Z", "queued"),
    notification("ntf_claimed", "2026-12-02T11:58:00.000Z", "sent"),
    notification("ntf_slack", "2026-12-02T11:57:00.000Z", null),
  ];
  const watermark = Date.parse("2026-12-02T10:00:00.000Z");
  expect(notificationsToShow(list, watermark, NOW).map((entry) => entry.id)).toEqual(["ntf_old", "ntf_new"]);
  expect(notificationsToShow(list, Date.parse("2026-12-02T11:30:00.000Z"), NOW).map((entry) => entry.id)).toEqual(["ntf_new"]);
});

test("a fresh desktop catches up on the last day only", () => {
  const list = [
    notification("ntf_yesterday", new Date(NOW - NOTIFY_CATCH_UP_MS - 60_000).toISOString(), "queued"),
    notification("ntf_today", new Date(NOW - 60_000).toISOString(), "queued"),
  ];
  expect(notificationsToShow(list, null, NOW).map((entry) => entry.id)).toEqual(["ntf_today"]);
});

test("the watermark moves to the newest notification and never back", () => {
  const list = [notification("ntf_a", "2026-12-02T11:00:00.000Z", "queued")];
  expect(nextWatermark(list, null, NOW)).toBe(Date.parse("2026-12-02T11:00:00.000Z"));
  expect(nextWatermark(list, Date.parse("2026-12-02T11:30:00.000Z"), NOW)).toBe(Date.parse("2026-12-02T11:30:00.000Z"));
  expect(nextWatermark([], null, NOW)).toBe(NOW - NOTIFY_CATCH_UP_MS);
});
