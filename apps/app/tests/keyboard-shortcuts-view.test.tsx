/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { actionKeys, useActionShortcutsStore } = await import("../src/react-app/kernel/app-actions");
const { KeyboardShortcutsView } = await import("../src/react-app/domains/settings/pages/keyboard-shortcuts-view");
type Root = import("react-dom/client").Root;

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

let pushToTalkEnabled = true;
let restrictionSpy: ReturnType<typeof spyOn> | null = null;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: InstanceType<typeof QueryClient> | null = null;

beforeEach(() => {
  pushToTalkEnabled = true;
  restrictionSpy = spyOn(desktopConfig, "useCheckDesktopRestriction").mockReturnValue(() => false);
  useActionShortcutsStore.getState().resetAction("dictation.hold");
});

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount(); });
    root = null;
  }
  queryClient?.clear();
  queryClient = null;
  container?.remove();
  container = null;
  document.body.innerHTML = "";
  useActionShortcutsStore.getState().resetAction("dictation.hold");
  restrictionSpy?.mockRestore();
  restrictionSpy = null;
});

async function mount(os: "macos" | "windows" | "linux") {
  container = document.createElement("div");
  document.body.append(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <PlatformProvider value={{ ...createDefaultPlatform(), os }}>
        <QueryClientProvider client={queryClient!}>
          <KeyboardShortcutsView
            client={null}
            pickerOptions={[]}
            baseUrl="http://localhost"
            directory=""
            pushToTalkEnabled={pushToTalkEnabled}
            onOpenProviders={() => {}}
          />
        </QueryClientProvider>
      </PlatformProvider>,
    );
  });
}

function holdRow(): HTMLElement {
  const row = container?.querySelector<HTMLElement>('[data-testid="action-shortcut-row"][data-action="dictation.hold"]');
  if (!row) throw new Error("Missing dictation.hold row");
  return row;
}

function holdButton(): HTMLButtonElement {
  const button = holdRow().querySelector<HTMLButtonElement>("[data-shortcut-recorder]");
  if (!button) throw new Error("Missing Hold to dictate recorder button");
  return button;
}

async function startRecordingHold() {
  await act(async () => { holdButton().click(); });
  const button = holdRow().querySelector<HTMLButtonElement>('[data-shortcut-recorder="recording"]');
  if (!button) throw new Error("Missing active Hold to dictate recorder");
  return button;
}

async function dispatchKey(
  target: EventTarget,
  type: "keydown" | "keyup",
  init: KeyboardEventInit,
  options?: { altGraph?: boolean },
) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  const isAltGraph = options?.altGraph ?? init.key === "AltGraph";
  // Happy DOM's getModifierState("AltGraph") erroneously aliases altKey; real browsers return false for Option/Alt.
  event.getModifierState = (key: string) => {
    if (key === "AltGraph") return isAltGraph;
    if (key === "Meta") return event.metaKey;
    if (key === "Control") return event.ctrlKey;
    if (key === "Alt") return event.altKey;
    if (key === "Shift") return event.shiftKey;
    return false;
  };
  await act(async () => { target.dispatchEvent(event); });
}

test("hides Hold to dictate row when dictationPushToTalk flag is off", async () => {
  pushToTalkEnabled = false;
  await mount("macos");
  expect(container?.querySelector('[data-action="dictation.hold"]')).toBeNull();
});

test("Hold to dictate row shows uniform Set key recorder and OS-specific subtitle", async () => {
  await mount("macos");
  expect(holdButton().textContent).toBe("Set key");
  expect(holdRow().textContent).toContain("Hold Right ⌥, Left ⌥, Right ⌘, ⌃, or a key combo");

  await act(async () => { root?.unmount(); });
  root = null;
  container?.remove();
  container = null;

  await mount("windows");
  expect(holdButton().textContent).toBe("Set key");
  expect(holdRow().textContent).toContain("Hold Right Ctrl or a key combo");
});

test("recorder captures press-and-release Right Option on macOS", async () => {
  await mount("macos");
  const recorder = await startRecordingHold();
  const status = holdRow().querySelector('[role="status"]');
  expect(status?.textContent).toContain("Right ⌥");

  await dispatchKey(recorder, "keydown", { key: "Alt", code: "AltRight", location: 2, altKey: true });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBeNull();
  expect(status?.textContent).toBe("Release Right ⌥ to use, or press another key…");

  await dispatchKey(recorder, "keyup", { key: "Alt", code: "AltRight", location: 2, altKey: false });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:AltRight");
  expect(holdButton().textContent).toBe("Right ⌥");
});

test("recorder falls back to chord recording when Meta+D follows AltRight", async () => {
  await mount("macos");
  const recorder = await startRecordingHold();

  await dispatchKey(recorder, "keydown", { key: "Alt", code: "AltRight", location: 2, altKey: true });
  await dispatchKey(recorder, "keydown", { key: "Meta", code: "MetaLeft", location: 1, altKey: true, metaKey: true });
  await dispatchKey(recorder, "keydown", { key: "d", code: "KeyD", altKey: true, metaKey: true });

  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Mod+Alt+D");
  expect(holdButton().textContent).toBe("⌥⌘D");
});

test("recorder handles repeat: true on ControlRight on Windows/Linux", async () => {
  await mount("linux");
  const recorder = await startRecordingHold();

  await dispatchKey(recorder, "keydown", { key: "Control", code: "ControlRight", location: 2, ctrlKey: true });
  await dispatchKey(recorder, "keydown", { key: "Control", code: "ControlRight", location: 2, ctrlKey: true, repeat: true });
  expect(holdRow().querySelector('[role="status"]')?.textContent).toBe("Release Right Ctrl to use, or press another key…");
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBeNull();

  await dispatchKey(recorder, "keyup", { key: "Control", code: "ControlRight", location: 2, ctrlKey: false });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:ControlRight");
  expect(holdButton().textContent).toBe("Right Ctrl");
});

test("recorder captures Right Command, Left Option, and Left Control on macOS", async () => {
  await mount("macos");

  const recorder1 = await startRecordingHold();
  await dispatchKey(recorder1, "keydown", { key: "Meta", code: "MetaRight", location: 2, metaKey: true });
  expect(holdRow().querySelector('[role="status"]')?.textContent).toBe("Release Right ⌘ to use, or press another key…");
  await dispatchKey(recorder1, "keyup", { key: "Meta", code: "MetaRight", location: 2, metaKey: false });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:MetaRight");
  expect(holdButton().textContent).toBe("Right ⌘");

  const recorder2 = await startRecordingHold();
  await dispatchKey(recorder2, "keydown", { key: "Alt", code: "AltLeft", location: 1, altKey: true });
  await dispatchKey(recorder2, "keyup", { key: "Alt", code: "AltLeft", location: 1, altKey: false });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:AltLeft");
  expect(holdButton().textContent).toBe("Left ⌥");

  const recorder3 = await startRecordingHold();
  await dispatchKey(recorder3, "keydown", { key: "Control", code: "ControlLeft", location: 1, ctrlKey: true });
  await dispatchKey(recorder3, "keyup", { key: "Control", code: "ControlLeft", location: 1, ctrlKey: false });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:ControlLeft");
  expect(holdButton().textContent).toBe("Left ⌃");
});

test("recorder shows guidance for MetaLeft, Shift, and AltGraph, and Escape cancels cleanly", async () => {
  await mount("macos");
  const recorder = await startRecordingHold();
  const status = holdRow().querySelector('[role="status"]');
  const expectedMacGuidance = "Use Right ⌥, Left ⌥, Right ⌘, or ⌃ alone, or combine ⌘ or ⌃ with a key.";

  await dispatchKey(recorder, "keydown", { key: "Meta", code: "MetaLeft", location: 1, metaKey: true });
  await dispatchKey(recorder, "keyup", { key: "Meta", code: "MetaLeft", location: 1, metaKey: false });
  expect(status?.textContent).toBe(expectedMacGuidance);
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBeNull();

  await dispatchKey(recorder, "keydown", { key: "Shift", code: "ShiftRight", location: 2, shiftKey: true });
  await dispatchKey(recorder, "keyup", { key: "Shift", code: "ShiftRight", location: 2, shiftKey: false });
  expect(status?.textContent).toBe(expectedMacGuidance);

  await dispatchKey(recorder, "keydown", { key: "AltGraph", code: "AltRight", location: 2, altKey: true });
  await dispatchKey(recorder, "keyup", { key: "AltGraph", code: "AltRight", location: 2, altKey: false });
  expect(status?.textContent).toBe(expectedMacGuidance);

  await dispatchKey(recorder, "keydown", { key: "Escape", code: "Escape" });
  expect(holdRow().querySelector('[data-shortcut-recorder="recording"]')).toBeNull();
  expect(holdButton().textContent).toBe("Set key");
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBeNull();
});

test("shows cross-OS mismatch notice when a macOS-only modifier hold is loaded on Windows/Linux", async () => {
  useActionShortcutsStore.getState().setActionKeys("dictation.hold", "Hold:AltRight");
  await mount("windows");
  expect(holdRow().textContent).toContain("Available on macOS — choose a key for this device");
  expect(holdButton().textContent).toBe("Right Alt");

  await act(async () => { root?.unmount(); });
  root = null;
  container?.remove();
  container = null;

  useActionShortcutsStore.getState().setActionKeys("dictation.hold", "Hold:MetaRight");
  await mount("linux");
  expect(holdRow().textContent).toContain("Available on macOS — choose a key for this device");
  expect(holdButton().textContent).toBe("Right Meta");
});
