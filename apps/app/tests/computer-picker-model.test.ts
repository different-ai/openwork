import { describe, expect, spyOn, test } from "bun:test";
import { COMPUTER_RECENT_ACTIVITY_MS, pickerComputerSchema, type PickerComputer } from "@openwork/types/computer-picker";
import { t } from "../src/i18n";
import {
  computerPickerRows,
  filterComputerPickerRows,
} from "../src/react-app/domains/session/surface/composer/computer-picker-model";

const now = Date.parse("2026-12-08T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id,
    name,
    kind: "desktop",
    provider: "openwork_desktop",
    platform: "darwin",
    host: null,
    online: true,
    lastActiveAt: minutesAgo(0),
    lastInteractedAt: null,
    selectable: true,
    unavailableReason: null,
    ...overrides,
  };
}

const daytona = { kind: "cloud_sandbox", provider: "daytona", platform: "linux" } satisfies Partial<PickerComputer>;

function rows(computers: readonly PickerComputer[], selectedId: string | null = null, lockedReason?: string) {
  return computerPickerRows({ computers, selectedId, now, lockedReason });
}

describe("computer picker rows", () => {
  test("groups by activity and orders within groups by interaction, contact, then name", () => {
    const result = rows([
      computer("never", "Scratch VM", { ...daytona, online: false, lastActiveAt: null }),
      computer("travel", "Travel MacBook"),
      computer("old", "Studio Mac", { online: false, lastActiveAt: minutesAgo(5 * 24 * 60) }),
      computer("build", "Build box", { ...daytona, lastActiveAt: minutesAgo(0) }),
      computer("interacted", "Studio Mac", { lastActiveAt: null, lastInteractedAt: minutesAgo(10) }),
      computer("earlier-contact", "Scratch VM", { ...daytona, lastActiveAt: minutesAgo(1) }),
    ]);

    expect(result.recent.map(({ id, group }) => [id, group])).toEqual([
      ["interacted", "recent"], ["build", "recent"], ["travel", "recent"], ["earlier-contact", "recent"],
    ]);
    expect(result.inactive.map(({ id, group }) => [id, group])).toEqual([["old", "inactive"], ["never", "inactive"]]);
    expect(result.selected).toBeNull();
  });

  test("includes the exact three-day boundary in recent, but excludes a millisecond earlier", () => {
    const boundary = now - COMPUTER_RECENT_ACTIVITY_MS;
    const { recent, inactive } = rows([
      computer("earlier", "Travel MacBook", { lastActiveAt: new Date(boundary - 1).toISOString() }),
      computer("boundary", "Studio Mac", { lastActiveAt: new Date(boundary).toISOString() }),
    ]);

    expect(recent.map(({ id }) => id)).toEqual(["boundary"]);
    expect(inactive.map(({ id }) => id)).toEqual(["earlier"]);
  });

  test("keeps an inactive computer selectable and finds a selection in that group", () => {
    const { inactive, selected } = rows([
      computer("scratch", "Scratch VM", { ...daytona, online: false, lastActiveAt: null }),
    ], "scratch");

    expect(inactive).toMatchObject([{
      id: "scratch", group: "inactive", description: "Daytona VM · Starts when needed", differentiator: null,
      online: false, selected: true, disabled: false, reason: null,
    }]);
    expect(selected).toBe(inactive[0]);
  });

  test("distinguishes same-name computers by type without repeating the type in their descriptions", () => {
    const { recent } = rows([
      computer("mac", "Build box"),
      computer("vm", "Build box", daytona),
    ]);

    expect(recent).toMatchObject([
      { id: "mac", type: "mac", differentiator: "Mac", description: "Online" },
      { id: "vm", type: "daytona", differentiator: "Daytona VM", description: "Online" },
    ]);
  });

  test("uses last contact to distinguish same-name computers of the same type when times differ", () => {
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      const { recent } = rows([
        computer("recent", "Build box", { lastActiveAt: minutesAgo(2) }),
        computer("older", "Build box", { online: false, lastActiveAt: minutesAgo(7) }),
      ]);

      expect(recent).toMatchObject([
        { id: "recent", differentiator: "Mac · Last seen 2m ago", description: "Online" },
        { id: "older", differentiator: "Mac · Last seen 7m ago", description: "Last seen 7m ago" },
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  test("falls back to an ID suffix when same-name same-type computers were seen at the same time", () => {
    const { recent } = rows([
      computer("computer-1234", "Build box"),
      computer("computer-5678", "Build box"),
    ]);

    expect(recent.map(({ differentiator }) => differentiator)).toEqual([
      "Mac · ID ends in 1234", "Mac · ID ends in 5678",
    ]);
  });

  test("adds the ID when two same-name computers would otherwise read the same", () => {
    const fiveDaysAgo = 5 * 24 * 60;
    const { inactive } = rows([
      computer("computer-1234", "Build box", { online: false, lastActiveAt: minutesAgo(fiveDaysAgo) }),
      computer("computer-5678", "Build box", { online: false, lastActiveAt: minutesAgo(fiveDaysAgo + 3) }),
    ]);
    const labels = inactive.map(({ differentiator }) => differentiator);

    expect(new Set(labels).size).toBe(2);
    expect(labels.map((label) => label?.slice(-15))).toEqual(["ID ends in 1234", "ID ends in 5678"]);
  });

  test("names the local sandbox in the reader's language and a paused cloud computer as starting when needed", () => {
    const { recent, inactive } = rows([
      computer("local-sandbox", "Local sandbox", { kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" }),
      computer("build", "Build box", { ...daytona, online: false, lastActiveAt: null }),
    ]);

    expect(recent).toMatchObject([{ id: "local-sandbox", name: "Local sandbox" }]);
    expect(inactive).toMatchObject([{ id: "build", description: "Daytona VM · Starts when needed" }]);
  });

  test("places the local sandbox's host in its description", () => {
    const { recent } = rows([
      computer("local-sandbox", "Scratch VM", { kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" }),
    ]);

    expect(recent).toMatchObject([{
      kind: "local_sandbox", type: "local_sandbox", description: "Runs on Studio Mac · Online", differentiator: null,
    }]);
  });

  test("disables an unselectable computer with its reason, even when selected", () => {
    const reason = "This computer can't take new chats.";
    const { selected } = rows([
      computer("studio", "Studio Mac", { selectable: false, unavailableReason: reason }),
    ], "studio");

    expect(selected).toMatchObject({ id: "studio", selected: true, disabled: true, reason, action: null });
  });

  test("names the desktop sharing switch when the computer cannot take work", () => {
    const { recent } = rows([
      computer("studio", "Studio Mac", {
        selectable: false, unavailableCode: "computer_not_allowed", unavailableReason: "Server reason.",
      }),
    ]);

    expect(recent).toMatchObject([{
      disabled: true,
      reason: `Can't run this chat's files and commands yet. On Studio Mac, open Settings > Devices and turn on "Let my other computers run code here (in the sandbox)".`,
      action: null,
    }]);
  });

  test("offers Devices settings when a cloud computer needs whole-computer access", () => {
    const { recent } = rows([
      computer("build", "Build box", {
        ...daytona, selectable: false, unavailableCode: "computer_not_allowed", unavailableReason: "Server reason.",
      }),
    ]);

    expect(recent).toMatchObject([{
      disabled: true,
      reason: t("composer.computer_picker_hint_vm_not_allowed", { setting: t("settings.devices.run_work") }),
      action: "devices_settings",
    }]);
    expect(recent[0]?.reason).toMatch(/Settings > Devices.*Allow my OpenWork apps to access this entire computer/);
  });

  test.each([
    ["source_not_allowed", `Doesn't take work from this computer yet. On Work laptop, open Settings > Devices and turn on this computer under "Who can run code here".`],
    ["nothing_shared", `No folder is shared yet. On Work laptop, open Settings > Devices and choose "Share a folder".`],
    ["organization_off", "Your organization has turned this off. An admin can turn it on."],
    ["sandbox_unavailable", "Work laptop can't run the OpenWork sandbox, so it can't take work from other computers."],
    ["connecting", t("composer.computer_picker_hint_connecting")],
    ["offline", t("composer.computer_picker_hint_offline", { computer: "Work laptop" })],
  ] as const)("shows a localized next step for %s", (unavailableCode, reason) => {
    const { recent } = rows([
      computer("laptop", "Work laptop", { selectable: false, unavailableCode, unavailableReason: "Server reason." }),
    ]);

    expect(recent).toMatchObject([{ disabled: true, reason, action: null }]);
  });

  test.each(["unsupported", "future_reason"])("preserves the server sentence for an unmapped code (%s)", (unavailableCode) => {
    const reason = "This computer can't take new chats.";
    const { recent } = rows([
      pickerComputerSchema.parse({
        ...computer("studio", "Studio Mac", { selectable: false, unavailableReason: reason }), unavailableCode,
      }),
    ]);

    expect(recent).toMatchObject([{ disabled: true, reason, action: null }]);
  });

  test("disables other choices while locked without attaching the shared reason to each row", () => {
    const { recent, inactive, selected } = rows([
      computer("studio", "Studio Mac"),
      computer("travel", "Travel MacBook"),
      computer("scratch", "Scratch VM", { ...daytona, online: false, lastActiveAt: null }),
    ], "studio", "Start a new chat to change computers.");

    expect(recent).toMatchObject([
      { id: "studio", selected: true, disabled: false, reason: null },
      { id: "travel", selected: false, disabled: true, reason: null },
    ]);
    expect(inactive).toMatchObject([{ id: "scratch", selected: false, disabled: true, reason: null }]);
    expect(selected).toBe(recent[0]);
  });
});

describe("computer picker rows search", () => {
  const items = rows([
    computer("travel", "Travel MacBook", { lastInteractedAt: minutesAgo(1) }),
    computer("studio", "Studio Mac", { lastInteractedAt: minutesAgo(2) }),
    computer("build", "Build box", { ...daytona, lastInteractedAt: minutesAgo(3) }),
    computer("scratch", "Scratch VM", { ...daytona, lastInteractedAt: minutesAgo(4) }),
    computer("other", "Studio Mac", { lastInteractedAt: minutesAgo(5) }),
  ]).recent;

  test("preserves order for empty and whitespace-only queries, applying the limit", () => {
    expect(filterComputerPickerRows(items, "").map(({ id }) => id)).toEqual(["travel", "studio", "build", "scratch"]);
    expect(filterComputerPickerRows(items, " \t ", 2).map(({ id }) => id)).toEqual(["travel", "studio"]);
  });

  test("fuzzy-matches by name only and respects the limit", () => {
    expect(filterComputerPickerRows(items, "bldbx").map(({ id }) => id)).toEqual(["build"]);
    expect(filterComputerPickerRows(items, "Daytona")).toEqual([]);
    expect(filterComputerPickerRows(items, "studiomac", 1)).toHaveLength(1);
  });
});
