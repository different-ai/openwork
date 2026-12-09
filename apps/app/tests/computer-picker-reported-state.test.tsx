import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, type PickerComputer } from "@openwork/types/computer-picker";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ComputerPicker } = await import("../src/react-app/domains/session/surface/composer/computer-picker");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { t } = await import("@/i18n");
type ComputerPickerProps = Parameters<typeof ComputerPicker>[0];
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const dispose of cleanup.splice(0)) dispose(); });
});

const now = Date.parse("2026-12-08T12:00:00Z");
const lockedReason = "This chat can't run on another computer while the local sandbox is enabled for this folder.";
const studioReason = "Studio Mac isn't set to take work from other computers. Its owner decides whether to allow it.";
const laptopReason = "Work laptop doesn't take work from this computer. Its owner chooses which computers may in Settings > Devices on Work laptop.";

function computer(id: string, name: string, overrides: Partial<PickerComputer> = {}): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin",
    host: null, online: true, lastActiveAt: new Date(now).toISOString(), lastInteractedAt: null,
    selectable: true, unavailableReason: null, ...overrides,
  };
}

const thisComputer = computer(THIS_COMPUTER_ID, "This computer", { kind: "this_computer" });
const sandbox = computer(LOCAL_SANDBOX_ID, "Local sandbox", { kind: "local_sandbox", provider: "microsandbox" });
const studio = computer("studio", "Studio Mac", { selectable: false, unavailableReason: studioReason });
const laptop = computer("work-laptop", "Work laptop", { selectable: false, unavailableReason: laptopReason });
const legacyComputers = [thisComputer, sandbox, studio, laptop];
const computers: PickerComputer[] = [
  thisComputer,
  sandbox,
  { ...studio, unavailableCode: "computer_not_allowed" },
  { ...laptop, unavailableCode: "source_not_allowed" },
];

function element<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document): T {
  const match = parent.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

const sandboxSettingsSelector = '[data-testid="composer-computer-open-sandbox-settings"]';
const option = (popup: HTMLElement, id: string) => element(`[data-testid="composer-computer-option"][data-computer-id="${id}"]`, popup);

async function mount(overrides: Partial<ComputerPickerProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  const onSelect = mock((_id: string) => {});
  const onOpenSandboxSettings = mock(() => {});
  await act(async () => {
    root.render(
      <TooltipProvider>
        <ComputerPicker
          computers={computers}
          selectedId={THIS_COMPUTER_ID}
          now={now}
          onSelect={onSelect}
          lockedCode="local_sandbox"
          lockedReason={t("composer.computer_picker_locked_sandbox")}
          onOpenSandboxSettings={onOpenSandboxSettings}
          connection="connected"
          {...overrides}
        />
      </TooltipProvider>,
    );
  });

  const trigger = element<HTMLButtonElement>('[data-testid="composer-computer-picker"]', host);
  const open = async () => {
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    return element('[role="menu"]');
  };
  return { trigger, open, onSelect, onOpenSandboxSettings };
}

function expectDisabledHint(row: HTMLElement, ...phrases: string[]) {
  expect(row.getAttribute("aria-disabled")).toBe("true");
  const description = document.getElementById(row.getAttribute("aria-describedby") ?? "");
  expect(row.contains(description)).toBe(true);
  for (const phrase of phrases) {
    expect(row.textContent).toContain(phrase);
    expect(description?.textContent).toContain(phrase);
  }
  return description;
}

function expectDesktopHints(popup: HTMLElement) {
  const studioRow = option(popup, studio.id);
  expectDisabledHint(studioRow, "Settings > Devices", t("settings.devices.sharing_toggle"));
  expect(studioRow.textContent).not.toContain("Its owner decides");
  expectDisabledHint(option(popup, laptop.id), t("settings.devices.sharing_sources"));
}

test("the sandbox lock explains where to turn it off and offers an enabled settings action", async () => {
  const { trigger, open, onOpenSandboxSettings } = await mount();
  const popup = await open();
  const notice = element('[role="status"]', popup);
  expect(notice.textContent).toContain("OpenWork Sandbox is on");
  expect(notice.textContent).toContain("Settings > Permissions");
  expect(notice.textContent).toContain("only an admin can change that");
  expect(notice.textContent).not.toContain("for this folder");
  const settings = element(sandboxSettingsSelector, popup);
  expect(settings.getAttribute("role")).toBe("menuitem");
  expect(settings.getAttribute("aria-disabled")).not.toBe("true");
  expect(settings.textContent).toBe("Open sandbox settings");
  const thisRow = option(popup, THIS_COMPUTER_ID);
  expect(thisRow.getAttribute("aria-checked")).toBe("true");
  expect(thisRow.getAttribute("aria-disabled")).not.toBe("true");
  expect(option(popup, LOCAL_SANDBOX_ID).getAttribute("aria-disabled")).toBe("true");
  await act(async () => { settings.click(); });
  expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("the disabled desktops name the exact sharing controls even under the sandbox lock", async () => {
  const { open } = await mount();
  expectDesktopHints(await open());
});

test("without the sandbox lock, local options are enabled and desktops still explain why they are disabled", async () => {
  const { open, onSelect } = await mount({ lockedCode: null, lockedReason: null });
  const popup = await open();
  expect(popup.querySelector('[role="status"]')).toBeNull();
  expect(popup.querySelector(sandboxSettingsSelector)).toBeNull();
  expect(popup.textContent).not.toContain(t("composer.computer_picker_open_sandbox_settings"));
  const thisRow = option(popup, THIS_COMPUTER_ID);
  const sandboxRow = option(popup, LOCAL_SANDBOX_ID);
  expect(thisRow.textContent).toContain("This computer");
  expect(thisRow.getAttribute("aria-checked")).toBe("true");
  expect(thisRow.getAttribute("aria-disabled")).not.toBe("true");
  expect(sandboxRow.textContent).toContain("Local sandbox");
  expect(sandboxRow.getAttribute("aria-disabled")).not.toBe("true");
  expectDesktopHints(popup);
  await act(async () => { sandboxRow.click(); });
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(LOCAL_SANDBOX_ID);
});

test("an old server's lock and disabled reasons are unchanged and offer no settings action", async () => {
  const { open } = await mount({ computers: legacyComputers, lockedCode: null, lockedReason });
  const popup = await open();
  expect(element('[role="status"]', popup).textContent).toBe(lockedReason);
  expect(expectDisabledHint(option(popup, studio.id), studioReason)?.textContent).toBe(studioReason);
  expect(expectDisabledHint(option(popup, laptop.id), laptopReason)?.textContent).toBe(laptopReason);
  expect(popup.querySelector('[role="menuitem"]')).toBeNull();
});

test("the icon button names the selected computer and the app connection", async () => {
  const { trigger } = await mount();
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger.textContent).toBe("");
  expect(trigger.querySelector("svg")).not.toBeNull();
  expect(trigger.getAttribute("aria-label")).toBe("Where this chat runs: This computer. OpenWork is connected.");
});
