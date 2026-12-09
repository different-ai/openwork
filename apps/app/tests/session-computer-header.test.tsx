import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { PickerComputer } from "@openwork/types/computer-picker";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import type { SessionComputerTarget } from "../src/react-app/domains/session/surface/composer/use-session-computer";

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
const { ComputerHeaderProvider, SessionHeaderComputerSlot, SessionHeaderComputerPicker, useComputerHeaderFilled } =
  await import("../src/react-app/domains/session/surface/composer/session-computer-header");

const disposers: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of disposers.splice(0)) dispose(); });
});

const studio: PickerComputer = {
  id: "studio",
  name: "Studio Mac",
  kind: "desktop",
  provider: "openwork_desktop",
  platform: "darwin",
  host: null,
  online: true,
  lastActiveAt: null,
  lastInteractedAt: null,
  selectable: true,
  unavailableReason: null,
};
const laptop: PickerComputer = { ...studio, id: "laptop", name: "Work laptop" };

function makeTarget(overrides: Partial<SessionComputerTarget> = {}): SessionComputerTarget {
  return {
    visible: true,
    computers: [studio, laptop],
    selectedId: studio.id,
    loading: false,
    error: null,
    pending: false,
    lockedReason: null,
    lockedCode: null,
    select: () => {},
    refresh: () => {},
    ...overrides,
  };
}

const pickerSelector = '[data-testid="composer-computer-picker"]';
const menuSelector = '[role="menu"][data-composer-computer-menu]';
const slotSelector = (slot: string) => `[data-session-header-computer-slot="${slot}"]`;
const optionSelector = (id: string) => `[data-testid="composer-computer-option"][data-computer-id="${id}"]`;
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
};

function HeaderScene({ slot = "primary", connection, workspaceId, withSlot = true, target }: SceneProps) {
  return (
    <ComputerHeaderProvider slot={slot} connection={connection} workspaceId={workspaceId}>
      <header>{withSlot ? <SessionHeaderComputerSlot slot={slot} /> : null}</header>
      <FilledProbe slot={slot} />
      {target ? <section data-chat-surface={slot}><SessionHeaderComputerPicker target={target} /></section> : null}
    </ComputerHeaderProvider>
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
  expect(element('[role="status"]', menu).textContent).toBe(lockedReason);
  const item = element('[data-testid="composer-computer-open-sandbox-settings"]', menu);
  expect(item.getAttribute("role")).toBe("menuitem");
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  expect(item.textContent).toBe("Open sandbox settings");
  await click(item);
  expectSettingsLocation(destination, "permissions");
});

test.each(settingsCases)("a disallowed cloud computer offers navigation to workspace Devices $context", async ({ workspaceId, destination }) => {
  const cloud: PickerComputer = {
    ...studio, id: "cloud", name: "Cloud sandbox", kind: "cloud_sandbox", provider: "daytona", platform: "linux",
    selectable: false, unavailableCode: "computer_not_allowed",
  };
  await mount()(<HeaderScene workspaceId={workspaceId} target={makeTarget({ computers: [studio, cloud] })} />);
  const menu = await openMenu(slotTrigger());
  expect(element(optionSelector(cloud.id), menu).getAttribute("aria-disabled")).toBe("true");
  const item = element('[data-testid="composer-computer-open-devices-settings"]', menu);
  expect(item.getAttribute("role")).toBe("menuitem");
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  expect(item.textContent).toBe("Open Settings > Devices");
  await click(item);
  expectSettingsLocation(destination, "devices");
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
