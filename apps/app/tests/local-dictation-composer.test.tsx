import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
let latest: Recognition | undefined;
let prepareModel = false;
class Recognition {
  lang = ""; continuous = false; interimResults = false; aborted = false; stopped = 0;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { results: Array<Array<{ transcript: string }>> }) => void) | null = null;
  onlevel: ((level: number) => void) | null = null;
  onstatus: ((status: "installing", progress?: number) => void) | null = null;
  constructor() { latest = this; }
  start() { if (prepareModel) this.onstatus?.("installing"); else this.onstart?.(); }
  stop() { this.stopped += 1; }
  abort() { this.aborted = true; }
  words(text: string) { this.onresult?.({ results: [[{ transcript: text }]] }); }
}
const defaultSpeechMode: { recognition?: typeof Recognition; local?: boolean } = { recognition: Recognition, local: true };
let speechMode: { recognition?: typeof Recognition; local?: boolean } = defaultSpeechMode;
mock.module("../src/react-app/domains/session/surface/composer/desktop-speech-dictation", () => ({
  useDesktopSpeechDictation: () => speechMode,
}));
mock.module("../src/components/model-select", () => ({ ModelSelect: () => null }));
mock.module("../src/react-app/domains/connections/use-org-mcp-connections", () => ({
  useOrgMcpConnections: () => ({ connections: [], loading: false, refresh: () => {} }),
}));
const { $getRoot, getNearestEditorFromDOMNode, SKIP_DOM_SELECTION_TAG } = await import("lexical");
await import("@lexical/react/LexicalComposer.js");
const { act, useLayoutEffect, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { dispatchAppAction, useActionShortcutsStore } = await import("../src/react-app/kernel/app-actions");
const { useModelShortcutKeys } = await import("../src/react-app/domains/shortcuts/use-model-shortcut-keys");
type ComposerProps = Parameters<typeof ReactSessionComposer>[0];
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const noop = () => {};
const asyncEmpty = async () => [];
function composerProps(draft: string, onDraftChange: (value: string) => void, onSend: () => void): ComposerProps {
  return {
    draft, mentions: {}, onDraftChange, onSend, onSteer: noop, onQueue: noop, onStop: noop,
    busy: false, steering: false, queuedCount: 0, disabled: false, statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "openai", modelID: "gpt" }, sessionId: "ses_current",
    onModelPickerOpenChange: noop, onModelChange: noop, attachments: [], onAttachFiles: noop,
    onRemoveAttachment: noop, attachmentsEnabled: true, attachmentsDisabledReason: null,
    modelVariantLabel: "", modelVariant: null, onModelVariantChange: noop, agentLabel: "", selectedAgent: null,
    listAgents: asyncEmpty, onSelectAgent: noop, listCommands: asyncEmpty, recentFiles: [], searchFiles: asyncEmpty,
    onInsertMention: noop, onPasteText: noop, onUnsupportedFileLinks: noop, pastedText: [],
    onExpandPastedText: noop, onRemovePastedText: noop,
  };
}

test.each(["Send", "Enter", "Send before words"])("%s finalizes and submits once; Escape cancels only dictation", async trigger => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = []; let draft = ""; let stoppedAgent = 0;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness({ busy = false }: { busy?: boolean }) {
    const [text, setText] = useState(""); draft = text;
    return <QueryClientProvider client={client}><ReactSessionComposer
      {...composerProps(text, setText, () => { sent.push(text) })} busy={busy} onStop={() => { stoppedAgent++ }}
    /></QueryClientProvider>;
  }
  function button(label: string) {
    const result = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!result) throw new Error(`Missing ${label}`);
    return result;
  }
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) }); };
  try {
    await act(async () => { root.render(<Harness />) }); await settle();
    await act(async () => { button("Dictate message").click() });
    await act(async () => { if (trigger !== "Send before words") latest?.words("plan the weak"); latest?.onlevel?.(0.8) });
    expect(draft).toBe(trigger === "Send before words" ? "" : "plan the weak");
    expect(container.querySelector("[data-composer-actions] [data-dictation-recording]")).not.toBeNull();
    expect(button("Run task").disabled).toBe(false);
    expect(container.querySelector('[aria-label="Microphone level"]')).not.toBeNull();
    const bar = container.querySelector<SVGRectElement>('[data-dictation-waveform] rect:last-child');
    const scale = Number(bar?.style.transform.match(/scaleY\((.+)\)/)?.[1] ?? 1);
    expect(Number(bar?.getAttribute("height")) * scale).toBeCloseTo(24.4);
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    await act(async () => {
      if (trigger === "Enter") editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      else button("Run task").click();
    });
    // A second submit while finalization is pending must not send twice.
    await act(async () => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })) });
    expect(container.textContent).toContain("Finishing dictation");
    expect(sent).toEqual([]);
    await act(async () => { latest?.words("plan the week."); latest?.onend?.() }); await settle();
    expect(draft).toContain("plan the week.");
    expect(container.querySelector('[data-dictation-recording]')).toBeNull();
    expect(sent).toEqual(["plan the week."]);
    await act(async () => { latest?.words("late words"); latest?.onend?.() });
    expect(sent).toHaveLength(1);
    await act(async () => { root.render(<Harness busy />) }); await settle();
    prepareModel = true;
    await act(async () => { button("Dictate message").click() });
    expect(container.textContent).toContain("Downloading speech model");
    const beforeCancel = draft;
    await act(async () => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })) });
    expect(latest?.aborted).toBe(true);
    await act(async () => { latest?.words("late"); latest?.onend?.() });
    expect(draft).toBe(beforeCancel);
    expect(stoppedAgent).toBe(0);
  } finally { prepareModel = false; await act(async () => { root.unmount() }); client.clear(); container.remove(); }
});

test.each(["discard", "escape", "error", "chat change", "edit"])("pending voice Send is revoked by %s", async reason => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  let edit: (text: string) => void = () => {};
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness({ session = "first" }: { session?: string }) {
    const [text, setText] = useState(""); edit = setText;
    return <QueryClientProvider client={client}><ReactSessionComposer
      {...composerProps(text, setText, () => { sent.push(text) })} sessionId={session}
    /></QueryClientProvider>;
  }
  async function click(label: string) {
    await act(async () => {
      const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      if (!button) throw new Error(`Missing ${label}`);
      button.click();
    });
  }
  try {
    await act(async () => { root.render(<Harness />) });
    await click("Dictate message");
    await act(async () => { latest?.words("First words") });
    await click("Run task");
    expect(sent).toEqual([]);
    if (reason === "discard") await click("Discard dictation");
    else await act(async () => {
      if (reason === "escape") container.querySelector('[contenteditable="true"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      else if (reason === "error") latest?.onerror?.({ error: "finalization-timeout" });
      else if (reason === "chat change") root.render(<Harness session="second" />);
      else edit("My correction");
    });
    await act(async () => { latest?.words("late words"); latest?.onend?.() });
    expect(sent).toEqual([]);
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe(reason === "discard" ? "" : reason === "edit" ? "My correction" : "First words");
    expect(container.querySelector("[data-dictation-recording]")).toBeNull();
  } finally { await act(async () => { root.unmount() }); client.clear(); container.remove(); }
});

test.each(["chat switch", "external edit"])("Discard cannot overwrite the draft after a %s", async change => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let draft = "";
  const writes: string[] = [];
  function Harness({ changed = false }: { changed?: boolean }) {
    const [text, setText] = useState("Original draft.");
    draft = changed ? (change === "chat switch" ? "Original draft. First words" : "New edit") : text;
    useLayoutEffect(() => {
      if (changed) container.querySelector<HTMLButtonElement>('[aria-label="Discard dictation"]')?.click();
    }, [changed]);
    return <QueryClientProvider client={client}><ReactSessionComposer
      {...composerProps(draft, value => { writes.push(value); setText(value); }, noop)}
      sessionId={changed && change === "chat switch" ? "second" : "first"}
    /></QueryClientProvider>;
  }
  try {
    await act(async () => { root.render(<Harness />); });
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]')?.click(); });
    await act(async () => { latest?.words("First words"); });
    expect(draft).toBe("Original draft. First words");
    await act(async () => { root.render(<Harness changed />); });
    await act(async () => { latest?.words("Late words"); latest?.onend?.(); });
    expect(writes).toEqual(["Original draft. First words"]);
    expect(draft).toBe(change === "chat switch" ? "Original draft. First words" : "New edit");
  } finally { await act(async () => { root.unmount(); }); client.clear(); container.remove(); }
});

test.each(["first result", "later result", "reveal frame"])("Discard restores the draft while a %s is awaiting a render", async phase => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let draft = "";
  function Harness() {
    const [text, setText] = useState("Original draft."); draft = text;
    return <QueryClientProvider client={client}><ReactSessionComposer {...composerProps(text, setText, noop)} /></QueryClientProvider>;
  }
  const click = (label: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!button) throw new Error(`Missing ${label}`);
    button.click();
  };
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  const requestFrame = window.requestAnimationFrame;
  const cancelFrame = window.cancelAnimationFrame;
  if (phase === "reveal frame") {
    window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
    window.cancelAnimationFrame = id => { frames.delete(id); };
  }
  try {
    await act(async () => { root.render(<Harness />) });
    await act(async () => { click("Dictate message"); });
    if (phase !== "first result") {
      await act(async () => { latest?.words("First words"); });
      expect(draft).toContain("First words");
    }
    await act(async () => {
      if (phase === "reveal frame") {
        const priorFrame = frameId;
        latest?.words("First words with a long continuation");
        const callback = frames.get(priorFrame + 1);
        if (!callback) throw new Error("Missing transcript reveal frame");
        frames.delete(priorFrame + 1);
        callback(performance.now() + 40);
      } else {
        latest?.words("Replacement words");
      }
      click("Discard dictation");
    });
    await act(async () => {
      for (const callback of [...frames.values()]) callback(performance.now() + 200);
      latest?.words("Late words"); latest?.onend?.();
    });
    expect(draft).toBe("Original draft.");
    expect(latest?.aborted).toBe(true);
  } finally {
    window.requestAnimationFrame = requestFrame;
    window.cancelAnimationFrame = cancelFrame;
    await act(async () => { root.unmount() }); client.clear(); container.remove();
  }
});

test.each(["Discard dictation", "Stop dictation", "Run task"])("%s handles a take replacing text and an attachment", async action => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const file = new File(["notes"], "notes.txt", { type: "text/plain" });
  const initialAttachments: ComposerProps["attachments"] = [{ id: "notes", kind: "file", name: file.name, mimeType: file.type, size: file.size, file }];
  let draft = "";
  let attachmentCount = 0;
  const sentAttachments: number[] = [];
  function Harness() {
    const [text, setText] = useState("Typed draft. [attachment notes]"); draft = text;
    const [attachments, setAttachments] = useState(initialAttachments);
    attachmentCount = attachments.length;
    const change: ComposerProps["onDraftChange"] = (value, options) => {
      if (!options?.preserveAttachments) setAttachments(items => items.filter(({ id }) => value.includes(`[attachment ${id}]`)));
      setText(value);
    };
    return <QueryClientProvider client={client}><ReactSessionComposer
      {...composerProps(text, change, () => { sent.push(text); sentAttachments.push(attachments.length); })} attachments={attachments}
    /></QueryClientProvider>;
  }
  async function click(label: string) {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => { button.click() });
  }
  try {
    await act(async () => { root.render(<Harness />) });
    await click("Dictate message");
    await act(async () => { latest?.words("First take.") });
    await click("Stop dictation");
    await act(async () => { latest?.onend?.() });
    const before = draft;
    expect(before).toContain("Typed draft.");
    expect(before).toContain("First take.");
    const editable = container.querySelector('[contenteditable="true"]');
    if (!editable) throw new Error("Missing editor");
    const editor = getNearestEditorFromDOMNode(editable);
    if (!editor) throw new Error("Missing Lexical editor");
    await act(async () => {
      editor.update(() => {
        const root = $getRoot();
        root.select(0, root.getChildrenSize());
      }, { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
    });
    await click("Dictate message");
    await act(async () => { latest?.words("Second take.") });
    expect(draft).toContain("Second take.");
    expect(draft).not.toContain("Typed");
    expect(draft).not.toContain("[attachment notes]");
    expect(attachmentCount).toBe(1);
    await click(action);
    await act(async () => {
      latest?.words(action === "Discard dictation" ? "Late correction" : "Second take, finalized.");
      latest?.onend?.();
    });
    const discarded = action === "Discard dictation";
    expect(latest?.aborted).toBe(discarded);
    expect(draft).toBe(discarded ? before : "Second take, finalized.");
    expect(Boolean(container.querySelector('[data-attachment-id="notes"]'))).toBe(discarded);
    expect(attachmentCount).toBe(discarded ? 1 : 0);
    expect(container.querySelector('[data-dictation-recording]')).toBeNull();
    expect(sent).toEqual(action === "Run task" ? ["Second take, finalized."] : []);
    expect(sentAttachments).toEqual(action === "Run task" ? [0] : []);
  } finally { await act(async () => { root.unmount() }); client.clear(); container.remove(); }
});

test("Stop finishes the live draft for editing without submitting", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [text, setText] = useState("");
    return <QueryClientProvider client={client}><ReactSessionComposer
      {...composerProps(text, setText, () => { sent.push(text) })}
    /></QueryClientProvider>;
  }
  try {
    await act(async () => { root.render(<Harness />) });
    const microphone = container.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]');
    await act(async () => { microphone?.click() });
    const stop = container.querySelector<HTMLButtonElement>('[aria-label="Stop dictation"]');
    expect(stop === microphone).toBe(true);
    await act(async () => { latest?.words("plan the weak") });
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Stop dictation"]')?.click() });
    await act(async () => { latest?.words("plan the week."); latest?.onend?.() });
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe("plan the week.");
    expect(sent).toEqual([]);
    expect(container.querySelector("[data-dictation-recording]")).toBeNull();
    expect(container.querySelector('[aria-label="Dictate message"]') === microphone).toBe(true);
    prepareModel = true;
    await act(async () => { microphone?.click() });
    expect(microphone?.disabled).toBe(true);
    const cancel = container.querySelector<HTMLButtonElement>('[aria-label="Discard dictation"]');
    await act(async () => { cancel?.focus(); cancel?.click() });
    expect(document.activeElement === microphone).toBe(true);
    expect(container.querySelector('[data-dictation-expansion]')?.hasAttribute("inert")).toBe(true);
  } finally { prepareModel = false; await act(async () => { root.unmount() }); client.clear(); container.remove(); }
});

test("model download shows measured progress, resets on retry and ignores late updates", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [text, setText] = useState("");
    return <QueryClientProvider client={client}><ReactSessionComposer {...composerProps(text, setText, noop)} /></QueryClientProvider>;
  }
  const progress = () => container.querySelector('[role="progressbar"][aria-hidden="false"]');
  async function start() {
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]')?.click() });
  }
  try {
    prepareModel = true;
    await act(async () => { root.render(<Harness />) });
    await start();
    expect(progress()?.getAttribute("aria-label")).toBe("Downloading speech model");
    expect(progress()?.hasAttribute("aria-valuenow")).toBe(false);
    for (const value of [0, 0.29, 0.42]) {
      await act(async () => { latest?.onstatus?.("installing", value) });
      expect(progress()?.getAttribute("aria-valuenow")).toBe(String(Math.round(value * 100)));
      expect(progress()?.textContent).toContain(`${Math.round(value * 100)}%`);
    }
    await act(async () => { latest?.onstatus?.("installing", 1) });
    expect(progress()).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Starting dictation");
    const preparingWaveform = container.querySelector('[data-dictation-preparing]');
    expect(preparingWaveform?.getAttribute("aria-label")).toBe("Starting dictation");
    expect(preparingWaveform?.querySelectorAll("rect").length).toBe(24);
    const cancelled = latest;
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Discard dictation"]')?.click() });
    await act(async () => { cancelled?.onstatus?.("installing", 0.8) });
    expect(progress()).toBeNull();
    await start();
    expect(progress()?.hasAttribute("aria-valuenow")).toBe(false);
    await act(async () => { latest?.onstatus?.("installing", 0.5); latest?.onerror?.({ error: "model-unavailable" }) });
    expect(progress()).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("local speech model couldn’t download");
    await start();
    expect(progress()?.hasAttribute("aria-valuenow")).toBe(false);
    await act(async () => { latest?.onstatus?.("installing", 1); latest?.onstart?.(); latest?.onstatus?.("installing", 0.75) });
    expect(progress()).toBeNull();
    expect(container.querySelector('[data-dictation-preparing]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Listening");
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
  } finally { prepareModel = false; await act(async () => { root.unmount() }); client.clear(); container.remove(); }
});

function ShortcutBridge() {
  useModelShortcutKeys(noop, dispatchAppAction);
  return null;
}

async function pressCmdD(target: EventTarget) {
  const event = new KeyboardEvent("keydown", {
    key: "d",
    code: "KeyD",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

test.each([
  { label: "enabled throughout", disabledBeforeStart: false, disableAfterStart: false },
  { label: "disabled after start", disabledBeforeStart: false, disableAfterStart: true },
  { label: "disabled before start then enabled", disabledBeforeStart: true, disableAfterStart: false },
])("Cmd+D starts and stops local dictation through the shortcut listener ($label)", async ({ disabledBeforeStart, disableAfterStart }) => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  let draft = "";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness({ disabled = false }: { disabled?: boolean }) {
    const [text, setText] = useState(""); draft = text;
    return <PlatformProvider value={{ ...createDefaultPlatform(), os: "macos" }}>
      <ShortcutBridge />
      <QueryClientProvider client={client}><ReactSessionComposer
        {...composerProps(text, setText, () => { sent.push(text) })} disabled={disabled}
      /></QueryClientProvider>
    </PlatformProvider>;
  }
  useActionShortcutsStore.getState().setActionKeys("dictation.toggle", "Mod+D");
  try {
    await act(async () => { root.render(<Harness disabled={disabledBeforeStart} />); });
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    const beforeStart = latest;
    if (disabledBeforeStart) {
      const blockedStart = await pressCmdD(editor);
      expect(blockedStart.defaultPrevented).toBe(true);
      expect(latest).toBe(beforeStart);
      expect(container.querySelector("[data-dictation-recording]")).toBeNull();
      await act(async () => { root.render(<Harness disabled={false} />); });
    }

    const startEvent = await pressCmdD(editor);
    expect(startEvent.defaultPrevented).toBe(true);
    expect(latest).not.toBe(beforeStart);
    const activeTake = latest;
    expect(container.querySelector("[data-dictation-recording]")).not.toBeNull();

    await act(async () => { activeTake?.words("plan the weak"); });
    expect(draft).toBe("plan the weak");

    if (disableAfterStart) {
      await act(async () => { root.render(<Harness disabled />); });
      expect(container.querySelector<HTMLButtonElement>('button[aria-label="Stop dictation"]')?.disabled).toBe(false);
    }

    const stopEvent = await pressCmdD(editor);
    expect(stopEvent.defaultPrevented).toBe(true);
    expect(activeTake?.stopped).toBe(1);
    expect(container.textContent).toContain("Finishing dictation");

    await act(async () => { activeTake?.words("plan the week."); activeTake?.onend?.(); });
    expect(container.querySelector("[data-dictation-recording]")).toBeNull();
    expect(draft).toBe("plan the week.");
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe("plan the week.");
    expect(sent).toEqual([]);
    expect(activeTake?.aborted).toBe(false);
  } finally {
    useActionShortcutsStore.getState().resetAction("dictation.toggle");
    await act(async () => { root.unmount(); });
    client.clear();
    container.remove();
  }
});

test("Cmd+D stops non-local managed dictation when disabled after start, but does not re-trigger OS fallback", async () => {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  let draft = "";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness({ disabled = false }: { disabled?: boolean }) {
    const [text, setText] = useState(""); draft = text;
    return <PlatformProvider value={{ ...createDefaultPlatform(), os: "macos" }}>
      <ShortcutBridge />
      <QueryClientProvider client={client}><ReactSessionComposer
        {...composerProps(text, setText, () => { sent.push(text) })} disabled={disabled}
      /></QueryClientProvider>
    </PlatformProvider>;
  }
  const previousElectron = window.__OPENWORK_ELECTRON__;
  const previousUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  useActionShortcutsStore.getState().setActionKeys("dictation.toggle", "Mod+D");
  try {
    // Managed non-local recognition (e.g. browser SpeechRecognition or Windows online dictation).
    speechMode = { recognition: Recognition, local: false };
    await act(async () => { root.render(<Harness disabled={false} />); });
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    await pressCmdD(editor);
    const managedTake = latest;
    await act(async () => { managedTake?.words("managed words"); });
    await act(async () => { root.render(<Harness disabled />); });
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Stop dictation"]')?.disabled).toBe(false);
    await pressCmdD(editor);
    expect(managedTake?.stopped).toBe(1);
    await act(async () => { managedTake?.onend?.(); });
    expect(draft).toBe("managed words");
    expect(sent).toEqual([]);

    // OS fallback dictation has no managed stop; disabled blocks re-triggering OS start.
    await act(async () => { root.unmount(); });
    const fallbackRoot = createRoot(container);
    let nativeStarts = 0;
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });
    window.__OPENWORK_ELECTRON__ = {
      invokeDesktop: async (command: string) => {
        if (command === "__startNativeDictation") {
          nativeStarts += 1;
          return { ok: true };
        }
        return { ok: false, reason: "unavailable" };
      },
    } as unknown as Window["__OPENWORK_ELECTRON__"];
    speechMode = {};
    try {
      await act(async () => { fallbackRoot.render(<Harness disabled={false} />); });
      const fallbackEditor = container.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!fallbackEditor) throw new Error("Missing fallback editor");
      await pressCmdD(fallbackEditor);
      expect(nativeStarts).toBe(1);
      expect(container.querySelector("[data-dictation-waveform]")).not.toBeNull();
      await act(async () => { fallbackRoot.render(<Harness disabled />); });
      expect(container.querySelector<HTMLButtonElement>('button[aria-label="Dictate message"]')?.disabled).toBe(true);
      await pressCmdD(fallbackEditor);
      expect(nativeStarts).toBe(1);
    } finally {
      await act(async () => { fallbackRoot.unmount(); });
    }
  } finally {
    speechMode = defaultSpeechMode;
    window.__OPENWORK_ELECTRON__ = previousElectron;
    if (previousUserAgent) Object.defineProperty(window.navigator, "userAgent", previousUserAgent);
    else Reflect.deleteProperty(window.navigator, "userAgent");
    useActionShortcutsStore.getState().resetAction("dictation.toggle");
    client.clear();
    container.remove();
  }
});
