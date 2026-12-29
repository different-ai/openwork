import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";
import type { ReactNode } from "react";
import type { SessionComputerTarget } from "../src/react-app/domains/session/surface/composer/use-session-computer";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { NativeApprovalControl } = await import("../src/react-app/domains/session/surface/composer/native-command-access");
const { PermissionApprovalPanel } = await import("../src/react-app/domains/session/chat/permission-approval-modal");
const { ComputerPicker } = await import("../src/react-app/domains/session/surface/composer/computer-picker");
const { ComputerSetupDialog } = await import("../src/react-app/domains/session/surface/composer/computer-setup-dialog");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { t } = await import("../src/i18n");
type ComputerPickerProps = Parameters<typeof ComputerPicker>[0];
type SetupDialogProps = Parameters<typeof ComputerSetupDialog>[0];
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
const toolsReason = t("composer.computer_picker_lock_sandbox_tools");
const onlyReason = t("composer.computer_picker_lock_sandbox_only");
const requiredReason = t("composer.computer_picker_lock_sandbox_required_detail");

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
const denLaptop = computer("den-laptop", "Den laptop", {
  online: false, selectable: false, unavailableCode: "offline", lastActiveAt: daysAgo(1),
  unavailableReason: "Not ready to take work. Open OpenWork on Den laptop, check that it is signed in and online, then try again.",
});
const computers = [studio, sandbox, laptop, travel, build, lab, scratch, denLaptop];

function element(selector: string, parent: ParentNode): HTMLElement {
  const match = parent.querySelector<HTMLElement>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const optionSelector = '[data-testid="composer-computer-option"]';
const addSelector = '[data-testid="composer-computer-add"]';
const noticeSelector = '[data-testid="composer-computer-lock"]';
const moreSelector = '[data-testid="composer-computer-show-more"]';
const setupSelector = '[data-testid="composer-computer-setup-dialog"]';
const setupRowSelector = '[data-testid="composer-computer-setup-row"]';
const option = (popup: HTMLElement, id: string) => element(`${optionSelector}[data-computer-id="${id}"]`, popup);
const setupRow = (dialog: HTMLElement, id: string) => element(`${setupRowSelector}[data-computer-id="${id}"]`, dialog);
const menuItems = (popup: HTMLElement) => [...popup.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"], [role="separator"]')];

async function click(row: HTMLElement) {
  await act(async () => { row.click(); });
}

function createHarness() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  return {
    host,
    render: (node: ReactNode) => act(async () => { root.render(<TooltipProvider>{node}</TooltipProvider>); }),
  };
}

async function mountPicker(overrides: Partial<ComputerPickerProps> = {}) {
  const { host, render } = createHarness();
  const onSelect = mock((_id: string) => {});
  const onSwitchFromSandbox = mock((_id: string) => {});
  const onAddComputer = mock(() => {});
  await render(<ComputerPicker
    computers={computers}
    selectedId={THIS_COMPUTER_ID}
    now={now}
    onSelect={onSelect}
    onSwitchFromSandbox={onSwitchFromSandbox}
    onAddComputer={onAddComputer}
    {...overrides}
  />);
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
  return { trigger, open, onSelect, onSwitchFromSandbox, onAddComputer };
}

function sessionTarget(overrides: Partial<SessionComputerTarget> = {}): SessionComputerTarget {
  return {
    visible: true, computers, selectedId: studio.id, loading: false, error: null, pending: false,
    sandboxMode: null, lockedCode: null, lockedReason: null,
    select: mock((_id: string) => {}), refresh: mock(() => {}),
    refreshAndSelect: mock(async (_id: string) => false),
    turnOffSandbox: mock(async () => "off" as const),
    switchFromSandbox: mock(async (_id: string) => "switched" as const),
    ...overrides,
  };
}

async function mountSetup(target: SessionComputerTarget, overrides: Partial<SetupDialogProps> = {}) {
  const { render } = createHarness();
  const renderSetup = (nextTarget: SessionComputerTarget, open = true) => render(<ComputerSetupDialog
    open={open}
    onOpenChange={mock((_open: boolean) => {})}
    target={nextTarget}
    now={now}
    onAllowAccess={mock(async (_id: string, _folder: string) => {})}
    onOpenSandboxSettings={mock(() => {})}
    onOpenDevicesSettings={mock(() => {})}
    {...overrides}
  />);
  await renderSetup(target);
  return { dialog: element(setupSelector, document), renderSetup };
}

test("the composer changes the selected native host without switching computers", async () => {
  const pc = computer("native:example", "Build box · Native shell", { native: true, accessMode: "ask", accessVersion: "fresh" });
  const target = sessionTarget({ computers: [pc], selectedId: pc.id, setAccess: mock(() => {}) });
  const { host, render } = createHarness();
  await render(<NativeApprovalControl target={target} />);
  await click(element('[data-testid="composer-native-mode"]', host));
  const panel = element('[data-slot="popover-content"]', document);
  expect(panel.textContent).toContain("Build box");
  await click(panel.querySelectorAll<HTMLElement>('[role="radio"]')[1]!);
  await click([...panel.querySelectorAll("button")].find(item => item.textContent === "Save approvals")!);
  expect(target.setAccess).toHaveBeenCalledWith(pc.id, { mode: "auto", duration: "15m", version: "fresh" });
  expect(target.select).not.toHaveBeenCalled();
});

test("a running one-off command offers future access only for the matching grant, then replies once", async () => {
  const pc = computer("native:example", "Build box · Native shell", { native: true, accessMode: "ask", accessVersion: "fresh" });
  const nonce = "db4ee240-6366-4d1f-b493-7418a3e94c01";
  const target = sessionTarget({ computers: [studio, pc], selectedId: studio.id, lockedCode: "busy", lockedReason: "Busy", stageAccess: mock(async () => true) });
  const respond = mock(() => {});
  const { host, render } = createHarness();
  const panel = (version: string) => <PermissionApprovalPanel computerTarget={target} respondPermission={respond}
    permission={{ id: "p", sessionID: "s", permission: "shell", always: [], protocol: "v2", receivedAt: 1, patterns: ["pwd"],
      metadata: { computer: pc.name, nativeShell: true, command: "pwd", oneOff: true, nativeApproval: { nonce, version, inspection: true } } }} />;
  await render(panel("stale"));
  expect(host.textContent).not.toContain("Allow and use Auto");
  expect(host.textContent).toContain("Allow once");
  await render(panel("fresh"));
  expect(host.textContent).toContain("Allow and use Auto for this chat");
  expect(respond).not.toHaveBeenCalled();
  expect(host.textContent).toContain("check the current folder on Build box?");
  expect(host.querySelector("details")?.open).toBe(false);
  await click(element("summary", host));
  expect(host.querySelector("details")?.open).toBe(true);
  expect(host.textContent).toContain("pwd");
  await click(element('[data-testid="native-allow-auto"]', host));
  expect(target.stageAccess).toHaveBeenCalledWith(pc.id, { mode: "auto", duration: "chat", version: "fresh", afterApproval: nonce });
  expect(respond).toHaveBeenCalledWith("p", "once");
  expect(target.select).not.toHaveBeenCalled();
});

test("a one-off target can receive a timed grant without moving the thread", async () => {
  const pc = computer("native:example", "Windows PC · Native shell", { native: true, platform: "win32", accessMode: "ask", accessVersion: "fresh" });
  const onAccess = mock(() => {});
  const { open, onSelect } = await mountPicker({ computers: [studio, pc], onAccess });
  await click(element('[data-testid="native-command-approvals"]', await open()));
  const panel = element('[role="alertdialog"]', document);
  expect(panel.textContent).toContain("Windows PC");
  const modes = [...panel.querySelectorAll<HTMLElement>('[role="radio"]')];
  expect(modes.map(item => item.parentElement?.textContent)).toEqual([
    "AskReview every action requiring permission.",
    "AutoAutomatically approve safe, in-scope actions. Ask when uncertain.",
    "Full accessSkip discretionary prompts, subject to organization policies.",
  ]);
  await click(modes[2]!);
  expect(panel.querySelectorAll('[role="radiogroup"]')).toHaveLength(2);
  expect(onAccess).not.toHaveBeenCalled();
  const allow = [...panel.querySelectorAll("button")].find(item => item.textContent === "Allow full access");
  expect(allow).toBeTruthy();
  await click(allow!);
  expect(onAccess).toHaveBeenCalledWith(pc.id, { mode: "full", duration: "15m", version: "fresh" });
  expect(onSelect).not.toHaveBeenCalled();
});

test("persistent access requires an explicit duration choice and confirmation", async () => {
  const pc = computer("native:example", "Windows PC · Native shell", { native: true, platform: "win32", accessMode: "ask", accessVersion: "fresh" });
  const onAccess = mock(() => {});
  const { open } = await mountPicker({ computers: [studio, pc], onAccess });
  await click(element('[data-testid="native-command-approvals"]', await open()));
  const panel = element('[role="alertdialog"]', document);
  const choose = (name: string) => click([...panel.querySelectorAll<HTMLElement>('[role="radio"]')].find(item => item.parentElement?.textContent?.startsWith(name))!);
  await choose("Full access");
  await choose("Until revoked");
  expect(onAccess).not.toHaveBeenCalled();
  await click([...panel.querySelectorAll("button")].find(item => item.textContent === "Allow full access")!);
  expect(onAccess).toHaveBeenCalledWith(pc.id, { mode: "full", duration: "persistent", version: "fresh" });
});

test("the collapsed picker lists only ready computers, the offline laptop, and the two menu actions", async () => {
  const { open } = await mountPicker();
  const popup = await open();
  const studioRow = option(popup, studio.id);
  const offlineRow = option(popup, denLaptop.id);
  expect(menuItems(popup)).toEqual([
    studioRow, option(popup, sandbox.id), offlineRow, element(moreSelector, popup),
    element('[role="separator"]', popup), element(addSelector, popup),
  ]);
  expect(studioRow.textContent).toContain(studio.name);
  expect(studioRow.getAttribute("aria-checked")).toBe("true");
  const offlineName = [...offlineRow.children].find((child) => child.textContent === denLaptop.name);
  expect(offlineName?.className).toMatch(/(?:^|\s)text-gray-11!?(?:\s|$)/);
  expect(offlineRow.textContent).toContain("Offline");
  expect(offlineRow.getAttribute("aria-disabled")).toBe("true");
  expect(offlineRow.getAttribute("aria-describedby")).toBeNull();
  expect(element(moreSelector, popup).textContent).toBe("Show 1 more");
  expect(element(addSelector, popup).textContent).toBe("Add a computer…");
  for (const name of [laptop.name, travel.name, lab.name, scratch.name, "Needs setup", "open Settings > Devices", "Choose \"Allow access\"", denLaptop.unavailableReason ?? "Open OpenWork"]) {
    expect(popup.textContent).not.toContain(name);
  }
  expect(popup.querySelector('[data-testid="composer-computer-action"], [data-testid="composer-computer-detail"]')).toBeNull();
  expect(popup.textContent).toBe([
    "Run this chat on", "Studio Mac", "This computer", "Local sandbox", "On this computer",
    "Den laptop", "Offline", "Show 1 more", "Add a computer…",
  ].join(""));
});

test("Show 1 more reveals Build box as a selectable radio row", async () => {
  const { open, onSelect } = await mountPicker();
  const popup = await open();
  expect(popup.textContent).not.toContain(build.name);
  const disclosure = element(moreSelector, popup);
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

test("the Add a computer footer closes the picker and never selects a computer", async () => {
  const { trigger, open, onAddComputer, onSelect, onSwitchFromSandbox } = await mountPicker();
  await click(element(addSelector, await open()));
  expect(onAddComputer).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
});

test("with only this computer the popup has just that choice and the Add a computer footer", async () => {
  const { open } = await mountPicker({ computers: [studio] });
  const popup = await open();
  expect(menuItems(popup).filter((item) => item.getAttribute("role") !== "separator")).toEqual([
    option(popup, studio.id), element(addSelector, popup),
  ]);
  expect(popup.textContent).not.toContain("No other computers yet");
});

test("tools mode shows a compact notice, checks Studio Mac, and allows switching to Local sandbox", async () => {
  const { open, onSelect, onSwitchFromSandbox } = await mountPicker({
    lockedCode: "local_sandbox", lockedReason: toolsReason, onOpenSandboxSettings: mock(() => {}),
  });
  const popup = await open();
  expect(popup.querySelectorAll(noticeSelector)).toHaveLength(1);
  const notice = element(noticeSelector, popup);
  const settings = element('[data-testid="composer-computer-open-sandbox-settings"]', notice);
  expect(notice.textContent).toBe("OpenWork Sandbox is onSandbox settings");
  expect(settings.getAttribute("role")).toBe("menuitem");
  expect(option(popup, studio.id).getAttribute("aria-checked")).toBe("true");
  const row = option(popup, sandbox.id);
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  await click(row);
  expect(onSwitchFromSandbox).toHaveBeenCalledTimes(1);
  expect(onSwitchFromSandbox).toHaveBeenCalledWith(LOCAL_SANDBOX_ID);
  expect(onSelect).not.toHaveBeenCalled();
});

test("only mode checks Local sandbox instead of Studio Mac", async () => {
  const { open } = await mountPicker({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox", lockedReason: onlyReason,
  });
  const popup = await open();
  expect(option(popup, sandbox.id).getAttribute("aria-checked")).toBe("true");
  expect(option(popup, studio.id).getAttribute("aria-checked")).toBe("false");
});

test("required sandbox mode disables the other computers but leaves the footer enabled", async () => {
  const { open, onAddComputer, onSelect, onSwitchFromSandbox } = await mountPicker({
    selectedId: LOCAL_SANDBOX_ID, lockedCode: "local_sandbox_required", lockedReason: requiredReason,
    onOpenSandboxSettings: mock(() => {}),
  });
  const popup = await open();
  expect(element(noticeSelector, popup).textContent).toBe("Sandbox required by your organization");
  expect(option(popup, sandbox.id).getAttribute("aria-checked")).toBe("true");
  await click(element(moreSelector, popup));
  for (const computer of [studio, denLaptop, build]) {
    expect(option(popup, computer.id).getAttribute("aria-disabled")).toBe("true");
  }
  await click(option(popup, studio.id));
  const footer = element(addSelector, popup);
  expect(footer.getAttribute("aria-disabled")).not.toBe("true");
  await click(footer);
  expect(onAddComputer).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onSwitchFromSandbox).not.toHaveBeenCalled();
});

test("the solid 20rem picker pins its heading and footer outside the scroller", async () => {
  const { open } = await mountPicker();
  const popup = await open();
  for (const style of ["before:hidden", "bg-popover", "w-80"]) expect(popup.classList.contains(style)).toBe(true);
  expect(popup.classList.contains("overflow-y-auto")).toBe(false);
  const scroller = element(".overflow-y-auto", popup);
  const heading = [...popup.children].find((child) => child.textContent === "Run this chat on");
  expect(heading).toBeDefined();
  expect(scroller.contains(heading ?? null)).toBe(false);
  expect(scroller.contains(element(addSelector, popup))).toBe(false);
  expect(scroller.contains(element('[role="separator"]', popup))).toBe(false);
  for (const row of popup.querySelectorAll(optionSelector)) expect(scroller.contains(row)).toBe(true);
});

test("the setup dialog lists the four computers that need attention and their next steps", async () => {
  const { dialog } = await mountSetup(sessionTarget());
  const listed = [...dialog.querySelectorAll<HTMLElement>(setupRowSelector)].map((row) => row.dataset.computerId).sort();
  expect(listed).toEqual([laptop.id, travel.id, lab.id, denLaptop.id].sort());
  const workRow = setupRow(dialog, laptop.id);
  expect(workRow.textContent).toContain(laptop.name);
  expect(workRow.textContent).toContain("Sharing off");
  expect(workRow.textContent).toContain(`open Settings > Devices and turn on "${t("settings.devices.sharing_toggle")}"`);
  const travelRow = setupRow(dialog, travel.id);
  expect(travelRow.textContent).toContain(travel.name);
  expect(travelRow.textContent).toContain("Not allowed");
  expect(travelRow.textContent).toContain(`turn on this computer under "${t("settings.devices.sharing_sources")}"`);
  const labRow = setupRow(dialog, lab.id);
  expect(labRow.textContent).toContain(lab.name);
  expect([...labRow.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Allow access"]);
  const offlineRow = setupRow(dialog, denLaptop.id);
  expect(offlineRow.textContent).toContain(denLaptop.name);
  expect(offlineRow.textContent).toContain("Offline");
  for (const computer of [scratch, studio, sandbox, build]) expect(dialog.textContent).not.toContain(computer.name);
});

test("the setup dialog shows the full sandbox notice and both sandbox controls", async () => {
  const target = sessionTarget({ sandboxMode: "tools", lockedCode: "local_sandbox", lockedReason: toolsReason });
  const { dialog } = await mountSetup(target, { onTurnOffSandbox: target.turnOffSandbox });
  const notice = element('[data-testid="composer-computer-setup-sandbox"]', dialog);
  expect(notice.textContent).toContain(t("composer.computer_setup_sandbox_tools"));
  expect([...notice.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "Turn off Sandbox", "Sandbox settings",
  ]);
});

test("newly granted access moves Lab VM from setup into the picker without a reload", async () => {
  const target = sessionTarget();
  const { dialog, renderSetup } = await mountSetup(target);
  expect(setupRow(dialog, lab.id).textContent).toContain(lab.name);
  const refreshed = computers.map((computer) => computer.id === lab.id
    ? { ...computer, selectable: true, canAllowAccess: false, unavailableCode: null, unavailableReason: null }
    : computer);
  const updatedTarget = { ...target, computers: refreshed };
  await renderSetup(updatedTarget);
  expect(element(setupSelector, document)).toBe(dialog);
  expect(dialog.querySelector(`${setupRowSelector}[data-computer-id="${lab.id}"]`)).toBeNull();
  await renderSetup(updatedTarget, false);

  const { open, onSelect } = await mountPicker({ computers: refreshed });
  const row = option(await open(), lab.id);
  expect(row.textContent).toContain(lab.name);
  expect(row.getAttribute("role")).toBe("menuitemradio");
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  await click(row);
  expect(onSelect).toHaveBeenCalledWith(lab.id);
});
