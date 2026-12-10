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
const offlineReason = "Not ready to take work. Open OpenWork on Travel MacBook, check that it is signed in and online, then try again.";
const busyReason = "Wait for this chat to finish before changing where it runs.";
const requiredReason = t("composer.computer_picker_lock_sandbox_required_detail");
const sandboxToolsReason = t("composer.computer_picker_lock_sandbox_tools");
const devicesInstruction = 'Not allowed yet. In Settings > Devices, edit this computer and turn on "Allow my OpenWork apps to access this entire computer".';

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin",
    host: null, online: true, lastActiveAt: daysAgo(1), lastInteractedAt: null,
    selectable: true, canAllowAccess: false, unavailableReason: null, ...overrides,
  };
}

const thisComputer = computer(THIS_COMPUTER_ID, "This computer", { kind: "this_computer", lastActiveAt: daysAgo(0) });
const localSandbox = computer(LOCAL_SANDBOX_ID, "Local sandbox", { kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" });
const scratch = computer("scratch", "Scratch VM", { kind: "cloud_sandbox", provider: "daytona", platform: "linux", online: false, lastActiveAt: daysAgo(10) });
const lab = computer("lab", "Lab VM", { kind: "cloud_sandbox", provider: "workbot", platform: "linux", selectable: false, unavailableCode: "owner_app_only" });
const travel = computer("travel", "Travel MacBook", { online: false, lastActiveAt: daysAgo(2), selectable: false, unavailableCode: "offline" });
const computers = [
  scratch, lab, travel,
  computer("studio", "Studio Mac", { lastInteractedAt: daysAgo(0) }),
  computer("build-mac", "Build box"),
  computer("build-vm", "Build box", { kind: "cloud_sandbox", provider: "daytona", platform: "linux" }),
  thisComputer, localSandbox,
];
const allowVm = computer("allow", "Build box", { kind: "cloud_sandbox", selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true });
const settingsVm = computer("settings", "Lab VM", { kind: "cloud_sandbox", selectable: false, unavailableCode: "computer_not_allowed" });

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): T {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const optionSelector = '[data-testid="composer-computer-option"]';
const actionSelector = '[data-testid="composer-computer-action"]';
const sandboxSettingsSelector = '[data-testid="composer-computer-open-sandbox-settings"]';
const lockSelector = '[data-testid="composer-computer-lock"]';
const detailSelector = '[data-testid="composer-computer-detail"]';
const showMoreSelector = '[data-testid="composer-computer-show-more"]';
const showUnsupportedSelector = '[data-testid="composer-computer-show-unsupported"]';
const options = () => [...document.querySelectorAll<HTMLElement>(optionSelector)];
const option = (id: string) => element(`${optionSelector}[data-computer-id="${id}"]`);
const groupHeading = (group: "needs-setup" | "inactive") => `[data-testid="composer-computer-group-${group}"]`;
const menu = () => element('[data-composer-computer-menu][role="menu"]');
const scroller = () => element(".overflow-y-auto", menu());
const description = (row: HTMLElement) => document.getElementById(row.getAttribute("aria-describedby") ?? "");
const reasonLabel = (row: HTMLElement) => element('[data-testid="composer-computer-reason"]', row);
const differentiatorSelector = '[data-testid="composer-computer-differentiator"]';
const accessibleName = (row: HTMLElement) => row.getAttribute("aria-labelledby")?.split(" ")
  .map((id) => document.getElementById(id)?.textContent).join(" ");

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
}

async function mount(overrides: Partial<ComputerPickerProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  const onSelect = mock((_id: string) => {});
  const onOpenChange = mock((_open: boolean) => {});
  const update = (changes: Partial<ComputerPickerProps> = {}) => act(async () => {
    root.render(
      <TooltipProvider>
        <ComputerPicker computers={computers} selectedId="studio" now={now} onSelect={onSelect} onOpenChange={onOpenChange} {...overrides} {...changes} />
      </TooltipProvider>,
    );
  });
  await update();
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
  return { trigger, open, update, onSelect, onOpenChange };
}

test("the trigger names the selected computer and the menu lists available options first", async () => {
  const { trigger, open, onOpenChange } = await mount();
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger.textContent).toBe("");
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Studio Mac");
  expect(trigger.dataset.computerSelected).toBe("studio");
  expect(trigger.querySelector(".lucide-laptop")).not.toBeNull();
  expect(trigger.querySelector(".bg-green-9, .bg-amber-9")).toBeNull();
  await act(async () => { trigger.dispatchEvent(new MouseEvent("mouseenter")); });
  expect(element('[data-slot="tooltip-content"]').textContent).toBe("Runs on Studio Mac");

  expect((await open()).textContent).toContain("Run this chat on");
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(document.querySelector('[data-slot="tooltip-content"]:not([data-closed])')).toBeNull();
  expect(options().map((row) => row.dataset.computerId)).toEqual([
    "studio", THIS_COMPUTER_ID, "build-mac", "build-vm", LOCAL_SANDBOX_ID, "travel",
  ]);
  expect(options().map((row) => row.dataset.computerGroup)).toEqual([
    "available", "available", "available", "available", "available", "needs_setup",
  ]);
  expect(option("studio").getAttribute("role")).toBe("menuitemradio");
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(option("studio").textContent).toContain("Online");
  expect(option("build-mac").getAttribute("aria-checked")).toBe("false");
  expect(option(LOCAL_SANDBOX_ID).textContent).toContain("On this computer");
});

test("only the options scroll inside the solid menu", async () => {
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
    expect(row.classList.contains("min-h-9")).toBe(true);
    expect(row.classList.contains("ps-2")).toBe(true);
    expect(row.classList.contains("pe-2")).toBe(true);
    expect(row.lastElementChild?.classList.contains("size-4")).toBe(true);
    expect(row.textContent).not.toContain(offlineReason);
    expect(row.textContent).not.toContain(busyReason);
  }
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

test("same-name options give the Mac and Daytona VM distinct labels", async () => {
  const { open } = await mount();
  await open();
  for (const id of ["build-mac", "build-vm"]) expect(option(id).textContent).toContain("Build box");
  expect(element(differentiatorSelector, option("build-mac")).textContent).toBe("Mac");
  expect(element(differentiatorSelector, option("build-vm")).textContent).toBe("Daytona VM");
  expect(document.querySelectorAll(differentiatorSelector)).toHaveLength(2);
});

test("same-name computers keep their distinct labels next to statuses and actions", async () => {
  const copies = ["lab-g3e4", "lab-r2f6", "lab-t6s5"].map((id) => computer(id, "Lab VM", {
    ...allowVm, id, name: "Lab VM", provider: "daytona",
    unavailableCode: id.endsWith("t6s5") ? "offline" : "computer_not_allowed",
    canAllowAccess: !id.endsWith("t6s5"),
  }));
  const { open } = await mount({ computers: [thisComputer, ...copies], onAllowAccess: mock((_id: string) => {}) });
  const popup = await open();
  const actionLabels = new Set<string | null>();
  const actionNames = new Set<string | undefined>();
  for (const { id, canAllowAccess } of copies) {
    const row = element(`[data-computer-id="${id}"]`, popup);
    const key = `ID ends in ${id.slice(-4)}`;
    const full = `Daytona VM · ${key}`;
    const differentiator = element(differentiatorSelector, row);
    const name = differentiator.previousElementSibling;
    const caption = differentiator.nextElementSibling;
    expect(differentiator.textContent).toBe(key);
    expect(differentiator.title).toBe(full);
    expect(differentiator.classList.contains("truncate")).toBe(false);
    expect(differentiator.classList.contains("shrink-0")).toBe(true);
    expect(differentiator.classList.contains("whitespace-nowrap")).toBe(true);
    expect(name?.textContent).toBe("Lab VM");
    for (const token of ["min-w-0", "shrink", "truncate"]) expect(name?.classList.contains(token)).toBe(true);
    expect(caption?.textContent).toBe(canAllowAccess ? "Allow access" : "Offline");
    expect(caption?.classList.contains("ms-auto")).toBe(true);
    expect(caption?.classList.contains("shrink-0")).toBe(true);
    expect(accessibleName(row)).toBe(`Lab VM ${full} ${canAllowAccess ? "Allow access" : "Offline"}`);
    if (canAllowAccess) {
      expect(row.getAttribute("role")).toBe("menuitem");
      actionLabels.add(differentiator.textContent);
      actionNames.add(accessibleName(row));
    }
  }
  expect(actionLabels.size).toBe(2);
  expect(actionNames.size).toBe(2);
});

test("a long name yields width to the full selectable differentiator, including its ID suffix", async () => {
  const name = "Lab VM for the shared build and evaluation workspace";
  const twins = ["lab-g3e4", "lab-r2f6"].map((id) => computer(id, name, { kind: "cloud_sandbox", provider: "daytona" }));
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

test("an inactive computer is initially hidden, stays selectable, and collapses again on reopen", async () => {
  const { open, onSelect, onOpenChange, trigger } = await mount();
  await open();
  const more = element(showMoreSelector);
  expect(more.getAttribute("role")).toBe("menuitem");
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.textContent).toBe("Show 1 more");
  expect(document.querySelector('[data-computer-id="scratch"]')).toBeNull();
  expect(document.querySelector(groupHeading("inactive"))).toBeNull();
  await click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(element(groupHeading("inactive")).textContent).toBe("Not recently active");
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

test("an unsupported computer stays hidden until expanded and cannot be selected", async () => {
  const { open, onSelect, trigger } = await mount();
  await open();
  const more = element(showUnsupportedSelector);
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.textContent).toBe("1 not supported yet");
  expect(document.querySelector('[data-computer-id="lab"]')).toBeNull();
  await click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  const row = option("lab");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(reasonLabel(row).textContent).toBe("Not supported");
  expect(description(row)?.textContent).toBe("Lab VM can't run chats from this app yet.");
  await click(row);
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await click(option("build-mac"));
  await open();
  expect(element(showUnsupportedSelector).getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[data-computer-id="lab"]')).toBeNull();
});

test("a needs-setup option is announced as disabled but explains why on click, focus, and hover", async () => {
  const { open, onSelect, trigger } = await mount();
  const popup = await open();
  const row = option("travel");
  const label = element(groupHeading("needs-setup"));
  expect(label.textContent).toBe("Needs setup");
  expect(row.closest('[data-slot="dropdown-menu-group"]')?.getAttribute("aria-labelledby")).toBe(label.id);
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.hasAttribute("data-disabled")).toBe(false);
  expect(label.classList.contains("py-1.5")).toBe(true);
  expect(label.classList.contains("text-gray-11")).toBe(true);
  expect(reasonLabel(row).textContent).toBe("Offline");
  expect(reasonLabel(row).classList.contains("text-gray-11!")).toBe(true);
  expect(row.querySelector("svg")?.classList.contains("text-gray-10!")).toBe(true);
  expect(row.textContent).not.toContain(offlineReason);
  expect(description(row)?.textContent).toBe(offlineReason);
  expect(description(row)?.classList.contains("sr-only")).toBe(true);
  expect(row.contains(description(row))).toBe(false);
  expect(popup.querySelector(detailSelector)).toBeNull();
  await click(row);
  const detail = element(detailSelector, popup);
  expect(detail.textContent).toBe(offlineReason);
  expect(detail.getAttribute("aria-hidden")).toBe("true");
  expect(scroller().contains(detail)).toBe(false);
  for (const token of ["-mx-1.5", "-mb-1.5", "px-3.5", "text-gray-11"]) expect(detail.classList.contains(token)).toBe(true);
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await act(async () => { option("studio").focus(); });
  expect(popup.querySelector(detailSelector)).toBeNull();
  await act(async () => { row.focus(); });
  expect(element(detailSelector, popup).textContent).toBe(offlineReason);
  await act(async () => { option("studio").focus(); });
  await act(async () => { row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
  expect(element(detailSelector, popup).textContent).toBe(offlineReason);
});

test("arrows highlight a disabled needs-setup option; Enter and Space leave the selection and menu unchanged", async () => {
  const { open, onSelect, trigger } = await mount({ computers: [thisComputer, travel], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  const press = async (target: EventTarget, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await press(popup, "Home");
  expect(document.activeElement).toBe(option(THIS_COMPUTER_ID));
  await press(option(THIS_COMPUTER_ID), "ArrowDown");
  expect(document.activeElement).toBe(option("travel"));
  expect(element(detailSelector, popup).textContent).toBe(offlineReason);
  for (const key of ["Enter", " "]) {
    await press(option("travel"), key);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(option("travel").getAttribute("aria-checked")).toBe("false");
    expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("true");
    expect(onSelect).not.toHaveBeenCalled();
  }
});

test("details disappear when a highlighted row collapses, moves to a hidden section, or is removed", async () => {
  const { open, update } = await mount({ computers: [thisComputer, lab, travel] });
  const popup = await open();
  const unsupported = element(showUnsupportedSelector, popup);
  await click(unsupported);
  await act(async () => { option(lab.id).focus(); });
  expect(element(detailSelector, popup).textContent).toContain("Lab VM");
  await click(unsupported);
  expect(popup.querySelector(detailSelector)).toBeNull();

  await act(async () => { option(travel.id).focus(); });
  expect(element(detailSelector, popup).textContent).toBe(offlineReason);
  await update({ computers: [thisComputer, { ...travel, lastActiveAt: daysAgo(5) }] });
  expect(popup.querySelector(`[data-computer-id="${travel.id}"]`)).toBeNull();
  expect(popup.querySelector(detailSelector)).toBeNull();
  await click(element(showMoreSelector, popup));
  await act(async () => { option(travel.id).focus(); });
  expect(element(detailSelector, popup).textContent).toBe(offlineReason);
  await update({ computers: [thisComputer] });
  expect(popup.querySelector(detailSelector)).toBeNull();
});

test.each([
  { computer: allowVm, action: "allow_access", label: "Allow access", handler: "allow" },
  { computer: settingsVm, action: "devices_settings", label: "Open settings", handler: "settings" },
  { computer: allowVm, action: "devices_settings", label: "Open settings", handler: "fallback" },
] as const)("$handler access renders a plain per-computer action without selection", async ({ computer, action, label, handler }) => {
  const onOpenDevicesSettings = mock(() => {});
  const onAllowAccess = mock((_id: string) => {});
  const { trigger, open, onSelect } = await mount({
    computers: [thisComputer, computer], selectedId: THIS_COMPUTER_ID,
    onOpenDevicesSettings, onAllowAccess: handler === "fallback" ? undefined : onAllowAccess,
  });
  const popup = await open();
  const item = element(actionSelector, popup);
  expect(item.getAttribute("role")).toBe("menuitem");
  expect(item.hasAttribute("aria-checked")).toBe(false);
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  expect(item.closest('[data-slot="dropdown-menu-radio-group"]')?.getAttribute("role")).toBe("group");
  expect(item.dataset.computerAction).toBe(action);
  expect(item.textContent).toContain(label);
  expect(item.textContent).toContain(computer.name);
  const instruction = handler === "allow"
    ? 'Not allowed yet. Choose "Allow access" to let your OpenWork apps use this computer.' : devicesInstruction;
  expect(description(item)?.textContent).toBe(instruction);
  await act(async () => { item.focus(); });
  expect(element(detailSelector, popup).textContent).toBe(instruction);
  await click(item);
  if (handler === "allow") {
    expect(onAllowAccess).toHaveBeenCalledTimes(1);
    expect(onAllowAccess).toHaveBeenCalledWith(computer.id);
    expect(onOpenDevicesSettings).not.toHaveBeenCalled();
  } else {
    expect(onAllowAccess).not.toHaveBeenCalled();
    expect(onOpenDevicesSettings).toHaveBeenCalledTimes(1);
  }
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("computers with missing action handlers are disabled options", async () => {
  const { open, onSelect } = await mount({ computers: [thisComputer, allowVm, settingsVm], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  expect(popup.querySelector(actionSelector)).toBeNull();
  for (const computer of [allowVm, settingsVm]) {
    const row = option(computer.id);
    expect(row.getAttribute("role")).toBe("menuitemradio");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(reasonLabel(row).textContent).toBe("Not allowed");
    expect(description(row)?.textContent).toBe(devicesInstruction);
    await click(row);
    expect(element(detailSelector, popup).textContent).toBe(devicesInstruction);
  }
  expect(onSelect).not.toHaveBeenCalled();
});

test.each([
  { code: "busy", reason: busyReason, label: busyReason },
  { code: "local_sandbox_required", reason: requiredReason, label: "Sandbox required by your organization" },
] as const)("a $code lock shows a pinned status and disables other options", async ({ code, reason, label }) => {
  const { open, onSelect } = await mount({
    computers: [...computers, allowVm], lockedReason: reason, lockedCode: code,
    onOpenSandboxSettings: mock(() => {}), onAllowAccess: mock((_id: string) => {}),
  });
  const popup = await open();
  expect(popup.querySelectorAll('[role="status"]')).toHaveLength(1);
  const notice = element(lockSelector, popup);
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.textContent).toBe(label);
  expect(notice.querySelector(".lucide-lock")).not.toBeNull();
  const lockDescription = description(popup);
  expect(lockDescription?.classList.contains("sr-only")).toBe(true);
  expect(lockDescription?.textContent).toBe(reason);
  expect(notice.querySelector(".truncate")).toBeNull();
  if (code === "local_sandbox_required") {
    expect(notice.getAttribute("aria-description")).toBe(reason);
    expect(notice.title).toBe(reason);
  }
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  expect(popup.querySelector(actionSelector)).toBeNull();
  await click(element(showMoreSelector));
  await click(element(showUnsupportedSelector));
  expect(options()).toHaveLength(computers.length + 1);
  for (const row of options()) {
    const blocked = row.dataset.computerId !== "studio";
    expect(row.getAttribute("aria-disabled") === "true").toBe(blocked);
    expect(row.hasAttribute("data-disabled")).toBe(blocked);
    if (blocked) expect(description(row)).toBe(lockDescription);
  }
  for (const id of ["scratch", allowVm.id]) {
    await act(async () => { option(id).focus(); });
    expect(element(detailSelector, popup).textContent).toBe(reason);
  }
  await click(option("scratch"));
  expect(onSelect).not.toHaveBeenCalled();
});

test("the optional sandbox lock offers the settings action in its notice", async () => {
  const onOpenSandboxSettings = mock(() => {});
  const { trigger, open } = await mount({
    lockedCode: "local_sandbox", selectedId: THIS_COMPUTER_ID,
    lockedReason: sandboxToolsReason, onOpenSandboxSettings,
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
  await act(async () => { settings.focus(); });
  expect(element(detailSelector, popup).textContent).toBe(sandboxToolsReason);
  await act(async () => { option(THIS_COMPUTER_ID).focus(); });
  expect(popup.querySelector(detailSelector)).toBeNull();
  await click(settings);
  expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("under a plain sandbox lock a selectable computer asks to switch from sandbox", async () => {
  const onSwitchFromSandbox = mock((_id: string) => {});
  const { trigger, open, onSelect } = await mount({
    lockedCode: "local_sandbox", selectedId: THIS_COMPUTER_ID,
    lockedReason: sandboxToolsReason, onSwitchFromSandbox,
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

test("sandbox-only mode checks Local sandbox, not This computer", async () => {
  const { trigger, open } = await mount({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox",
    lockedReason: t("composer.computer_picker_lock_sandbox_only"),
  });
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Local sandbox");
  await open();
  expect(option(LOCAL_SANDBOX_ID).getAttribute("aria-checked")).toBe("true");
  expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("false");
});

test("an empty loading menu preserves row space with skeletons and announces loading", async () => {
  const { open } = await mount({ computers: [], selectedId: null, loading: true });
  const popup = await open();
  expect(element('[role="status"]', popup).textContent).toBe("Loading your computers…");
  expect(scroller().querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(options()).toHaveLength(0);
});

test("a load error shows a readable alert with a retry button when offered", async () => {
  const onRetry = mock(() => {});
  const { open, trigger } = await mount({ computers: [], selectedId: null, error: "Network request failed", onRetry });
  const popup = await open();
  expect(element('[role="alert"]', popup).textContent).toBe("OpenWork couldn't load your computers.");
  const retry = element<HTMLButtonElement>('button[role="menuitem"]', popup);
  expect(retry.textContent).toBe("Try again");
  await click(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

test("only this computer keeps its option and gives a quiet empty-state hint inside the scroller", async () => {
  const { open } = await mount({ computers: [thisComputer], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  expect(options()).toHaveLength(1);
  expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("true");
  expect(scroller().textContent).toContain("No other computers yet. Open OpenWork on another computer and sign in with the same account.");
  for (const selector of [groupHeading("needs-setup"), groupHeading("inactive"), showMoreSelector, showUnsupportedSelector, '[role="separator"]']) {
    expect(popup.querySelector(selector)).toBeNull();
  }
});

test("pending keeps the named trigger and spinner, disabling selection and every action", async () => {
  const onSwitchFromSandbox = mock((_id: string) => {});
  const onOpenSandboxSettings = mock(() => {});
  const onAllowAccess = mock((_id: string) => {});
  const onOpenDevicesSettings = mock(() => {});
  const onRetry = mock(() => {});
  const { trigger, open, onSelect } = await mount({
    pending: true, lockedCode: "local_sandbox", lockedReason: sandboxToolsReason,
    computers: [...computers, allowVm, settingsVm], error: "Network request failed",
    onSwitchFromSandbox, onOpenSandboxSettings, onAllowAccess, onOpenDevicesSettings, onRetry,
  });
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Studio Mac");
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(trigger.querySelector(".lucide-loader-circle")).not.toBeNull();
  expect(trigger.querySelector(".lucide-laptop")).toBeNull();
  const popup = await open();
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(option("studio").hasAttribute("data-disabled")).toBe(false);
  for (const row of popup.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')) {
    if (row.dataset.computerId === "studio") continue;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await click(row);
  }
  for (const callback of [onSelect, onSwitchFromSandbox, onOpenSandboxSettings, onAllowAccess, onOpenDevicesSettings, onRetry]) {
    expect(callback).not.toHaveBeenCalled();
  }
  expect(element(showMoreSelector).getAttribute("aria-expanded")).toBe("false");
  expect(element(showUnsupportedSelector).getAttribute("aria-expanded")).toBe("false");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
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
