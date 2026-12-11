import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";
import type { ComponentProps, ReactNode } from "react";
import type { SessionComputerTarget } from "../src/react-app/domains/session/surface/composer/use-session-computer";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const { act, StrictMode } = await import("react");
const { createRoot } = await import("react-dom/client");
const { t } = await import("../src/i18n");
const { ComputerSetupDialog } = await import("../src/react-app/domains/session/surface/composer/computer-setup-dialog");

type SetupProps = ComponentProps<typeof ComputerSetupDialog>;
const disposers: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of disposers.splice(0)) dispose(); });
});

const now = Date.parse("2026-12-09T12:00:00Z");
const studio: PickerComputer = {
  id: "studio", name: "Studio Mac", kind: "desktop", provider: "openwork_desktop", platform: "darwin",
  host: null, online: true, lastActiveAt: new Date(now).toISOString(), lastInteractedAt: null,
  selectable: false, unavailableCode: "computer_not_allowed", unavailableReason: null,
};
const travel: PickerComputer = { ...studio, id: "travel", name: "Travel MacBook", unavailableCode: "source_not_allowed" };
const lab: PickerComputer = {
  ...studio, id: "lab", name: "Lab VM", kind: "cloud_sandbox", provider: "daytona", platform: "linux", canAllowAccess: true,
};
const archive: PickerComputer = { ...lab, id: "archive", name: "Archive VM", canAllowAccess: false, unavailableCode: "not_available_yet" };
const thisComputer: PickerComputer = { ...studio, id: THIS_COMPUTER_ID, name: "This computer", kind: "this_computer", selectable: true };
const localSandbox: PickerComputer = { ...lab, id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER, canAllowAccess: false, selectable: true };
const defaults = [thisComputer, localSandbox, studio, travel, lab, archive];
const sandboxLock = {
  lockedCode: "local_sandbox",
  lockedReason: t("composer.computer_picker_lock_sandbox_tools"),
  sandboxMode: "tools",
} as const;

function makeTarget(overrides: Partial<SessionComputerTarget> = {}): SessionComputerTarget {
  return {
    visible: true, computers: defaults, selectedId: THIS_COMPUTER_ID, loading: false, error: null, pending: false,
    sandboxMode: null, lockedReason: null, lockedCode: null, select: () => {}, refresh: () => {},
    refreshAndSelect: async () => true, turnOffSandbox: async () => "off", switchFromSandbox: async () => "switched",
    ...overrides,
  };
}

function setup(overrides: Partial<SetupProps> = {}): SetupProps {
  return {
    open: true, now, onOpenChange: () => {}, onOpenDevicesSettings: () => {}, onOpenSandboxSettings: () => {},
    target: makeTarget(), ...overrides,
  };
}

function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  disposers.push(() => { root.unmount(); host.remove(); });
  return (children: ReactNode) => act(async () => { root.render(<StrictMode>{children}</StrictMode>); });
}

const dialogSelector = '[data-testid="composer-computer-setup-dialog"]';
const rowSelector = '[data-testid="composer-computer-setup-row"]';
const sandboxSelector = '[data-testid="composer-computer-setup-sandbox"]';

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document) {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

function row(id: string) {
  return element(`${rowSelector}[data-computer-id="${id}"]`);
}

function button(text: string, parent: ParentNode = element(dialogSelector)) {
  const match = Array.from(parent.querySelectorAll("button")).find(item => item.textContent === text);
  if (!match) throw new Error(`Missing button: ${text}`);
  return match;
}

function folderField() {
  return element<HTMLInputElement>('[data-testid="composer-computer-allow-folder"]');
}

function clipboard() {
  const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  disposers.push(() => writeText.mockRestore());
  return writeText;
}

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
}

async function clickAllow() {
  await click(button("Allow access", row(lab.id)));
}

async function escapeFrom(target: HTMLElement) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
}

test("opening refreshes once per opening; only fixable non-selected computers are listed with their instructions", async () => {
  const refresh = mock(() => {});
  const props = setup({ target: makeTarget({ refresh }), onAllowAccess: async () => {} });
  const render = mount();
  await render(<ComputerSetupDialog {...props} open={false} />);
  expect(refresh).not.toHaveBeenCalled();
  await render(<ComputerSetupDialog {...props} />);
  const dialog = element(dialogSelector);
  expect(dialog.getAttribute("role")).toBe("dialog");
  expect(element('[data-slot="dialog-title"]', dialog).textContent).toBe("Add a computer");
  expect(element('[data-slot="dialog-description"]', dialog).textContent).toBe("Computers that are ready show up in the list. These need one more step.");
  expect(dialog.classList.contains("max-h-[calc(100dvh-2rem)]")).toBe(true);
  expect(dialog.classList.contains("overflow-y-auto")).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(Array.from(document.querySelectorAll<HTMLElement>(rowSelector), item => item.dataset.computerId).sort()).toEqual([lab.id, studio.id, travel.id]);
  expect(row(studio.id).dataset.computerCode).toBe("computer_not_allowed");
  expect(row(studio.id).textContent).toContain(t("composer.computer_picker_status_sharing_off"));
  expect(row(studio.id).textContent).toContain(t("composer.computer_picker_hint_computer_not_allowed", { computer: studio.name, setting: t("settings.devices.sharing_toggle") }));
  expect(row(travel.id).textContent).toContain(t("composer.computer_picker_status_not_allowed"));
  expect(row(travel.id).textContent).toContain(t("composer.computer_picker_hint_source_not_allowed", { computer: travel.name, setting: t("settings.devices.sharing_sources") }));
  expect(row(lab.id).textContent).toContain(t("composer.computer_picker_status_not_allowed"));
  expect(row(lab.id).textContent).toContain(t("composer.computer_picker_hint_vm_allow"));
  expect(button("Allow access", row(lab.id)).getAttribute("aria-label")).toBe("Allow access: Lab VM");
  expect(dialog.querySelector(sandboxSelector)).toBeNull();
  const extraRefresh = mock(() => {});
  await render(<ComputerSetupDialog {...props} target={{ ...props.target, refresh: extraRefresh }} />);
  expect(extraRefresh).not.toHaveBeenCalled();
  await render(<ComputerSetupDialog {...props} open={false} />);
  await render(<ComputerSetupDialog {...props} />);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("copying writes the exact instructions and announces which computer was copied", async () => {
  const writeText = clipboard();
  const props = setup();
  const render = mount();
  await render(<ComputerSetupDialog {...props} />);
  const copy = button("Copy steps", row(studio.id));
  expect(copy.getAttribute("aria-label")).toBe("Copy steps: Studio Mac");
  await click(copy);
  expect(writeText).toHaveBeenCalledWith(t("composer.computer_picker_hint_computer_not_allowed", { computer: studio.name, setting: t("settings.devices.sharing_toggle") }));
  expect(copy.textContent).toBe("Copied");
  const live = element('[aria-live="polite"]', element(dialogSelector));
  expect(live.textContent).toBe("Copied: Studio Mac");
  await click(button("Copy steps", row(travel.id)));
  expect(writeText).toHaveBeenLastCalledWith(t("composer.computer_picker_hint_source_not_allowed", { computer: travel.name, setting: t("settings.devices.sharing_sources") }));
  expect(copy.textContent).toBe("Copy steps");
  expect(button("Copied", row(travel.id))).toBeTruthy();
  expect(live.textContent).toBe("Copied: Travel MacBook");
  await render(<ComputerSetupDialog {...props} open={false} />);
  await render(<ComputerSetupDialog {...props} />);
  expect(button("Copy steps", row(travel.id))).toBeTruthy();
});

test.each(["missing", "rejecting"])("a %s clipboard shows an error under the affected row instead of Copied", async (availability) => {
  if (availability === "missing") {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    disposers.push(() => {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    });
  } else {
    clipboard().mockRejectedValue(new Error("Clipboard unavailable"));
  }
  await mount()(<ComputerSetupDialog {...setup()} />);
  const studioRow = row(studio.id);
  const copy = button("Copy steps", studioRow);
  await click(copy);
  expect(element('[role="alert"]', studioRow).textContent).toBe(t("composer.computer_setup_copy_failed"));
  expect(row(travel.id).querySelector('[role="alert"]')).toBeNull();
  expect(copy.textContent).toBe("Copy steps");
  expect(element('[aria-live="polite"]').textContent).toBe("");
});

test("Allow access explains consent, validates the folder, and Back restores the row action's focus", async () => {
  const onAllowAccess = mock<NonNullable<SetupProps["onAllowAccess"]>>().mockResolvedValue(undefined);
  await mount()(<ComputerSetupDialog {...setup({ onAllowAccess })} />);
  const dialog = element(dialogSelector);
  await clickAllow();
  expect(element(dialogSelector)).toBe(dialog);
  expect(element('[data-slot="dialog-title"]', dialog).textContent).toBe("Allow access to Lab VM?");
  expect(element('[data-slot="dialog-description"]', dialog).textContent).toBe(t("composer.computer_picker_allow_body", { computer: lab.name }));
  const folder = folderField();
  expect(element(`label[for="${folder.id}"]`, dialog).textContent).toBe("Working folder");
  expect(folder.value).toBe("/workspace");
  expect(document.activeElement).toBe(folder);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(folder, "workspace");
    folder.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Allow access"));
  expect(element('[role="alert"]', dialog).textContent).toBe("Enter a full folder path, such as /workspace.");
  expect(folder.getAttribute("aria-invalid")).toBe("true");
  expect(onAllowAccess).not.toHaveBeenCalled();
  await click(button("Back"));
  expect(button("Allow access", row(lab.id))).toBe(document.activeElement);
  await clickAllow();
  expect(folderField().value).toBe("/workspace");
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
});

test("granting access submits once, preserves focus while busy, and closes after success", async () => {
  const result = Promise.withResolvers<void>();
  const onAllowAccess = mock<NonNullable<SetupProps["onAllowAccess"]>>().mockReturnValue(result.promise);
  const onOpenChange = mock<SetupProps["onOpenChange"]>();
  await mount()(<ComputerSetupDialog {...setup({ onAllowAccess, onOpenChange })} />);
  await clickAllow();
  const confirm = button("Allow access");
  await act(async () => { confirm.focus(); confirm.click(); confirm.click(); });
  expect(onAllowAccess).toHaveBeenCalledTimes(1);
  expect(onAllowAccess).toHaveBeenCalledWith(lab.id, "/workspace");
  expect(confirm.disabled).toBe(false);
  expect(confirm.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(confirm);
  expect(folderField().readOnly).toBe(true);
  await click(button("Back"));
  await escapeFrom(confirm);
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(folderField()).toBeTruthy();
  await act(async () => { result.resolve(); });
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("a rejected grant keeps the confirmation open and shows an inline error without losing focus", async () => {
  const result = Promise.withResolvers<void>();
  const onAllowAccess = mock<NonNullable<SetupProps["onAllowAccess"]>>().mockReturnValue(result.promise);
  const onOpenChange = mock<SetupProps["onOpenChange"]>();
  await mount()(<ComputerSetupDialog {...setup({ onAllowAccess, onOpenChange })} />);
  await clickAllow();
  const confirm = button("Allow access");
  await act(async () => { confirm.focus(); confirm.click(); });
  await act(async () => { result.reject(new Error("Grant failed")); });
  expect(element('[role="alert"]').textContent).toBe("OpenWork couldn't allow access. Try again.");
  expect(document.activeElement).toBe(confirm);
  expect(confirm.getAttribute("aria-busy")).toBe("false");
  expect(folderField().readOnly).toBe(false);
  expect(onOpenChange).not.toHaveBeenCalled();
});

test("same-name computers are distinguished in the list and the consent step", async () => {
  const freestyle: PickerComputer = { ...lab, id: "freestyle", provider: "freestyle" };
  const onAllowAccess = mock<NonNullable<SetupProps["onAllowAccess"]>>().mockResolvedValue(undefined);
  await mount()(<ComputerSetupDialog {...setup({ onAllowAccess, target: makeTarget({ computers: [thisComputer, lab, freestyle] }) })} />);
  expect(row(lab.id).textContent).toContain("Daytona VM");
  expect(row(freestyle.id).textContent).toContain("Freestyle VM");
  await click(button("Allow access", row(freestyle.id)));
  expect(element('[data-slot="dialog-title"]').textContent).toBe("Allow access to Lab VM (Freestyle VM)?");
  const confirm = button("Allow access");
  expect(confirm.getAttribute("aria-label")).toBe("Allow access: Lab VM (Freestyle VM)");
  await click(confirm);
  expect(onAllowAccess).toHaveBeenCalledWith(freestyle.id, "/workspace");
});

test("without an access handler the VM opens Devices settings instead", async () => {
  const onOpenDevicesSettings = mock(() => {});
  await mount()(<ComputerSetupDialog {...setup({ onOpenDevicesSettings })} />);
  await click(button("Open settings", row(lab.id)));
  expect(onOpenDevicesSettings).toHaveBeenCalledTimes(1);
  expect(element(dialogSelector).querySelector("input")).toBeNull();
});

test("an organization restriction offers to copy a request for an admin", async () => {
  const writeText = clipboard();
  const target = makeTarget({ computers: [thisComputer, { ...studio, unavailableCode: "organization_off" }] });
  await mount()(<ComputerSetupDialog {...setup({ target })} />);
  const blocked = row(studio.id);
  expect(blocked.textContent).toContain("Ask your admin");
  expect(blocked.textContent).toContain(t("composer.computer_picker_status_admin_off"));
  await click(button("Copy steps", blocked));
  expect(writeText).toHaveBeenCalledWith(t("composer.computer_setup_admin_request", { computer: studio.name }));
  expect(button("Copied", blocked)).toBeTruthy();
});

test("Check again refreshes for a connecting row and from the footer", async () => {
  const refresh = mock(() => {});
  const target = makeTarget({ refresh, computers: [thisComputer, { ...studio, unavailableCode: "connecting" }] });
  await mount()(<ComputerSetupDialog {...setup({ target })} />);
  expect(refresh).toHaveBeenCalledTimes(1);
  const connecting = row(studio.id);
  expect(connecting.textContent).toContain(t("composer.computer_picker_status_connecting"));
  await click(button("Check again", connecting));
  expect(refresh).toHaveBeenCalledTimes(2);
  const footer = element("h3").parentElement?.parentElement;
  await click(button("Check again", footer));
  expect(refresh).toHaveBeenCalledTimes(3);
});

test.each([
  ["pending", "tools", t("composer.computer_setup_sandbox_tools"), t("composer.computer_picker_sandbox_off_pending")],
  ["busy", "only", t("composer.computer_setup_sandbox_only"), t("composer.computer_picker_busy")],
] as const)("a sandbox lock reports a %s turn-off result in %s mode", async (outcome, sandboxMode, reason, message) => {
  const onTurnOffSandbox = mock<NonNullable<SetupProps["onTurnOffSandbox"]>>().mockResolvedValue(outcome);
  const onOpenSandboxSettings = mock(() => {});
  await mount()(<ComputerSetupDialog {...setup({ target: makeTarget({ ...sandboxLock, sandboxMode }), onTurnOffSandbox, onOpenSandboxSettings })} />);
  const sandbox = element(sandboxSelector);
  expect(sandbox.textContent).toContain(reason);
  expect(sandbox.textContent).not.toContain(sandboxLock.lockedReason);
  await click(button("Turn off Sandbox", sandbox));
  expect(onTurnOffSandbox).toHaveBeenCalledTimes(1);
  expect(element('[role="status"]', sandbox).textContent).toBe(message);
  await click(button("Sandbox settings", sandbox));
  expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
});

test("a failed sandbox write shows the error and a subsequent unlocked list removes the notice", async () => {
  const onTurnOffSandbox = mock<NonNullable<SetupProps["onTurnOffSandbox"]>>()
    .mockRejectedValueOnce(new Error("Write failed")).mockResolvedValueOnce("off");
  const props = setup({ target: makeTarget(sandboxLock), onTurnOffSandbox });
  const render = mount();
  await render(<ComputerSetupDialog {...props} />);
  const sandbox = element(sandboxSelector);
  await click(button("Turn off Sandbox", sandbox));
  expect(element('[role="alert"]', sandbox).textContent).toBe(t("composer.computer_picker_sandbox_off_failed"));
  await click(button("Turn off Sandbox", sandbox));
  await render(<ComputerSetupDialog {...props} target={makeTarget()} />);
  expect(document.querySelector(sandboxSelector)).toBeNull();
});

test("an organization-required sandbox shows Ask your admin without actions", async () => {
  const lockedReason = t("composer.computer_picker_lock_sandbox_required_detail");
  const target = makeTarget({ lockedCode: "local_sandbox_required", lockedReason, sandboxMode: "only", selectedId: LOCAL_SANDBOX_ID });
  const onTurnOffSandbox = mock<NonNullable<SetupProps["onTurnOffSandbox"]>>().mockResolvedValue("off");
  await mount()(<ComputerSetupDialog {...setup({ target, onTurnOffSandbox })} />);
  const sandbox = element(sandboxSelector);
  expect(sandbox.textContent).toContain(lockedReason);
  expect(sandbox.textContent).toContain("Ask your admin");
  expect(sandbox.querySelector("button")).toBeNull();
});

test("the empty list offers Devices settings to add another computer", async () => {
  const target = makeTarget({ computers: [thisComputer, localSandbox, archive] });
  const onOpenDevicesSettings = mock(() => {});
  await mount()(<ComputerSetupDialog {...setup({ target, onOpenDevicesSettings })} />);
  expect(document.querySelector(rowSelector)).toBeNull();
  expect(element(dialogSelector).textContent).toContain("No other computers need setup.");
  expect(element("h3").textContent).toBe("Add another computer");
  await click(button("Open Settings > Devices"));
  expect(onOpenDevicesSettings).toHaveBeenCalledTimes(1);
});

test("a newly selectable computer drops out of the setup rows without reopening the dialog", async () => {
  const props = setup();
  const render = mount();
  await render(<ComputerSetupDialog {...props} />);
  const dialog = element(dialogSelector);
  expect(row(lab.id)).toBeTruthy();
  await render(<ComputerSetupDialog {...props} target={makeTarget({ computers: defaults.map(computer => computer.id === lab.id ? { ...computer, selectable: true } : computer) })} />);
  expect(element(dialogSelector)).toBe(dialog);
  expect(dialog.querySelector(`${rowSelector}[data-computer-id="${lab.id}"]`)).toBeNull();
  expect(row(studio.id)).toBeTruthy();
});
