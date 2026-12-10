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
const previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  if (previousActEnvironment) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
  else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  if (ownsDom) await GlobalRegistrator.unregister();
});

const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of cleanup.splice(0)) dispose(); });
});

const now = Date.parse("2026-12-08T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
const oldLockReason = "This chat can't run on another computer while the local sandbox is enabled for this folder.";
const toolsReason = t("composer.computer_picker_lock_sandbox_tools");
const onlyReason = t("composer.computer_picker_lock_sandbox_only");

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin",
    host: null, online: true, lastActiveAt: daysAgo(0), lastInteractedAt: null,
    selectable: true, unavailableReason: null, ...overrides,
  };
}

const studio = computer(THIS_COMPUTER_ID, "Studio Mac", { kind: "this_computer" });
const sandbox = computer(LOCAL_SANDBOX_ID, "Local sandbox", { kind: "local_sandbox", provider: "microsandbox" });
const laptop = computer("work-laptop", "Work laptop", {
  selectable: false, unavailableCode: "computer_not_allowed",
  unavailableReason: "Work laptop isn't set to take work from other computers. Its owner decides whether to allow it.",
});
const travel = computer("travel", "Travel MacBook", {
  selectable: false, unavailableCode: "source_not_allowed",
  unavailableReason: "Travel MacBook doesn't take work from this computer. Its owner chooses which computers may in Settings > Devices on Travel MacBook.",
});
const cloud = { kind: "cloud_sandbox", provider: "daytona", platform: "linux" } as const;
const build = computer("build", "Build box", { ...cloud, online: false, lastActiveAt: daysAgo(4) });
const lab = computer("lab", "Lab VM", {
  ...cloud, selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true,
  unavailableReason: "Lab VM isn't set to take work from other computers. Its owner decides whether to allow it.",
});
const scratch = computer("scratch", "Scratch VM", {
  ...cloud, selectable: false, unavailableCode: "not_available_yet",
  unavailableReason: "Scratch VM can't take work from other computers yet.",
});
const computers = [studio, sandbox, laptop, travel, build, lab, scratch];

function element(selector: string, parent: ParentNode): HTMLElement {
  const match = parent.querySelector<HTMLElement>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const optionSelector = '[data-testid="composer-computer-option"]';
const actionSelector = '[data-testid="composer-computer-action"]';
const sandboxSettingsSelector = '[data-testid="composer-computer-open-sandbox-settings"]';
const noticeSelector = '[data-testid="composer-computer-lock"]';
const detailSelector = '[data-testid="composer-computer-detail"]';
const showMoreSelector = '[data-testid="composer-computer-show-more"]';
const showUnsupportedSelector = '[data-testid="composer-computer-show-unsupported"]';
const option = (popup: HTMLElement, id: string) => element(`${optionSelector}[data-computer-id="${id}"]`, popup);
const description = (row: HTMLElement) => document.getElementById(row.getAttribute("aria-describedby") ?? "");
const status = (row: HTMLElement) => element('[data-testid="composer-computer-reason"]', row).textContent;

async function click(row: HTMLElement) {
  await act(async () => { row.click(); });
}

async function focus(row: HTMLElement) {
  await act(async () => { row.focus(); });
}

async function mount(overrides: Partial<ComputerPickerProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  const onSelect = mock((_id: string) => {});
  const onSwitchFromSandbox = mock((_id: string) => {});
  await act(async () => {
    root.render(
      <TooltipProvider>
        <ComputerPicker
          computers={computers}
          selectedId={THIS_COMPUTER_ID}
          now={now}
          onSelect={onSelect}
          onSwitchFromSandbox={onSwitchFromSandbox}
          {...overrides}
        />
      </TooltipProvider>,
    );
  });

  const trigger = element('[data-testid="composer-computer-picker"]', host);
  const open = async () => {
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    return element('[data-composer-computer-menu][role="menu"]', document);
  };
  return { open, onSelect, onSwitchFromSandbox };
}

test("collapsed picker rows have one short label and no inline instructions", async () => {
  const { open } = await mount({ onAllowAccess: mock((_id: string) => {}) });
  const popup = await open();
  const rows = [...popup.querySelectorAll<HTMLElement>(`${optionSelector}, ${actionSelector}`)];
  const labels = new Map([
    [studio.id, "This computer"], [sandbox.id, "On this computer"], [laptop.id, "Sharing off"],
    [travel.id, "Not allowed"], [lab.id, "Allow access"],
  ]);
  expect(rows.map((row) => row.dataset.computerId).sort()).toEqual([...labels.keys()].sort());
  for (const row of rows) {
    const name = computers.find((computer) => computer.id === row.dataset.computerId)?.name;
    const label = labels.get(row.dataset.computerId ?? "");
    expect([...row.children].map((child) => child.textContent).filter(Boolean)).toEqual([name, label]);
  }
  expect(popup.querySelector(detailSelector)).toBeNull();
  const visiblePopup = popup.cloneNode(true);
  if (!(visiblePopup instanceof HTMLElement)) throw new Error("Missing menu clone");
  for (const hidden of visiblePopup.querySelectorAll(".sr-only")) hidden.remove();
  for (const fragment of ["open Settings > Devices", 'Choose "Allow access"']) {
    for (const row of rows) expect(row.textContent).not.toContain(fragment);
    expect(popup.textContent).toContain(fragment);
    expect(visiblePopup.textContent).not.toContain(fragment);
  }
  await focus(option(popup, laptop.id));
  expect(element(detailSelector, popup).textContent).toContain("open Settings > Devices");
});

test("Needs setup describes the exact sharing switches, with the detail shown only on focus", async () => {
  const { open } = await mount();
  const popup = await open();
  const heading = element('[data-testid="composer-computer-group-needs-setup"]', popup);
  expect(heading.textContent).toBe("Needs setup");
  const sharing = t("settings.devices.sharing_toggle");
  const sources = t("settings.devices.sharing_sources");
  const workInstruction = `Can't run this chat's files and commands yet. On Work laptop, open Settings > Devices and turn on "${sharing}".`;
  const travelInstruction = `Doesn't take work from this computer yet. On Travel MacBook, open Settings > Devices and turn on this computer under "${sources}".`;
  for (const [id, instruction] of [[laptop.id, workInstruction], [travel.id, travelInstruction]] as const) {
    const row = option(popup, id);
    expect(row.dataset.computerGroup).toBe("needs_setup");
    expect(row.closest('[data-slot="dropdown-menu-group"]')?.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(description(row)?.textContent).toBe(instruction);
  }
  await focus(option(popup, laptop.id));
  expect(element(detailSelector, popup).textContent).toBe(workInstruction);
  await focus(option(popup, studio.id));
  expect(popup.querySelector(detailSelector)).toBeNull();
});

test("Show 1 more reveals Build box as a selectable radio option", async () => {
  const { open, onSelect } = await mount();
  const popup = await open();
  expect(document.querySelector('[data-computer-id="build"]')).toBeNull();
  const disclosure = element(showMoreSelector, popup);
  expect(disclosure.textContent).toBe("Show 1 more");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  const row = option(popup, build.id);
  expect(row.textContent).toContain(build.name);
  expect(row.getAttribute("role")).toBe("menuitemradio");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  await click(row);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(build.id);
});

test("1 not supported yet reveals Scratch VM without enabling it", async () => {
  const onAllowAccess = mock((_id: string) => {});
  const onOpenDevicesSettings = mock(() => {});
  const { open, onSelect, onSwitchFromSandbox } = await mount({ onAllowAccess, onOpenDevicesSettings });
  const popup = await open();
  expect(document.querySelector('[data-computer-id="scratch"]')).toBeNull();
  const disclosure = element(showUnsupportedSelector, popup);
  expect(disclosure.textContent).toBe("1 not supported yet");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  const row = option(popup, scratch.id);
  expect(row.textContent).toContain(scratch.name);
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(status(row)).toBe("Not supported");
  await click(row);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
  expect(onAllowAccess).not.toHaveBeenCalled();
  expect(onOpenDevicesSettings).not.toHaveBeenCalled();
});

test.each([
  { direct: true, label: "Allow access", action: "allow_access" },
  { direct: false, label: "Open settings", action: "devices_settings" },
])("Lab VM offers $label as an enabled action", async ({ direct, label, action }) => {
  const onAllowAccess = mock((_id: string) => {});
  const onOpenDevicesSettings = mock(() => {});
  const { open, onSelect } = await mount({ ...(direct ? { onAllowAccess } : {}), onOpenDevicesSettings });
  const popup = await open();
  const row = element(`${actionSelector}[data-computer-id="${lab.id}"]`, popup);
  expect(row.getAttribute("role")).toBe("menuitem");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  expect(row.dataset.computerAction).toBe(action);
  expect([...row.children].map((child) => child.textContent).filter(Boolean)).toEqual([lab.name, label]);
  await click(row);
  if (direct) {
    expect(onAllowAccess).toHaveBeenCalledTimes(1);
    expect(onAllowAccess).toHaveBeenCalledWith(lab.id);
    expect(onOpenDevicesSettings).not.toHaveBeenCalled();
  } else {
    expect(onAllowAccess).not.toHaveBeenCalled();
    expect(onOpenDevicesSettings).toHaveBeenCalledTimes(1);
  }
  expect(onSelect).not.toHaveBeenCalled();
});

test("optional tools mode checks Studio Mac and offers settings or a switch to Local sandbox", async () => {
  const onOpenSandboxSettings = mock(() => {});
  const { open, onSelect, onSwitchFromSandbox } = await mount({
    lockedCode: "local_sandbox", lockedReason: toolsReason, onOpenSandboxSettings,
  });
  const popup = await open();
  expect(popup.querySelectorAll(noticeSelector)).toHaveLength(1);
  const notice = element(noticeSelector, popup);
  const settings = element(sandboxSettingsSelector, notice);
  expect([...notice.querySelectorAll('[role="menuitem"]')]).toEqual([settings]);
  expect(settings.getAttribute("aria-disabled")).not.toBe("true");
  expect([...settings.children].map((child) => child.textContent).filter(Boolean)).toEqual([
    "OpenWork Sandbox is on", "Sandbox settings",
  ]);
  expect(settings.getAttribute("aria-description")).toBe(toolsReason);
  expect(option(popup, studio.id).getAttribute("aria-checked")).toBe("true");
  expect(option(popup, sandbox.id).getAttribute("aria-disabled")).not.toBe("true");
  await click(settings);
  expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
  await click(option(await open(), sandbox.id));
  expect(onSwitchFromSandbox).toHaveBeenCalledTimes(1);
  expect(onSwitchFromSandbox).toHaveBeenCalledWith(LOCAL_SANDBOX_ID);
  expect(onSelect).not.toHaveBeenCalled();
});

test("optional only mode checks Local sandbox and offers a switch to Studio Mac", async () => {
  const { open, onSelect, onSwitchFromSandbox } = await mount({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox", lockedReason: onlyReason,
  });
  const popup = await open();
  expect(option(popup, sandbox.id).getAttribute("aria-checked")).toBe("true");
  const row = option(popup, studio.id);
  expect(row.getAttribute("aria-checked")).toBe("false");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  await click(row);
  expect(onSwitchFromSandbox).toHaveBeenCalledTimes(1);
  expect(onSwitchFromSandbox).toHaveBeenCalledWith(THIS_COMPUTER_ID);
  expect(onSelect).not.toHaveBeenCalled();
});

test("organization-required mode disables every other computer without a settings action", async () => {
  const onOpenSandboxSettings = mock(() => {});
  const { open, onSelect, onSwitchFromSandbox } = await mount({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox_required",
    lockedReason: t("composer.computer_picker_lock_sandbox_required_detail"), onOpenSandboxSettings,
    onAllowAccess: mock((_id: string) => {}), onOpenDevicesSettings: mock(() => {}),
  });
  const popup = await open();
  expect(element(noticeSelector, popup).textContent).toBe("Sandbox required by your organization");
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  expect(popup.querySelector(actionSelector)).toBeNull();
  expect(option(popup, sandbox.id).getAttribute("aria-checked")).toBe("true");
  await click(element(showMoreSelector, popup));
  await click(element(showUnsupportedSelector, popup));
  for (const { id } of computers) {
    if (id !== LOCAL_SANDBOX_ID) expect(option(popup, id).getAttribute("aria-disabled")).toBe("true");
  }
  await click(option(popup, studio.id));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
  expect(onOpenSandboxSettings).not.toHaveBeenCalled();
});

test("an old server's lock and unavailable instructions stay accessible without codes", async () => {
  const legacyComputers = computers.map(({ unavailableCode, canAllowAccess, ...legacy }) => legacy);
  const { open, onSelect, onSwitchFromSandbox } = await mount({
    computers: legacyComputers, lockedCode: null, lockedReason: oldLockReason,
  });
  const popup = await open();
  expect(element(noticeSelector, popup).textContent).toBe(oldLockReason);
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  await click(element(showMoreSelector, popup));
  expect(popup.querySelector(showUnsupportedSelector)).toBeNull();
  for (const { id, unavailableReason } of legacyComputers) {
    const row = option(popup, id);
    if (id !== THIS_COMPUTER_ID) expect(row.getAttribute("aria-disabled")).toBe("true");
    if (unavailableReason) {
      expect(status(row)).toBe("Unavailable");
      expect(row.textContent).not.toContain(unavailableReason);
      expect(description(row)?.textContent).toBe(oldLockReason);
    }
  }
  await click(option(popup, sandbox.id));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
});

test("the solid 20rem menu pins the heading above the scrolling options", async () => {
  const { open } = await mount();
  const popup = await open();
  for (const token of ["before:hidden", "bg-popover", "w-80"]) expect(popup.classList.contains(token)).toBe(true);
  expect(popup.classList.contains("overflow-y-auto")).toBe(false);
  const scroller = element(".overflow-y-auto", popup);
  const heading = [...popup.children].find((child) => child.textContent === "Run this chat on");
  expect(heading).toBeDefined();
  for (const row of popup.querySelectorAll(optionSelector)) expect(scroller.contains(row)).toBe(true);
  expect(scroller.textContent).not.toContain("Run this chat on");
});
