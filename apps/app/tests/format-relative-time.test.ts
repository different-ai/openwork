import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import { formatRelativeTime } from "../src/app/utils";

const NOW = new Date("2026-06-01T12:00:00Z").getTime();
const ago = (ms: number) => {
  setSystemTime(new Date(NOW));
  return formatRelativeTime(NOW - ms);
};

afterEach(() => {
  setSystemTime();
});

describe("formatRelativeTime", () => {
  test("keeps each unit's own range", () => {
    expect(ago(30_000)).toBe("30s ago");
    expect(ago(5 * 60_000)).toBe("5m ago");
    expect(ago(5 * 3_600_000)).toBe("5h ago");
  });

  test("moves to the next unit when the count rounds up to it", () => {
    expect(ago(59_600)).toBe("1m ago");
    expect(ago(59.6 * 60_000)).toBe("1h ago");
    expect(ago(23.6 * 3_600_000)).toBe(new Date(NOW - 23.6 * 3_600_000).toLocaleDateString());
  });
});
