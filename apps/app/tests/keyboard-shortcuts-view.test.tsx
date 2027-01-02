/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientApp, PartHost, UI } from "@openwork/ui/modules";
import type { KeyboardShortcutsViewProps } from "../src/react-app/domains/settings/pages/keyboard-shortcuts-view";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { createOpencodeClient } = await import("@opencode-ai/sdk/v2/client");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { actionKeys, useActionShortcutsStore } = await import("../src/react-app/kernel/app-actions");
const { useModelShortcutsStore } = await import("../src/react-app/domains/shortcuts/model-shortcuts-store");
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

async function mount(
  os: "macos" | "windows" | "linux",
  host?: PartHost,
  { pickerOptions = [], client = null }: Partial<Pick<KeyboardShortcutsViewProps, "pickerOptions" | "client">> = {},
) {
  container = document.createElement("div");
  document.body.append(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  const view = (
    <KeyboardShortcutsView
      client={client}
      pickerOptions={pickerOptions}
      baseUrl="http://localhost"
      directory=""
      pushToTalkEnabled={pushToTalkEnabled}
      onOpenProviders={() => {}}
    />
  );
  await act(async () => {
    root?.render(
      <PlatformProvider value={{ ...createDefaultPlatform(), os }}>
        <QueryClientProvider client={queryClient!}>
          {host ? <PublicParts environment={{ host }}>{view}</PublicParts> : view}
        </QueryClientProvider>
      </PlatformProvider>,
    );
  });
}

type ShortcutUI = NonNullable<NonNullable<UI["settings"]>["shortcuts"]>;

function plan(shortcuts: ShortcutUI, activePage = "shortcuts", disabled: string[] = []) {
  const app: ClientApp = {
    id: "test", name: "Test", version: "1",
    sources: [{
      id: "keys", name: "Keys", version: "1", entry: "client.tsx", digest: "test",
      files: [], permissions: [], features: {}, exports: { settings: { shortcuts } },
    }],
  };
  return compose(app, { app, workspaceId: "test", recording: false, activePage }, { disabled });
}

function buttonNamed(text: string) {
  const button = Array.from(container?.querySelectorAll("button") ?? []).find(node => node.textContent?.trim() === text);
  if (!button) throw new Error(`Missing ${text} button`);
  return button;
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

test("model shortcuts distinguish Cloud providers and show the warning for the selected key", async () => {
  const pickerOptions = ["North", "South"].map((description, index) => ({
    providerID: "openwork", providerInstanceId: `ipr_${String(index).repeat(26)}`, providerType: "openai",
    modelID: `gwm_${index}`, title: "Same model", description, isFree: false,
    behaviorTitle: "Reasoning", behaviorLabel: "Default", behaviorDescription: "", behaviorValue: null,
    ...(index === 0 ? { problem: "Key rejected" } : {}),
  }));
  const store = useModelShortcutsStore.getState();
  for (const [index, option] of pickerOptions.entries()) {
    store.save({ id: option.modelID, keys: `Mod+Alt+${index + 1}`, action: {
      type: "model.switch", providerID: option.providerID, modelID: option.modelID, effort: null, fast: false,
    } });
  }
  try {
    await mount("macos", undefined, { pickerOptions });
    const rows = Array.from(container?.querySelectorAll('[data-testid="model-shortcut-row"]') ?? [], row => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row?.includes("Same model (North)"))).toContain("Key rejected");
    expect(rows.find(row => row?.includes("Same model (South)"))).not.toContain("Key rejected");
    expect(rows.join()).not.toMatch(/gwm_|ipr_/);
  } finally {
    await act(async () => { for (const option of pickerOptions) store.remove(option.modelID); });
  }
});

test("a conditional editor sibling and its selective undo keep focus, validation and chord capture", async () => {
  const host = createPartHost();
  await mount("macos", host, { pickerOptions: [{
    providerID: "test", modelID: "local", title: "Example", isFree: false,
    behaviorTitle: "Reasoning", behaviorLabel: "Default", behaviorDescription: "", behaviorValue: null,
  }] });
  const change: ShortcutUI = {
    editor: {
      before: [{
        id: "note", when: state => state.activePage === "shortcuts",
        render: ({ recording }) => recording ? <span data-note="">Listening</span> : null,
      }],
      keyName: { label: "Binding" },
    },
  };
  await act(async () => host.commit(plan(change, "elsewhere").parts));
  await act(async () => buttonNamed("Add model shortcut").click());
  const editor = container?.querySelector('[data-testid="model-shortcut-editor"]');
  const recorder = editor?.querySelector<HTMLButtonElement>("[data-shortcut-recorder]");
  if (!editor || !recorder) throw new Error("Missing shortcut editor");
  await act(async () => { recorder.focus(); recorder.click(); });
  await dispatchKey(recorder, "keydown", { code: "KeyF", key: "f", shiftKey: true, metaKey: true });
  const save = buttonNamed("Save shortcut");
  const checkCapture = () => {
    expect(container?.querySelector('[data-testid="model-shortcut-editor"]')).toBe(editor);
    expect(document.activeElement).toBe(recorder);
    expect(recorder.dataset.shortcutRecorder).toBe("recording");
    expect(editor.querySelector('[role="status"]')?.textContent).toContain("used for search sessions");
    expect(save.disabled).toBe(true);
    expect(editor.textContent).toContain("Binding");
  };
  expect(container?.querySelector("[data-note]")).toBeNull();
  checkCapture();
  const { parts, report } = plan(change);
  await act(async () => host.commit(parts));
  expect(editor.previousElementSibling?.textContent).toBe("Listening");
  checkCapture();
  const item = report.items.find(entry => entry.target === "settings.shortcuts.editor");
  if (!item) throw new Error("Missing editor addition");
  await act(async () => host.commit(plan(change, "shortcuts", [item.id]).parts));
  expect(container?.querySelector("[data-note]")).toBeNull();
  checkCapture();
  await dispatchKey(recorder, "keydown", { code: "Digit8", key: "8", metaKey: true, altKey: true });
  expect(recorder.textContent).toBe("⌥⌘8");
  expect(save.disabled).toBe(false);
  expect(editor.querySelector('[role="status"]')?.textContent).toBe("");
  await act(async () => save.click());
  const saved = useModelShortcutsStore.getState().shortcuts.find(entry => entry.action.providerID === "test");
  if (!saved) throw new Error("Missing saved model shortcut");
  try {
    expect(saved.keys).toBe("Mod+Alt+8");
    expect(container?.querySelector('[data-testid="model-shortcut-row"] kbd')?.textContent).toBe("⌥⌘8");
  } finally {
    await act(async () => useModelShortcutsStore.getState().remove(saved.id));
  }
});

test("a live addition targets one action while a held modifier survives insertion and removal", async () => {
  const host = createPartHost();
  await mount("macos", host);
  const recorder = holdButton();
  await act(async () => recorder.focus());
  await startRecordingHold();
  await dispatchKey(recorder, "keydown", { key: "Alt", code: "AltRight", location: 2, altKey: true });
  const change: ShortcutUI = {
    recorder: { before: [{
      id: "held", when: state => state.activePage === "shortcuts",
      render: ({ actionId, recording }) => actionId === "dictation.hold" && recording ? <b data-held="">Listening</b> : null,
    }] },
  };
  await act(async () => host.commit(plan(change).parts));
  expect(container?.querySelectorAll("[data-held]").length).toBe(1);
  expect(recorder.previousElementSibling?.textContent).toBe("Listening");
  expect(document.activeElement).toBe(recorder);
  await act(async () => host.commit(plan(change, "elsewhere").parts));
  expect(container?.querySelector("[data-held]")).toBeNull();
  expect(holdButton()).toBe(recorder);
  expect(document.activeElement).toBe(recorder);
  expect(holdRow().querySelector('[role="status"]')?.textContent).toContain("Release Right ⌥");
  await dispatchKey(recorder, "keyup", { key: "Alt", code: "AltRight", location: 2 });
  expect(actionKeys(useActionShortcutsStore.getState(), "dictation.hold")).toBe("Hold:AltRight");
});

test("only the reset title changes and the native reset restores the default", async () => {
  const host = createPartHost();
  const id = "command-palette.toggle";
  useActionShortcutsStore.getState().setActionKeys(id, "Mod+Alt+I");
  try {
    await mount("windows", host);
    const row = container?.querySelector('[data-action="command-palette.toggle"]');
    const reset = row?.querySelector<HTMLButtonElement>('[title="Reset to default"]');
    if (!row || !reset) throw new Error("Missing reset control");
    const native = row.innerHTML;
    const { parts } = plan({ actions: { row: { reset: { title: "Restore binding" } } } });
    await act(async () => host.commit(parts));
    expect(reset.title).toBe("Restore binding");
    expect(row.querySelector('[title="Clear key"]')).not.toBeNull();
    expect(reset.getAttribute("aria-label")).toBe("Reset Command palette to Ctrl+K");
    await act(async () => host.commit(new Map()));
    expect(row.innerHTML).toBe(native);
    await act(async () => host.commit(parts));
    await act(async () => reset.click());
    expect(actionKeys(useActionShortcutsStore.getState(), id)).toBe("Mod+K");
    expect(row.querySelector("[data-shortcut-recorder]")?.textContent).toBe("Ctrl+K");
  } finally {
    await act(async () => useActionShortcutsStore.getState().resetAction(id));
  }
});

test("the resolver rejects attempts to replace protected recorders, OS restrictions or validation", async () => {
  const host = createPartHost();
  useActionShortcutsStore.getState().setActionKeys("dictation.hold", "Hold:AltRight");
  await mount("windows", host);
  const hide = { before: [], render: () => null };
  const attempts: ShortcutUI[] = [
    { actions: { row: { hint: hide } } },
    { recorder: hide },
    { recorder: { validation: hide } },
    { editor: { recorder: hide } },
    { editor: { validation: hide } },
    { models: { row: { status: hide } } },
  ];
  for (const attempt of attempts) {
    const rejected = plan(attempt);
    expect(rejected.report.features[0]?.error).toBeTruthy();
    expect(rejected.parts.size).toBe(0);
    await act(async () => host.commit(rejected.parts));
  }
  expect(holdRow().textContent).toContain("Available on macOS — choose a key for this device");
  const recorder = await startRecordingHold();
  await dispatchKey(recorder, "keydown", { key: "Alt", code: "AltRight", location: 2, altKey: true });
  await dispatchKey(recorder, "keyup", { key: "Alt", code: "AltRight", location: 2 });
  expect(holdRow().querySelector('[role="status"]')?.textContent).toContain("Right Ctrl");
  expect(recorder.dataset.shortcutRecorder).toBe("recording");
});

test("skill search retains focus, its query and filtered options when its placeholder changes and is restored", async () => {
  const host = createPartHost();
  const respond = async (request: RequestInfo | URL) => {
    const url = new URL(typeof request === "object" && "url" in request ? request.url : String(request));
    return Response.json(url.pathname === "/command" ? [
      { name: "format", source: "skill" },
      { name: "publish", source: "skill" },
      { name: "format-hidden", source: "mcp" },
    ] : { providers: [], default: {} });
  };
  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: Object.assign(respond, { preconnect: () => {} }),
  });
  await mount("linux", host, { client });
  await act(async () => buttonNamed("Add skill shortcut").click());
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Search skills"]');
  if (!input) throw new Error("Missing skill search");
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "for");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const checkSearch = () => {
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("for");
    const choices = document.querySelector('ul[aria-label="Skills"]');
    expect(choices?.textContent).toBe("/format");
  };
  const { parts } = plan({ skills: { picker: { search: { placeholder: "Find a skill" } } } });
  await act(async () => host.commit(parts));
  expect(input.placeholder).toBe("Find a skill");
  expect(input.getAttribute("aria-label")).toBe("Find a skill");
  checkSearch();
  await act(async () => host.commit(new Map()));
  expect(input.placeholder).toBe("Search skills");
  checkSearch();
});
