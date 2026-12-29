import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ComputerPicker } = await import("../src/react-app/domains/session/surface/composer/computer-picker");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { t } = await import("../src/i18n");
type ComputerPickerProps = Parameters<typeof ComputerPicker>[0];
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of cleanup.splice(0)) dispose(); });
});

const now = Date.parse("2026-12-08T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
const busyReason = "Wait for this chat to finish before changing where it runs.";
const unverifiedReason = "OpenWork couldn't verify where this chat runs.";
const requiredReason = t("composer.computer_picker_lock_sandbox_required_detail");
const sandboxToolsReason = t("composer.computer_picker_lock_sandbox_tools");

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin",
    host: null, online: true, lastActiveAt: daysAgo(1), lastInteractedAt: null,
    selectable: true, canAllowAccess: false, unavailableReason: null, ...overrides,
  };
}

const thisComputer = computer(THIS_COMPUTER_ID, "This computer", { kind: "this_computer", lastActiveAt: daysAgo(0) });
const localSandbox = computer(LOCAL_SANDBOX_ID, "Local sandbox", { kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" });
const cloud = { kind: "cloud_sandbox", provider: "daytona", platform: "linux" } as const;
const scratch = computer("scratch", "Scratch VM", { ...cloud, online: false, lastActiveAt: daysAgo(10) });
const travel = computer("travel", "Travel MacBook", { online: false, lastActiveAt: daysAgo(2), selectable: false, unavailableCode: "offline" });
const hiddenComputers = [
  computer("desktop-not-allowed", "Work laptop", { selectable: false, unavailableCode: "computer_not_allowed" }),
  computer("vm-allow", "Lab VM", { ...cloud, selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true }),
  computer("vm-not-allowed", "Build VM", { ...cloud, selectable: false, unavailableCode: "computer_not_allowed" }),
  computer("remote-source", "Office Mac", { selectable: false, unavailableCode: "source_not_allowed" }),
  computer("no-folder", "Bench Mac", { selectable: false, unavailableCode: "nothing_shared" }),
  computer("org-off", "Spare Mac", { selectable: false, unavailableCode: "organization_off" }),
  computer("not-yet", "Preview VM", { ...cloud, selectable: false, unavailableCode: "not_available_yet" }),
  computer("unsupported", "Test VM", { ...cloud, selectable: false, unavailableCode: "unsupported" }),
  computer("older-offline", "Dormant Mac", { ...travel, id: "older-offline", name: "Dormant Mac", lastActiveAt: daysAgo(20) }),
];
const computers = [
  scratch, travel, ...hiddenComputers,
  computer("studio", "Studio Mac", { lastInteractedAt: daysAgo(0) }),
  computer("build-mac", "Build box"),
  computer("build-vm", "Build box", cloud),
  thisComputer, localSandbox,
];
const studioSandbox = computer("rdv_01j00000000000000000000001", "Studio Mac");
const studioNative = computer(`native:${studioSandbox.id}`, `${studioSandbox.name} · Native shell`, { native: true, lastActiveAt: null });

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): T {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const optionSelector = '[data-testid="composer-computer-option"]';
const addSelector = '[data-testid="composer-computer-add"]';
const sandboxSettingsSelector = '[data-testid="composer-computer-open-sandbox-settings"]';
const lockSelector = '[data-testid="composer-computer-lock"]';
const showMoreSelector = '[data-testid="composer-computer-show-more"]';
const inactiveHeadingSelector = '[data-testid="composer-computer-group-inactive"]';
const menuItemSelector = '[role="menuitem"], [role="menuitemradio"]';
const options = () => [...document.querySelectorAll<HTMLElement>(optionSelector)];
const option = (id: string) => element(`${optionSelector}[data-computer-id="${id}"]`);
const menu = () => element('[data-composer-computer-menu][role="menu"]');
const scroller = () => element(".overflow-y-auto", menu());
const description = (row: HTMLElement) => document.getElementById(row.getAttribute("aria-describedby") ?? "");
const differentiatorSelector = '[data-testid="composer-computer-differentiator"]';
const accessibleName = (row: HTMLElement) => row.getAttribute("aria-labelledby")?.split(" ")
  .map((id) => document.getElementById(id)?.textContent).join(" ");

function expectPinnedFooter(popup: HTMLElement) {
  const add = element(addSelector, popup);
  expect(popup.querySelectorAll(addSelector)).toHaveLength(1);
  expect(add.getAttribute("role")).toBe("menuitem");
  expect(add.getAttribute("aria-disabled")).not.toBe("true");
  expect(add.textContent).toBe("Add a computer…");
  expect(add.querySelector(".lucide-plus")).not.toBeNull();
  expect([...popup.querySelectorAll(menuItemSelector)].at(-1)).toBe(add);
  expect(scroller().contains(add)).toBe(false);
  const separator = element('[role="separator"]', popup);
  expect(popup.querySelectorAll('[role="separator"]')).toHaveLength(1);
  expect(add.previousElementSibling).toBe(separator);
  expect(separator.classList.contains("-mx-1.5")).toBe(true);
  expect(scroller().contains(separator)).toBe(false);
  return add;
}

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
}

async function press(target: EventTarget, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

async function mount(overrides: Partial<ComputerPickerProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  const onSelect = mock((_id: string) => {});
  const onAddComputer = mock(() => {});
  const onOpenChange = mock((_open: boolean) => {});
  const render = async (changes: Partial<ComputerPickerProps> = {}) => act(async () => {
    root.render(
      <TooltipProvider>
        <ComputerPicker computers={computers} selectedId="studio" now={now} onSelect={onSelect} onAddComputer={onAddComputer} onOpenChange={onOpenChange} {...overrides} {...changes} />
      </TooltipProvider>,
    );
  });
  await render();
  const trigger = element<HTMLButtonElement>('[data-testid="composer-computer-picker"]', host);
  const open = async () => {
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    return menu();
  };
  return { trigger, open, onSelect, onAddComputer, onOpenChange, render };
}

test("the trigger names the selected computer and the menu shows only available computers and recent offline ones", async () => {
  const { trigger, open, onOpenChange } = await mount();
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger.textContent).toBe("Studio Mac");
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Studio Mac");
  expect(trigger.dataset.computerSelected).toBe("studio");
  expect(trigger.querySelector(".lucide-laptop")).not.toBeNull();
  expect(trigger.querySelector(".bg-green-9, .bg-amber-9")).toBeNull();
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseenter")); });
  expect(element('[data-slot="tooltip-content"]').textContent).toBe("Runs on Studio Mac");

  const popup = await open();
  expect(popup.textContent).toContain("Run this chat on");
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(document.querySelector('[data-slot="tooltip-content"]:not([data-closed])')).toBeNull();
  expect(options().map((row) => row.dataset.computerId)).toEqual([
    "studio", THIS_COMPUTER_ID, "build-mac", "build-vm", LOCAL_SANDBOX_ID, "travel",
  ]);
  expect(new Set(options().map((row) => row.dataset.computerGroup))).toEqual(new Set(["available"]));
  expect(option("studio").getAttribute("role")).toBe("menuitemradio");
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(option("studio").textContent).toContain("Online");
  expect(option("build-mac").getAttribute("aria-checked")).toBe("false");
  expect(option(LOCAL_SANDBOX_ID).textContent).toContain("On this computer");
  expect(popup.textContent).not.toContain("Needs setup");
  expect(popup.textContent).not.toContain("not supported yet");
  for (const testId of ["composer-computer-action", "composer-computer-detail", "composer-computer-show-unsupported"]) {
    expect(popup.querySelector(`[data-testid="${testId}"]`)).toBeNull();
  }
  for (const { id, name } of hiddenComputers) {
    expect(popup.querySelector(`[data-computer-id="${id}"]`)).toBeNull();
    expect(popup.textContent).not.toContain(name);
  }
  expectPinnedFooter(popup);
});

test("the solid menu pins the heading, lock notice, and Add a computer around its scroller", async () => {
  const { open } = await mount({ lockedReason: busyReason, lockedCode: "busy" });
  const popup = await open();
  expect(popup.classList.contains("before:hidden")).toBe(true);
  expect(popup.classList.contains("bg-popover")).toBe(true);
  expect(popup.classList.contains("w-80")).toBe(true);
  expect(popup.classList.contains("bg-popover/70")).toBe(false);
  expect(popup.classList.contains("overflow-y-auto")).toBe(false);
  const list = scroller();
  const notice = element(lockSelector, popup);
  expect(list.previousElementSibling).toBe(notice);
  expect(notice.previousElementSibling?.textContent).toBe("Run this chat on");
  expect(list.contains(notice)).toBe(false);
  for (const row of options()) {
    expect(list.contains(row)).toBe(true);
    for (const token of ["min-h-9", "ps-2", "pe-2"]) expect(row.classList.contains(token)).toBe(true);
    expect(row.lastElementChild?.classList.contains("size-4")).toBe(true);
    expect(row.textContent).not.toContain(busyReason);
  }
  expectPinnedFooter(popup);
});

test.each([
  { connection: "connected", status: "OpenWork is connected", dotClass: "bg-green-9" },
  { connection: "disconnected", status: "OpenWork is not connected", dotClass: "bg-amber-9" },
] as const)("the trigger exposes $connection in the label, tooltip and dot", async ({ connection, status, dotClass }) => {
  const { trigger } = await mount({ connection, selectedId: THIS_COMPUTER_ID });
  expect(trigger.getAttribute("aria-label")).toBe(`Where this chat runs: This computer. ${status}.`);
  expect(element(`.${dotClass}`, trigger).getAttribute("aria-hidden")).toBe("true");
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseenter")); });
  expect(element('[data-slot="tooltip-content"]').textContent).toBe(`Runs on this computer · ${status}`);
});

test("a Cloud picker keeps the long machine name and offline status discoverable on narrow screens", async () => {
  const label = "Travel MacBook with the shared build and evaluation workspace";
  const { trigger } = await mount({
    computers: [{ ...travel, name: label }], selectedId: travel.id,
    unbound: { label, status: "Offline" },
  });
  const name = element("span.truncate", trigger);
  expect(name.textContent).toBe(label);
  expect(name.classList.contains("min-w-0")).toBe(true);
  expect(name.classList.contains("max-sm:sr-only")).toBe(false);
  expect(trigger.getAttribute("aria-label")).toBe("Choose computer");
  expect(trigger.getAttribute("aria-description")).toBe(`${label}. Offline`);
  const icon = element(".lucide-laptop", trigger);
  expect(element(".bg-amber-9", icon.parentElement!).getAttribute("aria-hidden")).toBe("true");
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseenter")); });
  expect(element('[data-slot="tooltip-content"]').textContent).toBe(`Runs on ${label} · Offline`);
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseleave")); });
});

test("the Cloud picker opens from the keyboard and Escape restores trigger focus", async () => {
  const { trigger, onSelect } = await mount({ unbound: { label: "Studio Mac" } });
  await act(async () => { trigger.focus(); });
  await press(trigger, "ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(menu().contains(document.activeElement)).toBe(true);
  await press(document.activeElement!, "Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(onSelect).not.toHaveBeenCalled();
});

test("Cloud setup rows expose why they cannot be selected", async () => {
  const { open, onSelect } = await mount({
    computers: computers.filter(({ id }) => id === "studio" || id === "remote-source"),
    unbound: { label: "Studio Mac" },
  });
  await open();
  const row = option("remote-source");
  expect(accessibleName(row)).toBe("Office Mac Not allowed");
  expect(row.getAttribute("aria-description")).toContain("Office Mac");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  await act(async () => { row.focus(); });
  await press(row, "Enter");
  expect(onSelect).not.toHaveBeenCalled();
});

test("hovering the trigger only shows the tooltip when the menu is closed", async () => {
  const { trigger, open } = await mount({ connection: "connected" });
  const hover = () => act(async () => { trigger.dispatchEvent(new MouseEvent("mouseenter")); });
  const tooltipSelector = '[data-slot="tooltip-content"]:not([data-closed])';
  await open();
  await hover();
  expect(document.querySelector(tooltipSelector)).toBeNull();
  await click(option("build-mac"));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseleave")); });
  await hover();
  expect(element(tooltipSelector).textContent).toBe("Runs on Studio Mac · OpenWork is connected");
});

test("same-name selectable options give the Mac and Daytona VM distinct labels", async () => {
  const { open } = await mount();
  await open();
  for (const id of ["build-mac", "build-vm"]) expect(option(id).textContent).toContain("Build box");
  expect(element(differentiatorSelector, option("build-mac")).textContent).toBe("Mac");
  expect(element(differentiatorSelector, option("build-vm")).textContent).toBe("Daytona VM");
  expect(document.querySelectorAll(differentiatorSelector)).toHaveLength(2);
});

test("a long selectable name yields width to the full differentiator, including the ID suffix", async () => {
  const name = "Lab VM for the shared build and evaluation workspace";
  const twins = ["lab-g3e4", "lab-r2f6"].map((id) => computer(id, name, cloud));
  const { open } = await mount({ computers: [thisComputer, ...twins] });
  await open();
  const row = option("lab-g3e4");
  const differentiator = element(differentiatorSelector, row);
  const text = "Daytona VM · ID ends in g3e4";
  expect(differentiator.textContent).toBe(text);
  expect(differentiator.title).toBe(text);
  expect(differentiator.classList.contains("shrink-0")).toBe(true);
  expect(differentiator.classList.contains("max-w-[60%]")).toBe(true);
  expect(differentiator.previousElementSibling?.classList.contains("flex-1")).toBe(true);
  expect(accessibleName(row)).toBe(`${name} ${text}`);
});

test("Show more only reveals older selectable computers and resets on reopen", async () => {
  const { open, onSelect, onOpenChange, trigger } = await mount();
  const popup = await open();
  const more = element(showMoreSelector);
  expect(more.getAttribute("role")).toBe("menuitem");
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.textContent).toBe("Show 1 more");
  expect(document.querySelector('[data-computer-id="scratch"]')).toBeNull();
  expect(document.querySelector(inactiveHeadingSelector)).toBeNull();
  await click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(element(inactiveHeadingSelector).textContent).toBe("Not recently active");
  for (const { name } of hiddenComputers) expect(popup.textContent).not.toContain(name);
  expectPinnedFooter(popup);
  const row = option("scratch");
  expect(row.getAttribute("aria-checked")).toBe("false");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  expect(row.textContent).toContain("Starts when needed");
  await click(row);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith("scratch");
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  await open();
  expect(element(showMoreSelector).getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[data-computer-id="scratch"]')).toBeNull();
});

test("the checked computer stays visible even if it was not recently active", async () => {
  const { open } = await mount({ selectedId: "scratch" });
  const popup = await open();
  expect(popup.querySelector(showMoreSelector)).toBeNull();
  expect(option("scratch").getAttribute("aria-checked")).toBe("true");
  expect(option("scratch").dataset.computerGroup).toBe("available");
});

test("same-name offline desktops show distinct inline labels and accessible names without becoming selectable", async () => {
  const twins = ["den-g3e4", "den-r2f6"].map((id) => computer(id, "Den laptop", {
    online: false, selectable: false, unavailableCode: "offline",
  }));
  const { open, onSelect, trigger } = await mount({ computers: [thisComputer, ...twins], selectedId: THIS_COMPUTER_ID });
  await open();
  for (const { id } of twins) {
    const row = option(id);
    const differentiator = element(differentiatorSelector, row);
    const key = `ID ends in ${id.slice(-4)}`;
    expect(differentiator.textContent).toBe(key);
    expect(differentiator.title).toBe(`Mac · ${key}`);
    expect(differentiator.classList.contains("truncate")).toBe(false);
    expect(differentiator.previousElementSibling?.classList.contains("shrink")).toBe(true);
    expect(differentiator.nextElementSibling?.textContent).toBe("Offline");
    expect(differentiator.nextElementSibling?.classList.contains("ms-auto")).toBe(true);
    expect(accessibleName(row)).toBe(`Den laptop Mac · ${key} Offline`);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await click(row);
  }
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

test("the recent offline row is muted, has no setup instructions, and cannot be selected", async () => {
  const { open, onSelect, trigger } = await mount({ computers: [thisComputer, travel], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  const row = option(travel.id);
  expect(row.getAttribute("role")).toBe("menuitemradio");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.hasAttribute("data-disabled")).toBe(false);
  expect(row.getAttribute("aria-describedby")).toBeNull();
  expect(popup.querySelector(".sr-only")).toBeNull();
  const status = element('[data-testid="composer-computer-reason"]', row);
  expect(status.textContent).toBe("Offline");
  expect(status.classList.contains("text-gray-11!")).toBe(true);
  expect(status.previousElementSibling?.classList.contains("text-gray-11!")).toBe(true);
  expect(row.querySelector("svg")?.classList.contains("text-gray-10!")).toBe(true);
  await click(row);
  for (const key of ["Enter", " "]) await press(row, key);
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(row.getAttribute("aria-checked")).toBe("false");
  expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("true");
});

test.each([
  { code: "busy", reason: busyReason, label: busyReason },
  { code: "unverified", reason: unverifiedReason, label: unverifiedReason },
  { code: "local_sandbox_required", reason: requiredReason, label: "Sandbox required by your organization" },
  { code: null, reason: busyReason, label: busyReason },
] as const)("a $code lock keeps the status and Add a computer available, but disables other computers", async ({ code, reason, label }) => {
  const { open, onSelect } = await mount({ lockedReason: reason, lockedCode: code, onOpenSandboxSettings: mock(() => {}) });
  const popup = await open();
  expect(popup.querySelectorAll('[role="status"]')).toHaveLength(1);
  const notice = element(lockSelector, popup);
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.textContent).toBe(label);
  expect(notice.querySelector(".lucide-lock")).not.toBeNull();
  expect(notice.title).toBe(reason);
  const lockDescription = description(popup);
  expect(lockDescription?.classList.contains("sr-only")).toBe(true);
  expect(lockDescription?.textContent).toBe(reason);
  if (code === "local_sandbox_required") expect(notice.getAttribute("aria-description")).toBe(reason);
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  expectPinnedFooter(popup);
  await click(element(showMoreSelector));
  expect(options()).toHaveLength(7);
  for (const row of options()) {
    const blocked = row.dataset.computerId !== "studio";
    expect(row.getAttribute("aria-disabled") === "true").toBe(blocked);
    expect(row.hasAttribute("data-disabled")).toBe(blocked);
    expect(description(row)).toBe(blocked ? lockDescription : null);
  }
  await click(option("scratch"));
  expect(onSelect).not.toHaveBeenCalled();
});

test("the optional sandbox lock offers settings and keeps the Add a computer footer", async () => {
  const onOpenSandboxSettings = mock(() => {});
  const { trigger, open } = await mount({
    lockedCode: "local_sandbox", selectedId: THIS_COMPUTER_ID, lockedReason: sandboxToolsReason, onOpenSandboxSettings,
  });
  const popup = await open();
  const notice = element(lockSelector, popup);
  const settings = element(sandboxSettingsSelector, notice);
  expect(notice.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
  expect(popup.querySelector('[role="status"]')).toBeNull();
  expect(description(popup)?.textContent).toBe(sandboxToolsReason);
  expect(description(popup)?.classList.contains("sr-only")).toBe(true);
  expect(settings.getAttribute("role")).toBe("menuitem");
  expect(settings.getAttribute("aria-disabled")).not.toBe("true");
  expect(settings.textContent).toContain("OpenWork Sandbox is on");
  expect(settings.textContent).toContain("Sandbox settings");
  expect(settings.getAttribute("aria-description")).toBe(sandboxToolsReason);
  expect(settings.title).toBe(sandboxToolsReason);
  expectPinnedFooter(popup);
  await click(settings);
  expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("under a plain sandbox lock a selectable computer asks to switch from sandbox", async () => {
  const onSwitchFromSandbox = mock((_id: string) => {});
  const { trigger, open, onSelect } = await mount({
    lockedCode: "local_sandbox", selectedId: THIS_COMPUTER_ID, lockedReason: sandboxToolsReason, onSwitchFromSandbox,
  });
  const popup = await open();
  expect(element(lockSelector, popup).getAttribute("role")).toBe("status");
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  expect(option("studio").getAttribute("aria-disabled")).not.toBe("true");
  await click(option("studio"));
  expect(onSwitchFromSandbox).toHaveBeenCalledTimes(1);
  expect(onSwitchFromSandbox).toHaveBeenCalledWith("studio");
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("the same chat picks Native shell separately from a sandbox and only after explicit confirmation", async () => {
  const { open, trigger, onSelect, render } = await mount({
    computers: [thisComputer, studioSandbox, studioNative], selectedId: studioSandbox.id,
  });
  const dialog = () => element('[role="alertdialog"]');
  const confirm = () => element<HTMLButtonElement>('[data-slot="alert-dialog-action"]', dialog());
  const cancel = () => element<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]', dialog());
  await open();
  const nativeRow = option(studioNative.id);
  expect(accessibleName(option(studioSandbox.id))).toBe("Studio Mac Sandbox Online");
  expect(accessibleName(nativeRow)).toBe("Studio Mac Native shell Online");
  expect(nativeRow.querySelector(".lucide-terminal")).not.toBeNull();
  expect(option(studioSandbox.id).getAttribute("aria-checked")).toBe("true");
  await act(async () => nativeRow.focus());
  await press(nativeRow, "Enter");
  expect(dialog().textContent).toContain("Use native shell on Studio Mac?");
  expect(dialog().textContent).toContain("outside the sandbox");
  expect(dialog().textContent).toContain("read, change or delete files and use the network");
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.dataset.computerSelected).toBe(studioSandbox.id);
  expect(document.activeElement).toBe(cancel());
  await press(cancel(), "Escape");
  expect(document.activeElement).toBe(trigger);
  expect(onSelect).not.toHaveBeenCalled();

  await open();
  await click(option(studioNative.id));
  await click(confirm());
  expect(onSelect.mock.calls).toEqual([[studioNative.id]]);
  await render({ selectedId: studioNative.id });
  expect(trigger.textContent).toBe("Studio MacNative shell");
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Studio Mac (Native shell)");
  expect(trigger.querySelector(".lucide-terminal")).not.toBeNull();

  await open();
  expect(option(studioNative.id).getAttribute("aria-checked")).toBe("true");
  await click(option(studioSandbox.id));
  expect(onSelect.mock.calls).toEqual([[studioNative.id], [studioSandbox.id]]);
});

test("an optional local sandbox lock never makes Native shell a Turn off and switch choice", async () => {
  const onSwitchFromSandbox = mock((_id: string) => {});
  const { open, onSelect } = await mount({
    computers: [thisComputer, studioSandbox, studioNative], selectedId: THIS_COMPUTER_ID,
    lockedCode: "local_sandbox", lockedReason: sandboxToolsReason, onSwitchFromSandbox,
  });
  await open();
  const row = option(studioNative.id);
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.getAttribute("aria-description")).toBe("Native shell is unavailable while OpenWork Sandbox is on.");
  await click(row);
  await press(row, "Enter");
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await click(option(studioSandbox.id));
  expect(onSwitchFromSandbox.mock.calls).toEqual([[studioSandbox.id]]);
});

test("a revoked Native shell grant cannot be confirmed after the picker refreshes", async () => {
  const { open, render, onSelect } = await mount({
    computers: [thisComputer, studioSandbox, studioNative], selectedId: studioSandbox.id,
  });
  await open();
  await click(option(studioNative.id));
  await render({ computers: [thisComputer, studioSandbox] });
  const dialog = element('[role="alertdialog"]');
  const confirm = element<HTMLButtonElement>('[data-slot="alert-dialog-action"]', dialog);
  expect(dialog.textContent).toContain("Native shell access is no longer available");
  expect(confirm.disabled).toBe(true);
  await click(confirm);
  expect(onSelect).not.toHaveBeenCalled();
});

test("a rotated Native shell grant can reselect the same computer only after confirmation", async () => {
  const { open, trigger, render, onSelect } = await mount({
    computers: [thisComputer, studioSandbox, studioNative], selectedId: studioNative.id,
  });
  const rotated = { ...studioNative, requiresReselection: true as const };
  await render({ computers: [thisComputer, studioSandbox, rotated] });
  expect(trigger.textContent).toContain("Choose again");
  expect(trigger.dataset.computerSelected).toBe(studioNative.id);
  expect(trigger.getAttribute("aria-description")).toContain("Native shell access changed");
  await open();
  const row = option(studioNative.id);
  expect(accessibleName(row)).toBe("Studio Mac Native shell Choose again");
  expect(row.getAttribute("aria-checked")).toBe("false");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  expect(onSelect).not.toHaveBeenCalled();
  await click(row);
  expect(onSelect).not.toHaveBeenCalled();
  await click(element('[data-slot="alert-dialog-action"]', element('[role="alertdialog"]')));
  expect(onSelect.mock.calls).toEqual([[studioNative.id]]);

  await render({ computers: [thisComputer, studioSandbox, studioNative] });
  expect(trigger.textContent).not.toContain("Choose again");
  await open();
  expect(option(studioNative.id).getAttribute("aria-checked")).toBe("true");
});

test("a selected offline Native shell stays named and checked without becoming selectable", async () => {
  const reason = "That computer's native shell is no longer available to you.";
  const offlineNative = { ...studioNative, online: false, selectable: false, unavailableCode: "offline" as const, unavailableReason: reason };
  const { open, trigger, onSelect } = await mount({
    computers: [thisComputer, studioSandbox, offlineNative], selectedId: offlineNative.id,
  });
  expect(trigger.textContent).toContain("Native shell");
  expect(trigger.getAttribute("aria-description")).toContain("Offline");
  await open();
  const row = option(studioNative.id);
  expect(row.getAttribute("aria-checked")).toBe("true");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.getAttribute("aria-description")).toBe(reason);
  await click(row);
  expect(onSelect).not.toHaveBeenCalled();
});

test("sandbox-only mode checks Local sandbox, not This computer", async () => {
  const { trigger, open } = await mount({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox", lockedReason: t("composer.computer_picker_lock_sandbox_only"),
  });
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Local sandbox");
  await open();
  expect(option(LOCAL_SANDBOX_ID).getAttribute("aria-checked")).toBe("true");
  expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("false");
});

test("loading reserves space with skeletons while Add a computer stays enabled", async () => {
  const { open } = await mount({ computers: [], selectedId: null, loading: true });
  const popup = await open();
  expect(element('[role="status"]', popup).textContent).toBe("Loading your computers…");
  expect(scroller().querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(options()).toHaveLength(0);
  expectPinnedFooter(popup);
});

test("a load error offers Retry without closing the menu and keeps Add a computer available", async () => {
  const onRetry = mock(() => {});
  const { open, trigger } = await mount({ computers: [], selectedId: null, error: "Network request failed", onRetry });
  const popup = await open();
  expect(element('[role="alert"]', popup).textContent).toBe("OpenWork couldn't load your computers.");
  const retry = element<HTMLButtonElement>('button[role="menuitem"]', popup);
  expect(retry.textContent).toBe("Try again");
  expectPinnedFooter(popup);
  await click(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

test("only this computer shows just its checked option and Add a computer, which closes without selecting", async () => {
  const { open, trigger, onAddComputer, onSelect, onOpenChange } = await mount({ computers: [thisComputer], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  const add = expectPinnedFooter(popup);
  const current = option(THIS_COMPUTER_ID);
  expect([...popup.querySelectorAll(menuItemSelector)]).toEqual([current, add]);
  expect(current.getAttribute("aria-checked")).toBe("true");
  expect(popup.textContent).not.toContain("No other computers yet");
  await click(add);
  expect(onAddComputer).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("ArrowDown from the last computer reaches Add a computer, Enter opens setup, and Escape restores trigger focus", async () => {
  const { open, trigger, onAddComputer, onSelect } = await mount({ computers: [thisComputer, travel], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  await act(async () => { option(travel.id).focus(); });
  await press(option(travel.id), "ArrowDown");
  const add = expectPinnedFooter(popup);
  expect(document.activeElement).toBe(add);
  await press(add, "Enter");
  expect(onAddComputer).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  const reopened = await open();
  await act(async () => { option(travel.id).focus(); });
  await press(option(travel.id), "ArrowDown");
  await press(element(addSelector, reopened), "Escape");
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(onAddComputer).toHaveBeenCalledTimes(1);
});

test("pending keeps the named trigger and spinner, with only Add a computer still actionable", async () => {
  const onSwitchFromSandbox = mock((_id: string) => {});
  const onOpenSandboxSettings = mock(() => {});
  const onRetry = mock(() => {});
  const { trigger, open, onSelect, onAddComputer } = await mount({
    pending: true, lockedCode: "local_sandbox", lockedReason: sandboxToolsReason, error: "Network request failed",
    onSwitchFromSandbox, onOpenSandboxSettings, onRetry,
  });
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Studio Mac");
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(trigger.querySelector(".lucide-loader-circle")).not.toBeNull();
  expect(trigger.querySelector(".lucide-laptop")).toBeNull();
  const popup = await open();
  const add = expectPinnedFooter(popup);
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(option("studio").hasAttribute("data-disabled")).toBe(false);
  for (const row of popup.querySelectorAll<HTMLElement>(menuItemSelector)) {
    if (row === add || row.dataset.computerId === "studio") continue;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await click(row);
  }
  for (const callback of [onSelect, onSwitchFromSandbox, onOpenSandboxSettings, onRetry]) expect(callback).not.toHaveBeenCalled();
  expect(element(showMoreSelector).getAttribute("aria-expanded")).toBe("false");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await click(add);
  expect(onAddComputer).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("an unknown selection keeps its ID and is named Another computer", async () => {
  const { trigger } = await mount({ selectedId: "unknown" });
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Another computer");
  expect(trigger.dataset.computerSelected).toBe("unknown");
  expect(trigger.querySelector(".lucide-monitor")).not.toBeNull();
});

test("choosing the already selected computer keeps the menu open without selecting it again", async () => {
  const { trigger, open, onSelect } = await mount();
  await open();
  await click(option("studio"));
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(onSelect).not.toHaveBeenCalled();
});
