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

function rows(
  computers: readonly PickerComputer[],
  selectedId: string | null = null,
  lockedReason?: string,
  lockedCode?: Parameters<typeof computerPickerRows>[0]["lockedCode"],
) {
  return computerPickerRows({ computers, selectedId, now, lockedReason, lockedCode });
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
      { id: "mac", type: "mac", differentiator: "Mac", differentiatorKey: "Mac", description: "Online", meta: "Mac" },
      { id: "vm", type: "daytona", differentiator: "Daytona VM", differentiatorKey: "Daytona VM", description: "Online", meta: "Daytona VM" },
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
        { id: "recent", differentiator: "Mac · Last seen 2m ago", description: "Online", meta: "Mac · Last seen 2m ago" },
        { id: "older", differentiator: "Mac · Last seen 7m ago", description: "Last seen 7m ago", meta: "Mac · Last seen 7m ago" },
      ]);
      expect(recent.map(({ differentiatorKey }) => differentiatorKey)).toEqual(["Last seen 2m ago", "Last seen 7m ago"]);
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
    expect(recent.map(({ meta }) => meta)).toEqual(recent.map(({ differentiator }) => differentiator));
    expect(recent.map(({ differentiatorKey }) => differentiatorKey)).toEqual(["ID ends in 1234", "ID ends in 5678"]);
  });

  test("uses ID suffixes for same-name same-type computers without known activity", () => {
    const { inactive } = rows([
      computer("computer-1234", "Build box", { ...daytona, online: false, lastActiveAt: null }),
      computer("computer-5678", "Build box", { ...daytona, online: false, lastActiveAt: null }),
    ]);

    expect(inactive.map(({ differentiatorKey }) => differentiatorKey)).toEqual(["ID ends in 1234", "ID ends in 5678"]);
  });

  test("adds the ID when two same-name computers would otherwise read the same", () => {
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      const fiveDaysAgo = 5 * 24 * 60;
      const { inactive } = rows([
        computer("computer-1234", "Build box", { online: false, lastActiveAt: minutesAgo(fiveDaysAgo) }),
        computer("computer-5678", "Build box", { online: false, lastActiveAt: minutesAgo(fiveDaysAgo + 3) }),
      ]);
      const labels = inactive.map(({ differentiator }) => differentiator);

      expect(new Set(labels).size).toBe(2);
      expect(labels.map((label) => label?.slice(-15))).toEqual(["ID ends in 1234", "ID ends in 5678"]);
      expect(inactive.map(({ meta }) => meta)).toEqual(labels);
      expect(inactive.map(({ differentiatorKey }) => differentiatorKey)).toEqual(["ID ends in 1234", "ID ends in 5678"]);
    } finally {
      clock.mockRestore();
    }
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

  test.each([
    ["this computer", computer("this-computer", "This computer", { kind: "this_computer" }), "This computer"],
    ["the local sandbox", computer("local-sandbox", "Local sandbox", { kind: "local_sandbox", provider: "microsandbox" }), "On this computer"],
    ["an online desktop", computer("studio", "Studio Mac"), "Online"],
    ["an online cloud computer", computer("build", "Build box", daytona), "Online"],
    ["a paused cloud computer", computer("build", "Build box", { ...daytona, online: false, lastActiveAt: minutesAgo(4) }), "Starts when needed"],
    ["an unseen desktop", computer("studio", "Studio Mac", { online: false, lastActiveAt: null }), "Not seen yet"],
    ["an unseen unavailable cloud computer", computer("build", "Build box", { ...daytona, selectable: false, online: false, lastActiveAt: null }), "Not seen yet"],
    ["a previously seen desktop", computer("studio", "Studio Mac", { online: false, lastActiveAt: minutesAgo(4) }), "Last seen 4m ago"],
    ["a previously seen unavailable cloud computer", computer("build", "Build box", { ...daytona, selectable: false, online: false, lastActiveAt: minutesAgo(4) }), "Last seen 4m ago"],
  ] as const)("uses a short meta label for %s", (_label, fixture, meta) => {
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(rows([fixture], fixture.id).selected).toMatchObject({ meta, differentiator: null, differentiatorKey: null });
    } finally {
      clock.mockRestore();
    }
  });

  test.each([
    ["desktop", "computer_not_allowed", "Sharing off"],
    ["cloud_sandbox", "computer_not_allowed", "Not allowed"],
    ["local_sandbox", "computer_not_allowed", "Unavailable"],
    ["desktop", "source_not_allowed", "Not allowed"],
    ["desktop", "nothing_shared", "No shared folder"],
    ["desktop", "organization_off", "Disabled by admin"],
    ["desktop", "sandbox_unavailable", "Sandbox unavailable"],
    ["desktop", "connecting", "Connecting"],
    ["desktop", "offline", "Offline"],
    ["desktop", "unsupported", "Not supported"],
    ["desktop", "not_available_yet", "Not supported"],
    ["desktop", "owner_app_only", "Not supported"],
    ["desktop", "not_owner", "Not supported"],
    ["desktop", null, "Unavailable"],
    ["desktop", undefined, "Unavailable"],
  ] as const)("shows the short status for %s with %s", (kind, unavailableCode, status) => {
    const { recent } = rows([computer("studio", "Studio Mac", { kind, selectable: false, unavailableCode })]);

    expect(recent).toMatchObject([{ status, code: unavailableCode ?? null }]);
  });

  test("does not show a code, status, reason, or action for a selectable computer", () => {
    const { recent } = rows([
      computer("build", "Build box", { ...daytona, unavailableCode: "computer_not_allowed", canAllowAccess: true }),
    ]);

    expect(recent).toMatchObject([{ disabled: false, code: null, status: null, reason: null, action: null }]);
  });

  test("disables an unselectable computer with its reason, even when selected", () => {
    const reason = "This computer can't take new chats.";
    const { selected, sections } = rows([
      computer("studio", "Studio Mac", { selectable: false, unavailableReason: reason }),
    ], "studio");

    expect(selected).toMatchObject({ id: "studio", selected: true, disabled: true, reason, action: null, section: "available" });
    expect(sections).toEqual({ available: [selected], inactive: [], setup: [] });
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

  test("offers Allow access directly when a cloud computer can be granted access", () => {
    const { recent } = rows([
      computer("build", "Build box", {
        ...daytona, selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true,
        unavailableReason: "Server reason.",
      }),
    ]);

    expect(recent).toMatchObject([{
      disabled: true,
      status: "Not allowed",
      reason: `Not allowed yet. Choose "Allow access" to let your OpenWork apps use this computer.`,
      action: "allow_access",
    }]);
  });

  test.each([
    ["source_not_allowed", `Doesn't take work from this computer yet. On Work laptop, open Settings > Devices and turn on this computer under "Who can run code here".`],
    ["nothing_shared", `No folder is shared yet. On Work laptop, open Settings > Devices and choose "Share a folder".`],
    ["organization_off", "Your organization has turned this off. An admin can turn it on."],
    ["sandbox_unavailable", "Sandbox unavailable on Work laptop. For native commands, check Settings → Devices on that computer."],
    ["connecting", t("composer.computer_picker_hint_connecting")],
    ["offline", t("composer.computer_picker_hint_offline", { computer: "Work laptop" })],
  ] as const)("shows a localized next step for %s", (unavailableCode, reason) => {
    const { recent } = rows([
      computer("laptop", "Work laptop", { selectable: false, unavailableCode, unavailableReason: "Server reason." }),
    ]);

    expect(recent).toMatchObject([{ disabled: true, reason, action: null }]);
  });

  test.each(["unsupported", "not_available_yet", "owner_app_only", "not_owner"] as const)(
    "keeps %s out of all sections unless selected and preserves its reason", (unavailableCode) => {
      const fixture = computer("studio", "Studio Mac", { selectable: false, unavailableCode, unavailableReason: "Server reason." });
      const { recent, sections } = rows([fixture]);

      expect(recent).toMatchObject([{
        disabled: true, reason: "Studio Mac can't run chats from this app yet.", action: null, section: "hidden",
      }]);
      expect(sections).toEqual({ available: [], inactive: [], setup: [] });
      const selectedResult = rows([fixture], fixture.id);
      expect(selectedResult.sections).toEqual({ available: [selectedResult.selected], inactive: [], setup: [] });
      expect(selectedResult.selected).toMatchObject({ section: "available" });
    },
  );

  test("preserves the server sentence for an unmapped code", () => {
    const reason = "This computer can't take new chats.";
    const { recent, sections } = rows([
      pickerComputerSchema.parse({
        ...computer("studio", "Studio Mac", { selectable: false, unavailableReason: reason }), unavailableCode: "future_reason",
      }),
    ]);

    expect(recent).toMatchObject([{ disabled: true, code: null, reason, action: null, status: "Unavailable", section: "setup" }]);
    expect(sections).toEqual({ available: [], inactive: [], setup: recent });
  });

  test.each([
    "computer_not_allowed", "source_not_allowed", "nothing_shared", "organization_off",
    "sandbox_unavailable", "connecting", null, undefined,
  ] as const)("places an unselectable computer with code %s only in setup", (unavailableCode) => {
    const { recent, inactive, sections } = rows([
      computer("studio", "Studio Mac", { selectable: false, unavailableCode }),
      computer("travel", "Travel MacBook", { selectable: false, unavailableCode, online: false, lastActiveAt: null }),
    ]);

    expect(sections).toEqual({ available: [], inactive: [], setup: [...recent, ...inactive] });
    expect(sections.setup).toMatchObject([
      { id: "studio", code: unavailableCode ?? null, section: "setup" },
      { id: "travel", code: unavailableCode ?? null, section: "setup" },
    ]);
  });

  test("groups selectable and offline rows into sections in recent then inactive order", () => {
    const { sections, selected } = rows([
      computer("inactive-selectable", "Travel MacBook", { online: false, lastActiveAt: null }),
      computer("unsupported-inactive", "Scratch VM", {
        ...daytona, online: false, lastActiveAt: null, selectable: false, unavailableCode: "not_owner",
      }),
      computer("needs-setup", "Lab VM", { ...daytona, selectable: false, unavailableCode: "computer_not_allowed" }),
      computer("unsupported-recent", "Build box", {
        ...daytona, selectable: false, unavailableCode: "unsupported", lastActiveAt: minutesAgo(2),
      }),
      computer("inactive-unavailable", "Work laptop", {
        online: false, lastActiveAt: minutesAgo(5 * 24 * 60), selectable: false, unavailableCode: "offline",
      }),
      computer("recent-offline", "Travel MacBook", {
        online: false, lastActiveAt: minutesAgo(3), selectable: false, unavailableCode: "offline",
      }),
      computer("recent-selectable", "Studio Mac"),
      computer("inactive-selected", "Scratch VM", { ...daytona, online: false, lastActiveAt: null }),
    ], "inactive-selected");

    const placement = (items: typeof sections.available) => items.map(({ id, section }) => [id, section]);
    expect(placement(sections.available)).toEqual([
      ["recent-selectable", "available"], ["recent-offline", "available"], ["inactive-selected", "available"],
    ]);
    expect(placement(sections.inactive)).toEqual([["inactive-selectable", "inactive"]]);
    expect(placement(sections.setup)).toEqual([
      ["needs-setup", "setup"], ["recent-offline", "available"], ["inactive-unavailable", "setup"],
    ]);
    expect(sections.available[1]).toBe(sections.setup[1]);
    expect(sections.available[2]).toBe(selected);
  });

  test("keeps the selected row available even when unsupported and inactive", () => {
    const { sections, selected, inactive } = rows([
      computer("scratch", "Scratch VM", {
        ...daytona, online: false, lastActiveAt: null, selectable: false, unavailableCode: "owner_app_only",
      }),
    ], "scratch");

    expect(sections.available).toMatchObject([{ id: "scratch", section: "available", disabled: true }]);
    expect(sections.available[0]).toBe(selected);
    expect(inactive[0]).toBe(selected);
    expect(sections.setup).toEqual([]);
  });

  test("does not put the selected offline computer in setup", () => {
    const { selected, sections } = rows([
      computer("studio", "Studio Mac", { online: false, selectable: false, unavailableCode: "offline" }),
    ], "studio");

    expect(selected).toMatchObject({ code: "offline", section: "available", disabled: true });
    expect(sections).toEqual({ available: [selected], inactive: [], setup: [] });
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

  test.each([
    ["no lock", undefined, undefined, false],
    ["sandbox", "OpenWork Sandbox is on.", "local_sandbox", false],
    ["required sandbox", "OpenWork Sandbox is required.", "local_sandbox_required", true],
    ["busy", "Start a new chat to change computers.", "busy", true],
    ["unverified", "Couldn't verify computer access.", "unverified", true],
    ["no lock with a code", undefined, "busy", false],
    ["lock with a null code", "Start a new chat to change computers.", null, true],
  ] as const)("sets disabled state under %s", (_label, lockReason, lockCode, otherDisabled) => {
    const { recent } = rows([
      computer("local-sandbox", "Local sandbox", { kind: "local_sandbox", provider: "microsandbox" }),
      computer("studio", "Studio Mac"),
      computer("travel", "Travel MacBook", { selectable: false, unavailableCode: "offline" }),
    ], "studio", lockReason, lockCode);

    expect(recent).toMatchObject([
      { id: "local-sandbox", selected: false, disabled: otherDisabled },
      { id: "studio", selected: true, disabled: false },
      { id: "travel", selected: false, disabled: true },
    ]);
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
