import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import type { SessionComputerTarget } from "../src/react-app/domains/session/surface/composer/use-session-computer";
import type { AllowComputerAccess } from "../src/react-app/kernel/computer-access";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { ComputerAccessProvider } = await import("../src/react-app/kernel/computer-access");
const toastError = mock((_message: string) => {});
const toast = Object.assign(mock((_message: string) => {}), { error: toastError });
mock.module("../src/components/ui/sonner", () => ({ toast }));

const { ComputerHeaderProvider, SessionHeaderComputerSlot, SessionHeaderComputerPicker, SessionHeaderComputerContent, useComputerHeaderFilled } =
  await import("../src/react-app/domains/session/surface/composer/session-computer-header");
const { CloudComputerControl } = await import("../src/react-app/domains/session/surface/composer/cloud-computer-control");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

const disposers: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of disposers.splice(0)) dispose(); });
  toast.mockClear();
  toastError.mockClear();
});

const studio: PickerComputer = {
  id: "studio",
  name: "Studio Mac",
  kind: "desktop",
  provider: "openwork_desktop",
  platform: "darwin",
  host: null,
  online: true,
  lastActiveAt: new Date().toISOString(),
  lastInteractedAt: null,
  selectable: true,
  unavailableReason: null,
};
const laptop: PickerComputer = { ...studio, id: "laptop", name: "Work laptop" };
const thisComputer: PickerComputer = { ...studio, id: THIS_COMPUTER_ID, name: "This computer", kind: "this_computer" };
const localSandbox: PickerComputer = {
  ...studio, id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER,
};
const ownedVm: PickerComputer = {
  ...studio, id: "cloud", name: "Lab VM", kind: "cloud_sandbox", provider: "daytona", platform: "linux",
  selectable: false, unavailableCode: "computer_not_allowed", canAllowAccess: true,
};
const sandboxLock = {
  lockedCode: "local_sandbox", lockedReason: "OpenWork Sandbox is on for every chat.", sandboxMode: "tools",
} as const;

function makeTarget(overrides: Partial<SessionComputerTarget> = {}): SessionComputerTarget {
  return {
    visible: true,
    computers: [studio, laptop],
    selectedId: studio.id,
    loading: false,
    error: null,
    pending: false,
    sandboxMode: null,
    lockedReason: null,
    lockedCode: null,
    select: () => {},
    refresh: () => {},
    refreshAndSelect: async () => true,
    turnOffSandbox: async () => "off",
    switchFromSandbox: async () => "switched",
    ...overrides,
  };
}

const pickerSelector = '[data-testid="composer-computer-picker"]';
const menuSelector = '[role="menu"][data-composer-computer-menu]';
const slotSelector = (slot: string) => `[data-session-header-computer-slot="${slot}"]`;
const optionSelector = (id: string) => `[data-testid="composer-computer-option"][data-computer-id="${id}"]`;
const addComputerSelector = '[data-testid="composer-computer-add"]';
const setupDialogSelector = '[data-testid="composer-computer-setup-dialog"]';
const setupRowSelector = (id: string) => `[data-testid="composer-computer-setup-row"][data-computer-id="${id}"]`;
const sandboxDialogSelector = '[data-testid="composer-computer-sandbox-off-dialog"]';
const sessionPath = "/workspace/ws_1/session/ses_1";

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): T {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

function FilledProbe({ slot }: { slot: string }) {
  return <output data-filled-probe={slot}>{String(useComputerHeaderFilled(slot))}</output>;
}

function LocationProbe() {
  const { pathname, state } = useLocation();
  return <output data-location-probe="" data-location-state={JSON.stringify(state)}>{pathname}</output>;
}

function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  disposers.push(() => { root.unmount(); host.remove(); });
  return (children: ReactNode) => act(async () => {
    root.render(
      <MemoryRouter initialEntries={[sessionPath]}>
        <TooltipProvider>
          <LocationProbe />
          {children}
        </TooltipProvider>
      </MemoryRouter>,
    );
  });
}

type SceneProps = {
  slot?: string;
  connection?: "connected" | "disconnected";
  workspaceId?: string;
  withSlot?: boolean;
  target?: SessionComputerTarget;
  computerContent?: ReactNode;
};

function HeaderScene({ slot = "primary", connection, workspaceId, withSlot = true, target, computerContent }: SceneProps) {
  return (
    <>
      <header>{withSlot ? <SessionHeaderComputerSlot slot={slot} /> : null}</header>
      <FilledProbe slot={slot} />
      <ComputerHeaderProvider slot={slot} connection={connection} workspaceId={workspaceId}>
        <section data-chat-surface={slot}>
          {target ? <SessionHeaderComputerPicker target={target} /> : null}
          {computerContent !== undefined ? <SessionHeaderComputerContent>{computerContent}</SessionHeaderComputerContent> : null}
        </section>
      </ComputerHeaderProvider>
    </>
  );
}

function slotTrigger(slot = "primary") {
  return element<HTMLButtonElement>(pickerSelector, element(slotSelector(slot)));
}

async function openMenu(trigger: HTMLButtonElement) {
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    trigger.click();
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  return element(menuSelector);
}

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
}

async function press(target: Element, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

test.each([
  { connection: "connected", status: "OpenWork is connected" },
  { connection: "disconnected", status: "OpenWork is not connected" },
] as const)("the $connection picker appears in the header slot, not the chat surface", async ({ connection, status }) => {
  await mount()(<HeaderScene connection={connection} target={makeTarget()} />);
  const trigger = slotTrigger();
  expect(document.querySelectorAll(pickerSelector)).toHaveLength(1);
  expect(element('[data-chat-surface="primary"]').querySelector(pickerSelector)).toBeNull();
  expect(trigger.getAttribute("aria-label")).toBe(`Where this chat runs: Studio Mac. ${status}.`);
});

test.each([
  { change: "the surface unmounts", target: undefined },
  { change: "the target becomes hidden", target: makeTarget({ visible: false }) },
])("the slot is only filled while the picker is portaled, then clears when $change", async ({ target }) => {
  const render = mount();
  const filled = () => element('[data-filled-probe="primary"]').textContent;
  await render(<HeaderScene />);
  expect(filled()).toBe("false");
  await render(<HeaderScene target={makeTarget()} />);
  expect(filled()).toBe("true");
  expect(slotTrigger()).toBe(document.querySelector(pickerSelector));
  await render(<HeaderScene target={target} />);
  expect(filled()).toBe("false");
  expect(element(slotSelector("primary")).childNodes).toHaveLength(0);
  expect(document.querySelector(pickerSelector)).toBeNull();
});

test("a picker without a provider does not fill a mounted slot", async () => {
  await mount()(<><SessionHeaderComputerSlot slot="primary" /><SessionHeaderComputerPicker target={makeTarget()} /></>);
  expect(element(slotSelector("primary")).childNodes).toHaveLength(0);
  expect(document.querySelector(pickerSelector)).toBeNull();
});

test("a picker with no mounted slot does not appear anywhere", async () => {
  await mount()(<HeaderScene withSlot={false} target={makeTarget()} />);
  expect(document.querySelector(slotSelector("primary"))).toBeNull();
  expect(document.querySelector(pickerSelector)).toBeNull();
});

test("an initially hidden target does not fill a mounted slot", async () => {
  await mount()(<HeaderScene target={makeTarget({ visible: false })} />);
  expect(element(slotSelector("primary")).childNodes).toHaveLength(0);
  expect(document.querySelector(pickerSelector)).toBeNull();
});

test.each([
  { first: "surface picker", withSlot: false },
  { first: "header slot", withSlot: true },
])("the portal connects when the $first mounts first", async ({ withSlot }) => {
  const render = mount();
  const target = makeTarget();
  await render(<HeaderScene withSlot={withSlot} target={withSlot ? undefined : target} />);
  expect(document.querySelector(pickerSelector)).toBeNull();
  await render(<HeaderScene target={target} />);
  expect(slotTrigger().dataset.computerSelected).toBe(studio.id);
});

test("primary and pane:a have independent pickers and removing one leaves the other", async () => {
  const render = mount();
  const primaryTarget = makeTarget();
  const paneTarget = makeTarget({ selectedId: laptop.id });
  const view = (withPrimary: boolean) => (
    <>
      {withPrimary ? <HeaderScene target={primaryTarget} /> : null}
      <HeaderScene slot="pane:a" target={paneTarget} />
    </>
  );
  await render(view(true));
  expect(document.querySelectorAll(pickerSelector)).toHaveLength(2);
  expect(slotTrigger().getAttribute("aria-label")).toContain(studio.name);
  const paneTrigger = slotTrigger("pane:a");
  expect(paneTrigger.getAttribute("aria-label")).toContain(laptop.name);
  await render(view(false));
  expect(document.querySelector(slotSelector("primary"))).toBeNull();
  expect(document.querySelectorAll(pickerSelector)).toHaveLength(1);
  expect(slotTrigger("pane:a")).toBe(paneTrigger);
});

test("header content fills a late slot and disposes when the slot or its children go away", async () => {
  const render = mount();
  const content = <button type="button" data-cloud-control="">Cloud computer</button>;
  const selector = "[data-cloud-control]";
  const filled = () => element('[data-filled-probe="primary"]').textContent;
  await render(<HeaderScene withSlot={false} computerContent={content} />);
  expect(filled()).toBe("false");
  expect(document.querySelector(selector)).toBeNull();

  await render(<HeaderScene computerContent={content} />);
  const slot = element(slotSelector("primary"));
  expect(filled()).toBe("true");
  expect(element(selector, slot)).toBe(document.querySelector(selector));
  expect(element('[data-chat-surface="primary"]').querySelector(selector)).toBeNull();

  await render(<HeaderScene withSlot={false} computerContent={content} />);
  expect(filled()).toBe("false");
  expect(slot.childNodes).toHaveLength(0);
  expect(document.querySelector(selector)).toBeNull();

  await render(<HeaderScene computerContent={content} />);
  const replacement = element(slotSelector("primary"));
  expect(filled()).toBe("true");
  expect(element(selector, replacement).textContent).toBe("Cloud computer");
  await render(<HeaderScene computerContent={null} />);
  expect(element(slotSelector("primary"))).toBe(replacement);
  expect(replacement.childNodes).toHaveLength(0);
  expect(filled()).toBe("false");
});

test("the primary header switches between local and cloud pickers without changing the panel picker", async () => {
  const render = mount();
  const cache = new QueryClient();
  const localSelect = mock((_id: string) => {});
  const cloudSelect = mock((_id: string) => {});
  const panelSelect = mock((_id: string) => {});
  const refreshCloud = mock(() => {});
  const localTarget = makeTarget({ select: localSelect });
  const panelTarget = makeTarget({ selectedId: laptop.id, select: panelSelect });
  const cloudComputer = { id: "cloud-tower", label: "Cloud tower", online: true, folder: "/shared" };
  const computers = [cloudComputer];
  const client = { listCloudChatComputers: async () => ({ computers }) };
  const cloudControl = <CloudComputerControl client={client} org="org" scope="member" computers={computers}
    selectedId={cloudComputer.id} label={cloudComputer.label} loading={false} error={null} lockedReason={null}
    pending={false} refresh={refreshCloud} onSelect={cloudSelect} reselect />;
  const view = (cloud: boolean) => (
    <QueryClientProvider client={cache}>
      <HeaderScene target={cloud ? undefined : localTarget} computerContent={cloud ? cloudControl : undefined} />
      <HeaderScene slot="panel:cloud-thread" target={panelTarget} />
    </QueryClientProvider>
  );
  const filled = (slot: string) => element(`[data-filled-probe="${slot}"]`).textContent;
  await render(view(false));
  const slot = element(slotSelector("primary"));
  const localTrigger = slotTrigger();
  const panelTrigger = slotTrigger("panel:cloud-thread");
  expect(localTrigger.dataset.computerSelected).toBe(studio.id);
  expect(panelTrigger.dataset.computerSelected).toBe(laptop.id);

  await render(view(true));
  expect(element(slotSelector("primary"))).toBe(slot);
  expect(localTrigger.isConnected).toBe(false);
  expect(filled("primary")).toBe("true");
  expect(filled("panel:cloud-thread")).toBe("true");
  expect(slotTrigger("panel:cloud-thread")).toBe(panelTrigger);
  expect(document.querySelectorAll(pickerSelector)).toHaveLength(2);
  expect(element('[data-chat-surface="primary"]').querySelector(pickerSelector)).toBeNull();
  const cloudTrigger = slotTrigger();
  expect(cloudTrigger.dataset.computerSelected).toBe(cloudComputer.id);
  expect(cloudTrigger.textContent).toContain(cloudComputer.label);
  const cloudMenu = await openMenu(cloudTrigger);
  expect(cloudMenu.querySelector(optionSelector(laptop.id))).toBeNull();
  await click(element(optionSelector(cloudComputer.id), cloudMenu));
  expect(cloudSelect).toHaveBeenCalledTimes(1);
  expect(cloudSelect).toHaveBeenCalledWith(cloudComputer.id);
  expect(refreshCloud).toHaveBeenCalledTimes(1);
  expect(localSelect).not.toHaveBeenCalled();
  expect(panelSelect).not.toHaveBeenCalled();

  await openMenu(cloudTrigger);
  await render(view(false));
  expect(element(slotSelector("primary"))).toBe(slot);
  expect(cloudTrigger.isConnected).toBe(false);
  expect(document.querySelector(menuSelector)).toBeNull();
  expect(filled("primary")).toBe("true");
  expect(filled("panel:cloud-thread")).toBe("true");
  expect(slotTrigger("panel:cloud-thread")).toBe(panelTrigger);
  expect(document.querySelectorAll(pickerSelector)).toHaveLength(2);
  expect(slotTrigger().dataset.computerSelected).toBe(studio.id);
  const localMenu = await openMenu(slotTrigger());
  expect(localMenu.querySelector(optionSelector(cloudComputer.id))).toBeNull();
  await click(element(optionSelector(laptop.id), localMenu));
  expect(localSelect).toHaveBeenCalledTimes(1);
  expect(localSelect).toHaveBeenCalledWith(laptop.id);
  expect(cloudSelect).toHaveBeenCalledTimes(1);
  expect(panelSelect).not.toHaveBeenCalled();
});

test("opening refreshes once and choosing an enabled computer selects its id", async () => {
  const refresh = mock(() => {});
  const select = mock((_id: string) => {});
  await mount()(<HeaderScene target={makeTarget({ refresh, select })} />);
  expect(refresh).not.toHaveBeenCalled();
  const menu = await openMenu(slotTrigger());
  expect(refresh).toHaveBeenCalledTimes(1);
  const option = element(optionSelector(laptop.id), menu);
  expect(option.getAttribute("aria-disabled")).not.toBe("true");
  await click(option);
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith(laptop.id);
  expect(refresh).toHaveBeenCalledTimes(1);
});

const settingsCases = [
  { workspaceId: undefined, destination: "ws_1", context: "from the URL" },
  { workspaceId: "ws_2", destination: "ws_2", context: "from the pane" },
];

function expectSettingsLocation(workspaceId: string, tab: "permissions" | "devices") {
  const location = element("[data-location-probe]");
  expect(location.textContent).toBe(`/workspace/${workspaceId}/settings/${tab}`);
  expect(location.dataset.locationState).toBe(JSON.stringify({ workspaceId: "ws_1", sessionId: "ses_1" }));
}

test.each(settingsCases)("a sandbox lock explains why and opens workspace Permissions $context", async ({ workspaceId, destination }) => {
  const lockedReason = "OpenWork Sandbox is on, so this chat stays on this computer.";
  await mount()(<HeaderScene workspaceId={workspaceId} target={makeTarget({ lockedCode: "local_sandbox", lockedReason })} />);
  const menu = await openMenu(slotTrigger());
  const item = element('[data-testid="composer-computer-open-sandbox-settings"]', menu);
  expect(item.getAttribute("role")).toBe("menuitem");
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  expect(item.title).toBe(lockedReason);
  expect(item.textContent).toContain("Sandbox settings");
  await click(item);
  expectSettingsLocation(destination, "permissions");
});

test("ArrowDown opens the focused picker and Escape closes it and restores trigger focus", async () => {
  await mount()(<HeaderScene target={makeTarget()} />);
  const trigger = slotTrigger();
  await act(async () => { trigger.focus(); });
  expect(document.activeElement).toBe(trigger);
  await press(trigger, "ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const menu = element(menuSelector);
  const focusedItem = document.activeElement;
  expect(menu.contains(focusedItem)).toBe(true);
  if (!focusedItem) throw new Error("Missing menu focus");
  await press(focusedItem, "Escape");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

function dialogButton(dialog: HTMLElement, text: string) {
  const button = Array.from(dialog.querySelectorAll("button")).find((item) => item.textContent === text);
  if (!button) throw new Error(`Missing dialog button: ${text}`);
  return button;
}

async function chooseSandboxTarget(id: string) {
  const trigger = slotTrigger();
  const menu = await openMenu(trigger);
  await click(element(optionSelector(id), menu));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  return element(sandboxDialogSelector);
}

async function openSetupFromMenu(trigger: HTMLButtonElement, menu: HTMLElement) {
  const item = element(addComputerSelector, menu);
  await act(async () => { item.focus(); item.click(); });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  return element(setupDialogSelector);
}

async function openSetup() {
  const trigger = slotTrigger();
  return openSetupFromMenu(trigger, await openMenu(trigger));
}

async function closeSetup(dialog: HTMLElement) {
  const focused = document.activeElement;
  if (!focused || !dialog.contains(focused)) throw new Error("Missing setup dialog focus");
  await press(focused, "Escape");
  expect(document.querySelector(setupDialogSelector)).toBeNull();
}

async function expectSetupFocusRestored(trigger: HTMLButtonElement) {
  await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  expect(document.activeElement === trigger).toBe(true);
}

test("the picker shows the effective target and still blocks switching under a required sandbox lock", async () => {
  const render = mount();
  const target = makeTarget({ ...sandboxLock, selectedId: LOCAL_SANDBOX_ID, computers: [laptop, localSandbox], sandboxMode: "only" });
  await render(<HeaderScene target={target} />);
  expect(slotTrigger().dataset.computerSelected).toBe(LOCAL_SANDBOX_ID);
  await render(<HeaderScene target={{ ...target, lockedCode: "local_sandbox_required" }} />);
  const menu = await openMenu(slotTrigger());
  expect(element(optionSelector(LOCAL_SANDBOX_ID), menu).getAttribute("aria-checked")).toBe("true");
  expect(element(optionSelector(laptop.id), menu).getAttribute("aria-disabled")).toBe("true");
  expect(menu.querySelector('[data-testid="composer-computer-open-sandbox-settings"]')).toBeNull();
});

test.each([
  { computer: laptop, current: thisComputer, sandboxMode: "tools", text: "a chat can't run on Work laptop while it is on" },
  { computer: thisComputer, current: localSandbox, sandboxMode: "only", text: "To run this chat directly on this computer" },
  { computer: localSandbox, current: thisComputer, sandboxMode: "tools", text: "This chat will run inside the local sandbox on its own" },
] as const)("sandbox confirmation describes the target $computer.name and Cancel does not switch", async ({ computer, current, sandboxMode, text }) => {
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>().mockResolvedValue("switched");
  const select = mock<SessionComputerTarget["select"]>();
  const target = makeTarget({ ...sandboxLock, computers: [current, computer], selectedId: current.id, sandboxMode, switchFromSandbox, select });
  await mount()(<HeaderScene target={target} />);
  const trigger = slotTrigger();
  const dialog = await chooseSandboxTarget(computer.id);
  expect(element('[data-slot="alert-dialog-title"]', dialog).textContent).toBe("Turn off OpenWork Sandbox?");
  expect(element('[data-slot="alert-dialog-description"]', dialog).textContent).toContain(text);
  expect(element(slotSelector("primary")).contains(dialog)).toBe(false);
  expect(document.activeElement).toBe(dialogButton(dialog, "Cancel"));
  await click(dialogButton(dialog, "Cancel"));
  expect(document.querySelector(sandboxDialogSelector)).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(switchFromSandbox).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});

test("a completed sandbox switch closes the dialog and restores focus without a toast", async () => {
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>().mockResolvedValue("switched");
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, switchFromSandbox })} />);
  const trigger = slotTrigger();
  const dialog = await chooseSandboxTarget(laptop.id);
  await click(dialogButton(dialog, "Turn off and switch"));
  expect(switchFromSandbox).toHaveBeenCalledTimes(1);
  expect(switchFromSandbox).toHaveBeenCalledWith(laptop.id);
  expect(document.querySelector(sandboxDialogSelector)).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(toast).not.toHaveBeenCalled();
  expect(toastError).not.toHaveBeenCalled();
});

test("confirming a sandbox switch runs once, keeps focus, and blocks cancellation while pending", async () => {
  const result = Promise.withResolvers<"pending">();
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>().mockReturnValue(result.promise);
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, switchFromSandbox })} />);
  const dialog = await chooseSandboxTarget(laptop.id);
  const confirm = dialogButton(dialog, "Turn off and switch");
  const cancel = dialogButton(dialog, "Cancel");
  await act(async () => { confirm.focus(); confirm.click(); confirm.click(); });
  expect(switchFromSandbox).toHaveBeenCalledTimes(1);
  expect(switchFromSandbox).toHaveBeenCalledWith(laptop.id);
  expect(confirm.disabled).toBe(false);
  expect(confirm.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(confirm);
  expect(cancel.getAttribute("aria-disabled")).toBe("true");
  await click(cancel);
  await press(confirm, "Escape");
  expect(document.querySelector(sandboxDialogSelector)).toBe(dialog);
  await act(async () => { result.resolve("pending"); });
  expect(document.querySelector(sandboxDialogSelector)).toBeNull();
  expect(toast).toHaveBeenCalledWith("Saved. OpenWork Sandbox turns off when current tasks finish. Pick the computer again after that.");
});

test.each([
  { outcome: "required", message: "Your organization requires OpenWork Sandbox, so this chat can't run on another computer. Only an admin can change that." },
  { outcome: "off", message: "OpenWork Sandbox is now off. Pick the computer again." },
  { outcome: "busy", message: "Wait for this chat to finish before changing where it runs." },
] as const)("a $outcome sandbox-switch outcome closes confirmation and shows its toast", async ({ outcome, message }) => {
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>().mockResolvedValue(outcome);
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, switchFromSandbox })} />);
  const trigger = slotTrigger();
  const dialog = await chooseSandboxTarget(laptop.id);
  await click(dialogButton(dialog, "Turn off and switch"));
  expect(document.querySelector(sandboxDialogSelector)).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast).toHaveBeenCalledWith(message);
  expect(toastError).not.toHaveBeenCalled();
});

test("a rejected sandbox-settings write closes confirmation and shows a failure toast", async () => {
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>().mockRejectedValue(new Error("Write failed"));
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, switchFromSandbox })} />);
  const dialog = await chooseSandboxTarget(laptop.id);
  await click(dialogButton(dialog, "Turn off and switch"));
  expect(document.querySelector(sandboxDialogSelector)).toBeNull();
  expect(toastError).toHaveBeenCalledWith("OpenWork couldn't turn off OpenWork Sandbox. Try again.");
});

test("sandbox confirmation distinguishes same-name cloud computers and can scroll in a short viewport", async () => {
  const daytona: PickerComputer = { ...ownedVm, selectable: true, unavailableCode: null };
  const freestyle: PickerComputer = { ...daytona, id: "freestyle-vm", provider: "freestyle" };
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, computers: [studio, daytona, freestyle] })} />);
  const daytonaSwitch = await chooseSandboxTarget(daytona.id);
  expect(element('[data-slot="alert-dialog-description"]', daytonaSwitch).textContent).toContain("can't run on Lab VM (Daytona VM)");
  expect(daytonaSwitch.classList.contains("max-h-[calc(100dvh-2rem)]")).toBe(true);
  expect(daytonaSwitch.classList.contains("overflow-y-auto")).toBe(true);
  await click(dialogButton(daytonaSwitch, "Cancel"));
  const freestyleSwitch = await chooseSandboxTarget(freestyle.id);
  expect(element('[data-slot="alert-dialog-description"]', freestyleSwitch).textContent).toContain("can't run on Lab VM (Freestyle VM)");
});

test("the picker footer opens setup instead of listing blocked computers, and closing restores focus", async () => {
  await mount()(<HeaderScene target={makeTarget({ computers: [studio, ownedVm] })} />);
  const trigger = slotTrigger();
  const menu = await openMenu(trigger);
  expect(menu.textContent).not.toContain("Lab VM");
  expect(element(addComputerSelector, menu).textContent).toBe("Add a computer…");
  const dialog = await openSetupFromMenu(trigger, menu);
  expect(element('[data-slot="dialog-title"]', dialog).textContent).toBe("Add a computer");
  expect(element(setupRowSelector(ownedVm.id), dialog).textContent).toContain("Lab VM");
  expect(element(slotSelector("primary")).contains(dialog)).toBe(false);
  await closeSetup(dialog);
  await expectSetupFocusRestored(trigger);
});

test.each([true, false])("confirming setup access grants before refreshing and selecting (selectable: %s)", async (available) => {
  const result = Promise.withResolvers<void>();
  const allow = mock<AllowComputerAccess>().mockReturnValue(result.promise);
  const refreshAndSelect = mock<SessionComputerTarget["refreshAndSelect"]>().mockResolvedValue(available);
  await mount()(<ComputerAccessProvider allow={allow}>
    <HeaderScene target={makeTarget({ computers: [studio, ownedVm], refreshAndSelect })} />
  </ComputerAccessProvider>);
  const trigger = slotTrigger();
  const dialog = await openSetup();
  await click(dialogButton(element(setupRowSelector(ownedVm.id), dialog), "Allow access"));
  expect(element('[data-slot="dialog-title"]', dialog).textContent).toBe("Allow access to Lab VM?");
  await click(dialogButton(dialog, "Allow access"));
  expect(allow).toHaveBeenCalledTimes(1);
  expect(allow).toHaveBeenCalledWith(ownedVm.id, "/workspace");
  expect(refreshAndSelect).not.toHaveBeenCalled();
  await act(async () => { result.resolve(); });
  expect(refreshAndSelect).toHaveBeenCalledTimes(1);
  expect(refreshAndSelect).toHaveBeenCalledWith(ownedVm.id);
  expect(document.querySelector(setupDialogSelector)).toBeNull();
  await expectSetupFocusRestored(trigger);
  if (available) expect(toast).not.toHaveBeenCalled();
  else expect(toast).toHaveBeenCalledWith("Access allowed. Pick Lab VM again in a moment.");
});

test.each(settingsCases)("without an access provider the VM row opens workspace Devices $context", async ({ workspaceId, destination }) => {
  await mount()(<HeaderScene workspaceId={workspaceId} target={makeTarget({ computers: [studio, ownedVm] })} />);
  const dialog = await openSetup();
  await click(dialogButton(element(setupRowSelector(ownedVm.id), dialog), "Open settings"));
  expect(document.querySelector(setupDialogSelector)).toBeNull();
  expectSettingsLocation(destination, "devices");
});

test.each(settingsCases)("the setup Sandbox settings button opens workspace Permissions $context", async ({ workspaceId, destination }) => {
  await mount()(<HeaderScene workspaceId={workspaceId} target={makeTarget(sandboxLock)} />);
  const dialog = await openSetup();
  await click(dialogButton(dialog, "Sandbox settings"));
  expect(document.querySelector(setupDialogSelector)).toBeNull();
  expectSettingsLocation(destination, "permissions");
});

test("Turn off Sandbox in setup does not try to select a computer", async () => {
  const turnOffSandbox = mock<SessionComputerTarget["turnOffSandbox"]>().mockResolvedValue("off");
  const switchFromSandbox = mock<SessionComputerTarget["switchFromSandbox"]>();
  await mount()(<HeaderScene target={makeTarget({ ...sandboxLock, turnOffSandbox, switchFromSandbox })} />);
  const dialog = await openSetup();
  await click(dialogButton(dialog, "Turn off Sandbox"));
  expect(turnOffSandbox).toHaveBeenCalledTimes(1);
  expect(switchFromSandbox).not.toHaveBeenCalled();
});

test.each(settingsCases)("the Add another computer section opens workspace Devices $context", async ({ workspaceId, destination }) => {
  await mount()(<HeaderScene workspaceId={workspaceId} target={makeTarget()} />);
  const dialog = await openSetup();
  expect(dialog.textContent).toContain("Add another computer");
  await click(dialogButton(dialog, "Open Settings > Devices"));
  expect(document.querySelector(setupDialogSelector)).toBeNull();
  expectSettingsLocation(destination, "devices");
});

test("a newly selectable VM moves from setup into the picker without a reload", async () => {
  const render = mount();
  const target = makeTarget({ computers: [studio, ownedVm] });
  await render(<HeaderScene target={target} />);
  const trigger = slotTrigger();
  const menu = await openMenu(trigger);
  expect(menu.querySelector(optionSelector(ownedVm.id))).toBeNull();
  const dialog = await openSetupFromMenu(trigger, menu);
  expect(element(setupRowSelector(ownedVm.id), dialog).textContent).toContain("Lab VM");
  await act(async () => { dialogButton(dialog, "Check again").focus(); });
  await render(<HeaderScene target={{ ...target, computers: [studio, { ...ownedVm, selectable: true, unavailableCode: null }] }} />);
  expect(element(setupDialogSelector)).toBe(dialog);
  expect(dialog.querySelector(setupRowSelector(ownedVm.id))).toBeNull();
  await closeSetup(dialog);
  expect(slotTrigger()).toBe(trigger);
  const refreshedMenu = await openMenu(trigger);
  expect(element(optionSelector(ownedVm.id), refreshedMenu).textContent).toContain("Lab VM");
});
