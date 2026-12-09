import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ComputerPicker } = await import("../src/react-app/domains/session/surface/composer/computer-picker");
type ComputerPickerProps = Parameters<typeof ComputerPicker>[0];
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of cleanup.splice(0)) dispose(); });
});

const now = Date.parse("2026-12-08T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
const unavailableReason = "Start Travel MacBook before sending work there.";
const lockedReason = "Wait for this chat to finish before changing where it runs.";

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin",
    host: null, online: true, lastActiveAt: daysAgo(1), lastInteractedAt: null,
    selectable: true, unavailableReason: null, ...overrides,
  };
}

const thisComputer = computer(THIS_COMPUTER_ID, "This computer", { kind: "this_computer", lastActiveAt: daysAgo(0) });
const computers = [
  computer("scratch", "Scratch VM", { kind: "cloud_sandbox", provider: "daytona", platform: "linux", online: false, lastActiveAt: daysAgo(10) }),
  computer("travel", "Travel MacBook", { online: false, lastActiveAt: daysAgo(5), selectable: false, unavailableReason }),
  computer("studio", "Studio Mac", { lastInteractedAt: daysAgo(0) }),
  computer("build-mac", "Build box"),
  computer("build-vm", "Build box", { kind: "cloud_sandbox", provider: "daytona", platform: "linux" }),
  thisComputer,
  computer(LOCAL_SANDBOX_ID, "Local sandbox", { kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" }),
];

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): T {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const optionSelector = '[data-testid="composer-computer-option"]';
const options = () => [...document.querySelectorAll<HTMLElement>(optionSelector)];
const option = (id: string) => element(`${optionSelector}[data-computer-id="${id}"]`);
const heading = (group: "recent" | "inactive") => `[data-testid="composer-computer-group-${group}"]`;
const menu = () => element('[role="menu"]');

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
}

async function mount(overrides: Partial<ComputerPickerProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  const onSelect = mock((_id: string) => {});
  const onOpenChange = mock((_open: boolean) => {});
  await act(async () => {
    root.render(<ComputerPicker computers={computers} selectedId="studio" now={now} onSelect={onSelect} onOpenChange={onOpenChange} {...overrides} />);
  });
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
  return { trigger, open, onSelect, onOpenChange };
}

test("the trigger names the selected computer and the menu lists recent options first", async () => {
  const { trigger, open, onOpenChange } = await mount();
  expect(trigger.textContent).toBe("Studio Mac");
  expect(trigger.title).toBe("Where this chat runs: Studio Mac");
  expect(trigger.getAttribute("aria-label")).toBe(trigger.title);
  expect(trigger.dataset.computerSelected).toBe("studio");
  expect(trigger.querySelector(".lucide-laptop")).not.toBeNull();

  expect((await open()).textContent).toContain("Run this chat on");
  expect(onOpenChange).toHaveBeenCalledWith(true, expect.anything());
  expect(element(heading("recent")).textContent).toBe("Recently active");
  expect(element(heading("inactive")).textContent).toBe("Not recently active");
  expect(options().map((row) => row.dataset.computerId)).toEqual([
    "studio", THIS_COMPUTER_ID, "build-mac", "build-vm", LOCAL_SANDBOX_ID, "travel", "scratch",
  ]);
  expect(options().map((row) => row.dataset.computerGroup)).toEqual([
    "recent", "recent", "recent", "recent", "recent", "inactive", "inactive",
  ]);
  expect(option("studio").getAttribute("role")).toBe("menuitemradio");
  expect(option("studio").getAttribute("aria-checked")).toBe("true");
  expect(option("scratch").getAttribute("aria-checked")).toBe("false");
  expect(option(LOCAL_SANDBOX_ID).textContent).toContain("Runs on Studio Mac");
});

test("same-name options give the Mac and Daytona VM distinct labels", async () => {
  const { open } = await mount();
  await open();
  const differentiator = '[data-testid="composer-computer-differentiator"]';
  for (const id of ["build-mac", "build-vm"]) expect(option(id).textContent).toContain("Build box");
  expect(element(differentiator, option("build-mac")).textContent).toBe("Mac");
  expect(element(differentiator, option("build-vm")).textContent).toBe("Daytona VM");
  expect(document.querySelectorAll(differentiator)).toHaveLength(2);
});

test("an inactive computer remains selectable and choosing it closes the menu", async () => {
  const { open, onSelect, onOpenChange } = await mount();
  await open();
  const scratch = option("scratch");
  expect(scratch.getAttribute("aria-disabled")).not.toBe("true");
  await click(scratch);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith("scratch");
  expect(onOpenChange).toHaveBeenLastCalledWith(false, expect.anything());
});

test("an unavailable computer explains why and clicking it does not select it", async () => {
  const { open, onSelect } = await mount();
  await open();
  const travel = option("travel");
  expect(travel.getAttribute("aria-disabled")).toBe("true");
  expect(travel.textContent).toContain(unavailableReason);
  await click(travel);
  expect(onSelect).not.toHaveBeenCalled();
});

test("a locked menu explains the lock once above the options and disables other computers", async () => {
  const { open, onSelect } = await mount({ lockedReason });
  const popup = await open();
  const notices = popup.querySelectorAll('[role="status"]');
  expect(notices).toHaveLength(1);
  const notice = element('[role="status"]', popup);
  expect(notice.textContent).toBe(lockedReason);
  expect(notice.querySelector(".lucide-lock")).not.toBeNull();
  expect(popup.textContent?.split(lockedReason)).toHaveLength(2);
  expect(Boolean(notice.compareDocumentPosition(option("studio")) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(options()).toHaveLength(computers.length);
  for (const row of options()) {
    expect(row.getAttribute("aria-disabled") === "true").toBe(row.dataset.computerId !== "studio");
  }
  await click(option("scratch"));
  expect(onSelect).not.toHaveBeenCalled();
});

test("an empty loading menu preserves row space with a skeleton and announces loading", async () => {
  const { open } = await mount({ computers: [], selectedId: null, loading: true });
  const popup = await open();
  expect(element('[role="status"]', popup).textContent).toBe("Loading your computers…");
  expect(popup.querySelector('[data-slot="skeleton"]')).not.toBeNull();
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

test("only this computer keeps its option and gives a quiet empty-state hint", async () => {
  const { open } = await mount({ computers: [thisComputer], selectedId: THIS_COMPUTER_ID });
  const popup = await open();
  expect(options()).toHaveLength(1);
  expect(option(THIS_COMPUTER_ID).getAttribute("aria-checked")).toBe("true");
  expect(popup.textContent).toContain("No other computers yet. Open OpenWork on another computer and sign in with the same account.");
  expect(popup.querySelector(heading("recent"))).toBeNull();
  expect(popup.querySelector(heading("inactive"))).toBeNull();
});

test("pending replaces the computer icon with a spinner while keeping the name", async () => {
  const { trigger } = await mount({ pending: true });
  expect(trigger.textContent).toBe("Studio Mac");
  expect(trigger.querySelector(".lucide-loader-circle")).not.toBeNull();
  expect(trigger.querySelector(".lucide-laptop")).toBeNull();
});

test("an unknown selection keeps its ID and uses the supplied fallback name", async () => {
  const { trigger } = await mount({ selectedId: "unknown", fallbackName: "Travel MacBook" });
  expect(trigger.textContent).toBe("Travel MacBook");
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: Travel MacBook");
  expect(trigger.dataset.computerSelected).toBe("unknown");
  expect(trigger.querySelector(".lucide-monitor")).not.toBeNull();
});

test("choosing the already selected computer does not call onSelect", async () => {
  const { open, onSelect } = await mount();
  await open();
  await click(option("studio"));
  expect(onSelect).not.toHaveBeenCalled();
});
