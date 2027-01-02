import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MemoryRouter } from "react-router";
import { currentLocale, LANGUAGES, setLocale, t } from "../src/i18n";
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
const { SessionHeaderOrigin } = await import("../src/react-app/domains/session/chat/session-header-origin");
const { WorkbenchPaneHeader } = await import("../src/react-app/domains/session/chat/workbench-pane-header");
const { ComputerHeaderProvider, SessionHeaderComputerSlot, SessionHeaderComputerPicker } = await import("../src/react-app/domains/session/surface/composer/session-computer-header");

const noop = () => {};
const target: SessionComputerTarget = {
  visible: true,
  computers: [],
  selectedId: null,
  loading: false,
  error: null,
  pending: false,
  sandboxMode: null,
  lockedReason: null,
  lockedCode: null,
  select: noop,
  refresh: noop,
  refreshAndSelect: async () => false,
  turnOffSandbox: async () => "off",
  switchFromSandbox: async () => "pending",
};

const origins = [
  { local: true, connected: true, origin: "local", icon: ".lucide-laptop", label: "Runs on this computer · Connected" },
  { local: false, connected: false, origin: "remote", icon: ".lucide-cloud", label: "Runs remotely · Not connected" },
];

const originCases = LANGUAGES.flatMap(locale => origins.map(origin => ({ ...origin, locale })));

test.each(originCases)("the $origin origin and its unchanged tooltip show only without a picker ($locale)", async (fixture) => {
  const { local, connected, origin, icon, label, locale } = fixture;
  const previousLocale = currentLocale();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const originIcon = () => host.querySelector<HTMLElement>(`[data-session-header-origin="${origin}"]`);
  const picker = () => host.querySelector('[data-session-header-computer-slot="primary"] [data-testid="composer-computer-picker"]');
  const render = (visible: boolean) => act(async () => {
    root.render(
      <MemoryRouter>
        <TooltipProvider>
          <ComputerHeaderProvider slot="primary" connection={connected ? "connected" : "disconnected"}>
            <SessionHeaderOrigin local={local} connected={connected} />
            <SessionHeaderComputerSlot slot="primary" />
            <SessionHeaderComputerPicker target={{ ...target, visible }} />
          </ComputerHeaderProvider>
        </TooltipProvider>
      </MemoryRouter>,
    );
  });
  try {
    setLocale(locale);
    await render(false);
    const trigger = originIcon();
    if (!trigger) throw new Error("Missing origin icon");
    expect(trigger.querySelector(icon)).not.toBeNull();
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mouseenter"));
    });
    const translatedLabel = t("composer.computer_picker_tooltip_status", {
      where: t(local ? "composer.computer_picker_tooltip_this" : "composer.computer_picker_tooltip_remote"),
      connection: t(connected ? "composer.computer_picker_tooltip_connected" : "composer.computer_picker_tooltip_not_connected"),
    });
    if (locale === "en") expect(translatedLabel).toBe(label);
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe(translatedLabel);
    expect(picker()).toBeNull();

    await render(true);
    expect(picker()).not.toBeNull();
    expect(originIcon()).toBeNull();

    await render(false);
    expect(picker()).toBeNull();
    expect(originIcon()).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(previousLocale);
  }
});

test("a secondary pane only mounts its computer slot when requested, before the pane actions", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const slot = () => host.querySelector("[data-session-header-computer-slot]");
  const render = (computerSlot?: string) => act(async () => {
    root.render(<WorkbenchPaneHeader pane="secondary" computerSlot={computerSlot} session={{ sessionId: "x" }}
      workspaceTitle="Research workspace" showWorkspace focused onFocus={noop} onClose={noop} onArchive={noop} />);
  });
  try {
    await render();
    expect(slot()).toBeNull();
    await render("pane:x");
    expect(slot()?.getAttribute("data-session-header-computer-slot")).toBe("pane:x");
    expect(slot()?.nextElementSibling?.querySelectorAll("button")).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
