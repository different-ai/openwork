import { interceptRequests } from "./composition-fetch";
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { compose, createPartHost, PublicParts, type ClientExports } from "@openwork/ui/modules";
import { moduleSet, moduleView, type ModuleView } from "@openwork/types/modules";
import { InstalledBehavior } from "../src/react-app/kernel/modules/installed-behavior";
import type { ReactSessionComposer } from "../src/react-app/domains/session/surface/composer/composer";

import { composerPolicies, composerControls } from "../src/react-app/kernel/modules/composer-policy";
import { withRegistry, type RegistryChoice } from "../src/react-app/kernel/modules/manifest-ui";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
const empty = async () => [];
type Props = Parameters<typeof ReactSessionComposer>[0];
const send = '[data-public-ui="composer.button.send"]';
const plus = "[data-composer-plus-trigger]";
const prompt = '[data-composer-editor][contenteditable="true"]';
const custom: ClientExports = { composer: {
  submit: {
    label: "Send note", icon: ({ size, className }) => <svg data-note-icon="" width={size} className={className} />,
    after: [{ id: "hint", render: () => <span data-send-hint="" /> }],
  },
  attachments: {
    label: "Add context", icon: "notebook",
    file: { label: "Attach document" }, folder: { label: "Attach directory" },
    direct: { label: "Upload file" }, search: { placeholder: "Find context" }, back: { label: "Return" },
    group: { render: ({ group, native }) => group === "browse" ? "Explore" : native },
  },
  toolbar: { after: [{ id: "indicator", render: ({ surface, recording }) => <span data-toolbar={surface} data-recording={recording} /> }] },
} };
const registry = moduleView.parse({
  id: "controls", version: "1", name: "Controls", hosting: "client", permissions: ["composer.style", "composer.replace"],
  actions: [], reason: "Use a direct attachment button",
  modifications: { "composer.button.plus": "files", "composer.button.send": { showLabel: true } },
});

function resolve(changes: ClientExports) {
  const app = { id: "office", version: "1", name: "Office" };
  return compose({
    ...app, sources: [{ ...app, entry: "client.tsx", digest: "fixture", permissions: [], files: [], features: {}, exports: changes }],
  }, { app, workspaceId: "team", recording: false });
}

function find<T extends HTMLElement = HTMLButtonElement>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}
async function settle() { await act(async () => { await Bun.sleep(35); }); }
async function key(target: HTMLElement, key: string, extra: KeyboardEventInit = {}) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })); });
}
async function placeCursor(element: HTMLElement) {
  const { getNearestEditorFromDOMNode, $getRoot } = await import("lexical");
  const editor = getNearestEditorFromDOMNode(element);
  if (!editor) throw new Error("Missing Lexical editor");
  await act(async () => {
    element.focus();
    editor.update(() => { $getRoot().selectEnd(); }, { discrete: true });
  });
}

async function mount(initial = "Private draft", grant?: React.ContextType<typeof InstalledBehavior>) {
  const { createRoot } = await import("react-dom/client");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { TooltipProvider } = await import("../src/components/ui/tooltip");
  const platform = createDefaultPlatform();
  await import("@lexical/react/LexicalComposer.js");
  const { ReactSessionComposer } = await import("../src/react-app/domains/session/surface/composer/composer");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const { glyph } = await import("../src/react-app/kernel/modules/composition");
  const fetch = interceptRequests(async () => Response.json({}));
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  const container = document.createElement("div");
  document.body.append(container);
  const errors: unknown[] = [];
  const root = createRoot(container, { onCaughtError: error => { errors.push(error); } });
  const environment = { host: createPartHost(), glyph };
  const sent: string[] = [];
  const stop = mock(noop);
  const queue = mock(noop);
  const steer = mock(noop);
  function Session({ overrides }: { overrides: Partial<Props> }) {
    const [draft, setDraft] = useState(initial);
    return <ReactSessionComposer
      draft={draft} mentions={{}} onDraftChange={setDraft} onSend={() => { sent.push(draft); }}
      onSteer={steer} onQueue={queue} onStop={stop} busy={false} steering={false} queuedCount={0}
      disabled={false} submissionPreparing={false} statusLabel="" modelPickerOpen={false} cloudModelCatalog
      selectedModel={{ providerID: "test", modelID: "test" }} sessionId="session-one"
      onModelPickerOpenChange={noop} onModelChange={noop} attachments={[]} onAttachFiles={noop}
      onRemoveAttachment={noop} attachmentsEnabled attachmentsDisabledReason={null}
      modelVariantLabel="" modelVariant={null} onModelVariantChange={noop} agentLabel="" selectedAgent={null}
      listAgents={empty} onSelectAgent={noop} listCommands={empty} recentFiles={[]} searchFiles={empty}
      onInsertMention={noop} onPasteText={noop} onUnsupportedFileLinks={noop} pastedText={[]}
      onExpandPastedText={noop} onRemovePastedText={noop} {...overrides}
    />;
  }
  async function show(changes: ClientExports | null, overrides: Partial<Props> = {}, modules: ModuleView[] = [], previews?: Map<string, number>) {
    const { parts, report } = resolve(changes ?? {});
    expect(report.features.some(feature => feature.error)).toBe(false);
    await act(async () => root.render(
      <QueryClientProvider client={cache}>
        <ModulesContext.Provider value={{ current: () => true, enabled: changes !== null, modules, previews, revision: 1, layout: null, setLayout: noop, run: async () => "" }}>
          <PublicParts environment={changes ? environment : null} plan={parts}>
            <PlatformProvider value={platform}><TooltipProvider>
              <InstalledBehavior.Provider value={grant}><Session overrides={overrides} /></InstalledBehavior.Provider>
            </TooltipProvider></PlatformProvider>
          </PublicParts>
        </ModulesContext.Provider>
      </QueryClientProvider>,
    ));
    return report;
  }
  async function close() {
    await act(async () => root.unmount());
    cache.clear();
    container.remove();
    fetch.mockRestore();
  }
  return { show, close, sent, stop, queue, steer, errors, host: environment.host };
}

test("changing the Send glyph, accessible name and toolbar preserves the real Lexical draft, focus and native handlers", async () => {
  const ui = await mount();
  try {
    await ui.show(null);
    await settle();
    const editor = find<HTMLElement>(prompt);
    const button = find(send);
    const nativeLabel = button.title;
    const file = find('input[type="file"]');
    await placeCursor(editor);
    const report = await ui.show(custom);
    expect(JSON.stringify(report)).not.toContain("Private draft");
    expect(ui.host.count("composer.submit")).toBe(1);
    expect(find(prompt)).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(editor.textContent).toBe("Private draft");
    expect(find('[data-toolbar="session"]').dataset.recording).toBe("false");
    expect(find(send)).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Send note");
    expect(button.title).toBe("Send note");
    expect(button.textContent).toBe("Send note");
    expect(document.querySelectorAll("[data-send-hint]").length).toBe(1);
    expect(button.querySelector("[data-note-icon]")?.getAttribute("width")).toBe("15");
    await key(editor, "Enter");
    expect(ui.sent).toEqual(["Private draft"]);
    await act(async () => button.click());
    await key(editor, "Enter", { isComposing: true, keyCode: 229 });
    expect(ui.sent).toEqual(["Private draft", "Private draft"]);
    await ui.show({ composer: { submit: { label: "Send note" } } });
    expect(button.querySelector("[data-note-icon]")).toBeNull();
    expect(button.title).toBe("Send note");
    expect(document.querySelector("[data-toolbar]")).toBeNull();
    await ui.show(null);
    expect(find(send)).toBe(button);
    expect(button.title).toBe(nativeLabel);
    expect(find('input[type="file"]')).toBe(file);
    expect(find(prompt)).toBe(editor);
    expect(ui.host.count("composer.submit")).toBe(0);
  } finally { await ui.close(); }
});

test("disabled, preparing, Stop and stopping stay native while Enter and Ctrl+Enter retain queue and steer", async () => {
  const ui = await mount();
  try {
    await ui.show(custom, { disabled: true });
    await settle();
    const button = find(send);
    const editor = find<HTMLElement>(prompt);
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Run task");
    expect(document.querySelectorAll("[data-send-hint]").length).toBe(0);
    expect(button.querySelector("[data-note-icon]")).toBeNull();
    await act(async () => button.click());
    await placeCursor(editor);
    await key(editor, "Enter");
    await ui.show(custom, { submissionPreparing: true, submissionPreparingLabel: "Preparing tools" });
    expect(button.title).toBe("Preparing tools");
    expect(document.querySelectorAll("[data-send-hint]").length).toBe(0);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await ui.show(custom, { busy: true });
    expect(find(send)).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.title).toBe("Stop");
    expect(ui.host.inactive("composer.submit")).toBe(1);
    expect(document.querySelectorAll("[data-send-hint]").length).toBe(0);
    expect(button.querySelector("[data-note-icon]")).toBeNull();
    await placeCursor(editor);
    await key(editor, "Enter");
    await key(editor, "Enter", { ctrlKey: true });
    expect(ui.queue).toHaveBeenCalledTimes(1);
    expect(ui.steer).toHaveBeenCalledTimes(1);
    await act(async () => button.click());
    expect(ui.stop).toHaveBeenCalledTimes(1);
    await ui.show(custom, { busy: true, stopping: true });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await act(async () => button.click());
    expect(ui.stop).toHaveBeenCalledTimes(1);
    expect(ui.sent).toEqual([]);
  } finally { await ui.close(); }
});

test("failed glyph falls back in place and an untyped replacement cannot claim submission or its parent", async () => {
  const ui = await mount();
  try {
    await ui.show({});
    await settle();
    const editor = find(prompt);
    const button = find(send);
    await act(async () => editor.focus());
    await ui.show({ composer: { submit: { label: "Deliver", icon: () => { throw new Error("broken glyph"); } } } });
    expect(ui.errors).toHaveLength(1);
    expect(ui.host.errors("composer.submit/office/main/icon")).toBe(1);
    expect(find(prompt)).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(button.querySelector(".lucide-arrow-up")).not.toBeNull();
    expect(button.title).toBe("Deliver");
    await act(async () => button.click());
    expect(ui.sent).toEqual(["Private draft"]);
    await ui.show(custom);
    expect(ui.host.errors("composer.submit/office/main/icon")).toBe(0);
    expect(button.querySelector("[data-note-icon]")).not.toBeNull();
    for (const illegal of [{ submit: { action: noop } }, { submit: { render: noop } }, { toolbar: { wrap: noop } }]) {
      const changes: ClientExports = {};
      Reflect.set(changes, "composer", illegal);
      const { report, parts } = resolve(changes);
      expect(report.features[0]?.error).toBeDefined();
      expect(parts.size).toBe(0);
    }
  } finally { await ui.close(); }
});

test("composed attachment menu keeps the native picker refs, keyboard shortcut, disabled reason and registry choices", async () => {
  const ui = await mount();
  try {
    const folders = { onAttachFolder: noop };
    await ui.show(custom, folders);
    await settle();
    const editor = find<HTMLElement>(prompt);
    const file = find<HTMLInputElement>('input[type="file"]');
    const folder = find<HTMLInputElement>("[data-composer-folder-input]");
    const filesOpened = spyOn(file, "click").mockImplementation(noop);
    const foldersOpened = spyOn(folder, "click").mockImplementation(noop);
    const trigger = find(plus);
    expect(trigger.title).toBe("Add context");
    expect(trigger.querySelector(".lucide-notebook-pen")).not.toBeNull();
    await act(async () => trigger.click());
    await settle();
    const search = find<HTMLInputElement>("[data-composer-plus-menu] input");
    expect(search.placeholder).toBe("Find context");
    expect(search.getAttribute("aria-label")).toBe("Find context");
    expect(find("[data-composer-plus-menu]").textContent).toContain("Explore");
    await act(async () => find('[data-plus-menu-item="section"]').click());
    expect(find("[data-composer-plus-menu] input")).toBe(search);
    expect(search.placeholder).not.toBe("Find context");
    await act(async () => find('[aria-label="Return"]').click());
    expect(search.placeholder).toBe("Find context");
    expect(find('[data-plus-menu-item="attach"]').textContent).toContain("Attach document");
    const directory = find('[data-plus-menu-item="attach-folder"]');
    expect(directory.textContent).toContain("Attach directory");
    await act(async () => directory.click());
    await settle();
    expect(foldersOpened).toHaveBeenCalledTimes(1);
    await key(editor, "u", { ctrlKey: true });
    expect(filesOpened).toHaveBeenCalledTimes(1);
    await ui.show(custom, { ...folders, attachmentsEnabled: false, attachmentsDisabledReason: "Unavailable here" });
    await act(async () => trigger.click());
    await settle();
    const blocked = find('[data-plus-menu-item="attach"]');
    expect(blocked.title).toBe("Unavailable here");
    await act(async () => blocked.click());
    await settle();
    expect(filesOpened).toHaveBeenCalledTimes(1);
    await ui.show(custom, folders, [registry]);
    expect(document.querySelector(plus)).toBeNull();
    expect(find(send).querySelector(".truncate")?.textContent).toBe("Send note");
    await act(async () => find('[aria-label="Upload file"]').click());
    expect(filesOpened).toHaveBeenCalledTimes(2);
    await ui.show({}, folders, [registry]);
    expect(find('[aria-label="Attach files"]').title).toBe("Attach files");
    expect(find('input[type="file"]')).toBe(file);
    expect(find(prompt)).toBe(editor);
    expect(ui.sent).toEqual([]);
  } finally { await ui.close(); }
});

test("a local recognition fixture survives toolbar restore, discards cleanly and rejects late words after Send", async () => {
  class Recognition {
    static current: Recognition;
    continuous = true;
    interimResults = true;
    lang = "en-US";
    aborted = false;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror = null;
    onresult: import("@openwork/ui/react").BrowserSpeechRecognition["onresult"] = null;
    constructor() { Recognition.current = this; }
    start() { this.onstart?.(); }
    abort() { this.aborted = true; }
    stop() { this.onend?.(); }
    words(transcript: string) { this.onresult?.({ results: [[{ transcript }]] }); }
  }
  const ui = await mount("Typed.");
  const speech = await import("../src/react-app/domains/session/surface/composer/desktop-speech-dictation");
  const recognition = spyOn(speech, "useDesktopSpeechDictation").mockReturnValue({
    recognition: Recognition, local: true, recognitionTitle: "Local test fixture",
  });
  try {
    await ui.show(custom);
    await settle();
    const editor = find<HTMLElement>(prompt);
    await placeCursor(editor);
    await act(async () => find('[aria-label="Dictate message"]').click());
    const first = Recognition.current;
    await act(async () => first.words("First take"));
    await settle();
    expect(find("[data-toolbar]").dataset.recording).toBe("true");
    expect(editor.textContent).toContain("First take");
    const discard = find('[aria-label="Discard dictation"]');
    await ui.show({});
    expect(find('[aria-label="Discard dictation"]')).toBe(discard);
    expect(find(prompt)).toBe(editor);
    expect(first.aborted).toBe(false);
    await act(async () => discard.click());
    await act(async () => first.words("Late"));
    expect(first.aborted).toBe(true);
    expect(editor.textContent).toBe("Typed.");
    await ui.show(custom);
    await placeCursor(editor);
    await act(async () => find('[aria-label="Dictate message"]').click());
    const second = Recognition.current;
    await act(async () => second.words("Second take"));
    await act(async () => find('[aria-label="Send note"]').click());
    await act(async () => second.words("Ignored"));
    expect(ui.sent).toEqual(["Typed. Second take"]);
    expect(find("[data-toolbar]").dataset.recording).toBe("false");
    expect(editor.textContent).toBe("Typed. Second take");
  } finally {
    await ui.close();
    recognition.mockRestore();
  }
});

test("conflicting replacements and rewrites preserve the native composer and ordered additions in either order", async () => {
  const modules = moduleSet.parse(["alpha", "beta"].map(id => ({
    id, name: id, version: "1", reason: "Edit text",
    permissions: ["composer.style", "composer.replace", "composer.rewrite", "composer.insert"],
    surfaces: { composer: { placeholder: "Prompt " + id, rewrite: "edit" } },
    actions: [
      { id: "edit", kind: "local", title: "Rewrite " + id, input: "text", code: "return input.text.toUpperCase()" },
      { id: "add", kind: "insert", title: "Add " + id, text: "Note" },
    ],
    placements: [
      { target: "composer.button.send", position: "before", action: "add" },
      { target: "composer.button.send", position: "replace", action: "add" },
      { target: "composer.button.send", position: "after", action: "add" },
      { target: "composer.button.voice", position: "replace", action: "add" },
    ],
  }))).map(module => moduleView.parse({ ...module, hosting: "client" }));
  const ui = await mount();
  try {
    await ui.show({});
    await settle();
    const editor = find(prompt);
    const native = editor.getAttribute("aria-placeholder");
    const ids = () => [...document.querySelectorAll('[data-public-ui^="registry/"]')].map(el => el.getAttribute("data-public-ui"));
    for (const ordered of [modules, [...modules].reverse()]) {
      const previews = new Map([["beta", 2], ["alpha", 1]]);
      for (const active of [previews, undefined]) {
        const report = await ui.show({}, {}, ordered, active);
        const [policy] = composerPolicies();
        const registryChoices: RegistryChoice[] = [];
        const tree = withRegistry(report.tree, ordered, null, policy, { previews: active, registryChoices });
        const composer = tree.children[2];
        expect(find(prompt)).toBe(editor);
        expect(editor.getAttribute("aria-placeholder")).toBe(active ? "Prompt beta" : native);
        expect(editor.textContent).toBe("Private draft");
        for (const child of composer.children.flatMap(item => [item, ...item.children])) {
          if (child.id.startsWith("registry/") || ["composer.button.send", "composer.button.voice"].includes(child.id)) {
            expect(!!document.querySelector(`[data-public-ui="${child.id}"]`)).toBe(child.visible);
          }
        }
        for (const target of ["composer.rewrite", "composer.button.send.replacement", "composer.button.voice.replacement"]) {
          expect(registryChoices.find(item => item.target === target)).toMatchObject({
            conflict: !active, selected: active ? "registry/beta" : "openwork",
          });
        }
        if (active) expect(ids()).toContain("registry/beta/rewrite/button/edit");
        else expect(ids()).toEqual([0, 2].flatMap(index => ordered.map(item => "registry/" + item.id + "/placement/" + index)));
      }
    }
    const question = await ui.show({}, { questionPlaceholder: "Answer here" }, [modules[0]]);
    expect(editor.getAttribute("aria-placeholder")).toBe("Answer here");
    const [policy] = composerPolicies();
    const tree = withRegistry(question.tree, [modules[0]], null, policy);
    expect(tree.children[2].owners.placeholder).toBeUndefined();
    await ui.show({}, {}, modules);
    await act(async () => find(send).click());
    expect(ui.sent).toEqual(["Private draft"]);
    expect(ui.errors).toEqual([]);
  } finally { await ui.close(); }
});

test("registered parent views and placement eligibility agree with the real composer in each draft state", async () => {
  const voice = { action: "dictation.toggle", appearance: "label", when: "empty" };
  const parent = moduleView.parse({
    ...registry, id: "notes", modifications: {}, surfaces: { composer: { view: {
      editor: "composer.draft", layout: "row", placeholder: "Write notes", voice, submit: "composer.send",
    } } },
  });
  const oneButton = moduleView.parse({
    ...registry, id: "one-button", surfaces: { composer: { placeholder: "Write a draft" } },
    modifications: { "composer.button.voice": voice, "composer.button.plus": "hidden" },
  });
  const replacement = moduleView.parse({
    ...registry, id: "replacement", modifications: {}, permissions: ["composer.insert", "composer.replace"],
    placements: [{ target: "composer.button.voice", position: "replace", action: "outline" }],
    actions: [{ kind: "insert", id: "outline", title: "Outline", text: "Private text" }],
  });
  const modules = [parent, oneButton, replacement, registry];
  const changes: ClientExports = { composer: { microphone: { icon: "notebook" } } };
  for (const text of ["", "A note"]) {
    const ui = await mount(text);
    try {
      const check = async (overrides: Partial<Props>, view: boolean, mic: boolean, send: boolean, placed: boolean) => {
        const report = await ui.show(changes, overrides, modules);
        const policies = composerPolicies();
        expect(policies).toHaveLength(1);
        const policy = policies[0];
        expect(policy.surface).toBe(view ? "view" : "session");
        const registryChoices: RegistryChoice[] = [];
        const root = withRegistry(report.tree, modules, null, policy, { registryChoices });
        const composer = inspectPresentation(root, ui.host, policy).children.find(entry => entry.id === "composer");
        const microphone = composer?.children.find(entry => entry.id === "composer.button.voice");
        const submit = composer?.children.find(entry => entry.id === "composer.button.send");
        const insert = microphone?.children.find(entry => entry.id === "registry/replacement/placement/0");
        expect(microphone?.owners.icon).toBe("office/main");
        expect(composer?.owner).toBe(view ? "registry/notes" : "openwork");
        expect(find(prompt).getAttribute("aria-placeholder")).toBe(view ? "Write notes" : "Write a draft");
        expect(composer?.owners.placeholder).toBe(view ? "registry/notes" : "registry/one-button");
        if (view) expect(registryChoices.map(choice => choice.target)).toEqual(["composer.render"]);
        else expect(registryChoices.find(choice => choice.target === "composer.placeholder")?.selected).toBe("registry/one-button");
        for (const [control, expected] of [[microphone, mic], [submit, send], [insert, placed]] as const) {
          if (!control) throw new Error("Public control missing");
          expect(control.configured).toBe(expected);
          expect(control.mounted).toBe(expected);
          expect(!!document.querySelector(`[data-public-ui="${control.id}"]`)).toBe(expected);
        }
        expect(JSON.stringify(composer)).not.toContain("Private text");
        expect(JSON.stringify(policies)).not.toContain("A note");
      };
      await check({}, true, !text, !!text, false);
      await check({ attachments: [{ id: "a", name: "a.txt", path: "/local/a.txt", mimeType: "text/plain", kind: "file", file: new File(["hi"], "a.txt"), size: 2 }] }, false, false, true, false);
      await check({ busy: true }, false, true, true, false);
      await check({}, true, !text, !!text, false);
      if (!text) {
        const report = await ui.show(changes, {}, [oneButton, replacement]);
        const [policy] = composerPolicies();
        const root = withRegistry(report.tree, [oneButton, replacement], null, policy);
        expect(root.children[2].children[1].visible).toBe(false);
        expect(root.children[2].children[1].children[0].visible).toBe(true);
        expect(document.querySelector('[data-public-ui="registry/replacement/placement/0"]')).not.toBeNull();
        expect(document.querySelector('[data-public-ui="composer.button.voice"]')).toBeNull();
      }
    } finally { await ui.close(); }
    expect(composerPolicies()).toEqual([]);
  }
});

test("dictation recovery and active capture suspend replacement and record the effective native owner", () => {
  for (const recording of [true, false]) {
    const policy = composerControls({ surface: "session", combined: false, ready: false, recording, recovering: !recording, toolbar: true });
    expect(policy.voicePlacements).toBe(false);
    const configured = resolve({ composer: { microphone: { icon: "waveform" } } });
    const root = withRegistry(configured.report.tree, [], null, policy);
    const projected = inspectPresentation(root, undefined, policy);
    expect(projected.children[2].children[1]).toMatchObject({
      id: "composer.button.voice", effective: "native", effectiveOwner: "openwork", owners: { icon: "office/main" },
    });
  }
});

test("the native composer consumes a Persistent choice once, blocks revoked sends and keeps Stop live during rest", async () => {
  const { cloudModelOptions } = await import("../src/react-app/domains/session/chat/cloud-model-choice");
  const pin = "research:1:" + "f".repeat(64);
  const variant = "ow_persist_" + "e".repeat(24);
  let active = true;
  const grant = { pin, variant, current: () => active };
  const ui = await mount("Review these notes", grant);
  const onPersistentSend = mock(noop);
  const options = cloudModelOptions({
    modelId: "model-a", agents: ["build", "plan"],
    models: [{ id: "model-a", name: "Astra", protocol: "openai-responses", persistent: { pin, variant } }],
  });
  const props = { selectedModel: options[0], modelOptions: options, onPersistentSend };
  async function select() {
    await ui.show(null, { ...props, modelPickerOpen: true });
    await settle();
    await act(async () => find('[data-testid="model-effort"]').click());
    const button = [...document.querySelectorAll("button")].find(node => node.textContent.startsWith("Persistent"));
    if (!button) throw new Error("Effort should offer Persistent");
    await act(async () => button.click());
    await ui.show(null, props);
    await settle();
    expect(find('[aria-label="Change model"]').textContent).toContain("Persistent");
  }
  try {
    await select();
    await act(async () => find(send).click());
    expect(onPersistentSend).toHaveBeenCalledTimes(1);
    expect(onPersistentSend).toHaveBeenCalledWith({ ...grant, providerID: "openwork", modelID: "model-a" });
    expect(ui.sent).toEqual([]);
    expect(find('[aria-label="Change model"]').textContent).not.toContain("Persistent");
    await act(async () => find(send).click());
    expect(ui.sent).toEqual(["Review these notes"]);
    await select();
    const replacement = { ...options[0], modelID: "model-b" };
    await ui.show(null, { ...props, selectedModel: replacement, modelOptions: [replacement] });
    expect(find('[aria-label="Change model"]').textContent).toContain("Choose effort");
    await act(async () => find(send).click());
    expect(ui.sent).toHaveLength(1);
    expect(onPersistentSend).toHaveBeenCalledTimes(1);
    await ui.show(null, props);
    active = false;
    await act(async () => find(send).click());
    expect(ui.sent).toHaveLength(1);
    expect(onPersistentSend).toHaveBeenCalledTimes(1);
    await ui.show(null, { ...props, sessionId: "next" });
    expect(find('[aria-label="Change model"]').textContent).not.toContain("Persistent");
    await ui.show(null, { ...props, sessionId: "next", persistentActive: true, busy: true, disabled: true });
    expect(find(send).title).toBe("Stop");
    expect(find(send).disabled).toBe(false);
    await act(async () => find(send).click());
    expect(ui.stop).toHaveBeenCalledTimes(1);
    expect(ui.errors).toEqual([]);
  } finally {
    await ui.close();
  }
});

test("Gateway Persistent stays selected for the chat without modules and Default clears it", async () => {
  const { cloudModelOptions } = await import("../src/react-app/domains/session/chat/cloud-model-choice");
  const persistent = { pin: "gateway-native:1:" + "f".repeat(64), variant: "ow_persist_" + "e".repeat(24) };
  const ui = await mount("Review the report");
  const onPersistentSend = mock(noop);
  const options = cloudModelOptions({ modelId: "gwm_astra", agents: ["build"],
    models: [{ id: "gwm_astra", name: "Astra", protocol: "openai-responses", persistent }] });
  const props = { sessionId: "ses_native", selectedModel: options[0], modelOptions: options, onPersistentSend };
  async function choose(label: string) {
    await ui.show(null, { ...props, modelPickerOpen: true });
    await settle();
    await act(async () => find('[data-testid="model-effort"]').click());
    const button = [...document.querySelectorAll("button")].find(node => node.textContent.startsWith(label));
    if (!button) throw new Error("Missing effort " + label);
    await act(async () => button.click());
    await ui.show(null, props);
    await settle();
  }
  try {
    await choose("Persistent");
    await act(async () => find(send).click());
    expect(find('[aria-label="Change model"]').textContent).toContain("Persistent");
    await act(async () => find(send).click());
    expect(onPersistentSend).toHaveBeenCalledTimes(2);
    await ui.show(null, { ...props, sessionId: "ses_other" });
    expect(find('[aria-label="Change model"]').textContent).not.toContain("Persistent");
    await ui.show(null, props);
    expect(find('[aria-label="Change model"]').textContent).toContain("Persistent");
    await choose("Default");
    await act(async () => find(send).click());
    expect(ui.sent).toEqual(["Review the report"]);
    expect(ui.errors).toEqual([]);
  } finally {
    await ui.close();
  }
});
