import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { TextComposerProps } from "../src/react-app/kernel/text-composer-slot";
import { DesktopPermissions, resolveDesktopPermissions, type DesktopPermission } from "../src/react-app/kernel/desktop-permissions";
import { buildPlusMenuModel } from "../src/react-app/domains/session/surface/composer/composer-plus-menu-model";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
await import("lexical");
await import("@lexical/react/LexicalComposer.js");
const { TextComposer } = await import("../src/react-app/domains/session/surface/composer/text-composer");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
const settle = async () => { await act(async () => { await Bun.sleep(35); }); };

async function render(overrides: Partial<TextComposerProps> = {}, rules: DesktopPermission[] = []) {
  const check = await resolveDesktopPermissions(rules);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let text = "Draft";
  let sent = "";
  function Harness() {
    const [draft, setDraft] = useState("Draft");
    text = draft;
    return <TextComposer label="Message agent" scope="agent-one" draft={draft} onDraftChange={setDraft}
      onSend={() => { sent = draft; setDraft(""); }} disabled={false} sending={false} sendLabel="Send message" {...overrides} />;
  }
  await act(async () => { root.render(<QueryClientProvider client={cache}>
    <DesktopPermissions.Provider value={check}><Harness /></DesktopPermissions.Provider>
  </QueryClientProvider>); });
  await settle();
  return {
    container, text: () => text, sent: () => sent,
    close: async () => { await act(async () => root.unmount()); container.remove(); cache.clear(); },
  };
}

const tools = {
  loading: false,
  skills: [{ title: "Write a report", description: "Write clearly", granted: true }, { title: "Review", description: "Review work", granted: false }],
  connections: [{ name: "Documents", blocked: false, lockedByOrganization: false }, { name: "Calendar", blocked: true, lockedByOrganization: false }],
  onManage: (_section: "skills" | "connectors") => {},
};

test("agent composer shares tools and microphone controls; sending still clears the draft", async () => {
  const ui = await render({ tools });
  try {
    expect(ui.container.querySelector("[data-composer-plus-trigger]")).not.toBeNull();
    expect(ui.container.querySelector("[data-native-dictation]")).not.toBeNull();
    await act(async () => { ui.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click(); });
    expect(ui.sent()).toBe("Draft");
    expect(ui.text()).toBe("");
  } finally { await ui.close(); }
});

test("agent menu scopes sections without changing desktop defaults", () => {
  const input = { view: { kind: "root" } as const, query: "", recentIds: [], skills: [], connectors: [], plugins: [], agents: [], commands: [], files: [] };
  const sections = (model: ReturnType<typeof buildPlusMenuModel>) => model.groups.flatMap(group => group.items.flatMap(item => item.kind === "section" ? [item.section] : []));
  expect(sections(buildPlusMenuModel(input))).toEqual(["skills", "connectors", "plugins", "agents-commands"]);
  expect(sections(buildPlusMenuModel({ ...input, sections: ["skills", "connectors"] }))).toEqual(["skills", "connectors"]);
});

test("stop is single-flight, shows progress, and offers retry after failure", async () => {
  let calls = 0;
  let reject: (error: Error) => void = () => {};
  const ui = await render({ onStop: () => { calls++; return new Promise<void>((_resolve, fail) => { reject = fail; }); } });
  try {
    const stop = ui.container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!;
    expect(stop).not.toBeNull();
    await act(async () => { stop.click(); stop.click(); });
    expect(calls).toBe(1);
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute("aria-busy")).toBe("true");
    await act(async () => { reject(new Error("offline")); });
    expect(ui.container.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(stop.disabled).toBe(false);
  } finally { await ui.close(); }
});

test("disabled composer cannot send, start dictation or open its tools", async () => {
  const ui = await render({ tools, disabled: true });
  try {
    expect(ui.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')?.disabled).toBe(true);
    expect(ui.container.querySelector<HTMLButtonElement>("[data-native-dictation]")?.disabled).toBe(true);
    await act(async () => { ui.container.querySelector<HTMLButtonElement>("[data-composer-plus-trigger]")!.click(); });
    expect(document.querySelector("[data-composer-plus-menu]")).toBeNull();
    expect(ui.sent()).toBe("");
  } finally { await ui.close(); }
});

test("tools menu inserts allowed capabilities and routes blocked ones to access settings", async () => {
  let managed = "";
  const ui = await render({ tools: { ...tools, onManage: section => { managed = section; } } });
  const clickText = async (text: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes(text));
    expect(item).toBeDefined();
    await act(async () => { item!.click(); });
    await settle();
  };
  const open = async () => {
    await act(async () => { ui.container.querySelector<HTMLButtonElement>("[data-composer-plus-trigger]")!.click(); });
    await settle();
  };
  try {
    await open();
    expect(document.querySelector("[data-composer-plus-menu]")?.textContent).not.toContain("Plugins");
    await clickText("Skills");
    await clickText("Write a report");
    expect(ui.text()).toContain("Use the “Write a report” skill.");
    await open();
    await clickText("Skills");
    await clickText("Review");
    expect(managed).toBe("skills");
    expect(ui.text()).not.toContain("Review");
    await open();
    await clickText("Connectors");
    await clickText("Calendar");
    expect(managed).toBe("connectors");
    expect(ui.text()).not.toContain("Calendar");
  } finally { await ui.close(); }
});

test("dictation publishes speech into the same draft and send commits it once", async () => {
  class Recognition {
    static current: Recognition;
    continuous = true; interimResults = true; lang = "en-US";
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
    onerror = null;
    constructor() { Recognition.current = this; }
    start() { this.onstart?.(); }
    stop() { this.onend?.(); }
    abort() {}
  }
  const secure = Object.getOwnPropertyDescriptor(window, "isSecureContext");
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Reflect.set(window, "SpeechRecognition", Recognition);
  const ui = await render();
  try {
    await act(async () => { ui.container.querySelector<HTMLButtonElement>("[data-native-dictation]")!.click(); });
    await act(async () => { Recognition.current.onresult?.({ results: [[{ transcript: "spoken words" }]] }); });
    expect(ui.text()).toContain("spoken words");
    await act(async () => { ui.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click(); });
    expect(ui.sent()).toContain("spoken words");
    expect(ui.text()).toBe("");
    await act(async () => { Recognition.current.onresult?.({ results: [[{ transcript: "late words" }]] }); });
    expect(ui.text()).toBe("");
  } finally { await ui.close(); Reflect.deleteProperty(window, "SpeechRecognition"); if (secure) Object.defineProperty(window, "isSecureContext", secure); else Reflect.deleteProperty(window, "isSecureContext"); }
});

test("text policies can stop paste and dictation while retaining drop and typing", async () => {
  const added: File[][] = [];
  const ui = await render({ tools, images: {
    items: [], busy: false, onAdd: files => added.push(files), onRemove: () => {},
  } }, [
    { version: 1, id: "paste", evaluate: ({ operation }) => operation === "attachments.paste" ? "ask" : "pass" },
    { version: 1, id: "voice", async evaluate({ operation, surface }) {
      if (surface === "text" && operation === "dictation.start") throw new Error("Offline");
      return "pass";
    } },
  ]);
  try {
    const editor = ui.container.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!editor) throw new Error("Missing editor");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    const file = new File(["png"], "drop.png", { type: "image/png" });
    Object.defineProperty(paste, "clipboardData", { value: { files: [file] } });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
    await act(async () => { editor.dispatchEvent(paste); });
    expect(paste.defaultPrevented).toBe(true);
    expect(added).toHaveLength(0);
    expect(ui.container.querySelector("[data-native-dictation]")).toBeNull();
    await act(async () => { editor.dispatchEvent(drop); });
    expect(added).toEqual([[file]]);
    expect(ui.text()).toBe("Draft");
  } finally { await ui.close(); }
});

test("agent composer accepts image files from picker, paste and drop and can send images without text", async () => {
  const added: File[][] = [];
  let removed = "";
  let sent = false;
  const file = new File(["png"], "screenshot.png", { type: "image/png" });
  const ui = await render({ draft: "", onSend: () => { sent = true; }, tools, images: {
    items: [{ id: "image-one", name: file.name, url: "data:image/png;base64,cG5n" }], busy: false,
    onAdd: files => added.push(files), onRemove: id => { removed = id; },
  } });
  try {
    const picker = ui.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(picker.accept).toBe("image/png,image/jpeg,image/gif,image/webp");
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    const editor = ui.container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [file] } });
    await act(async () => { editor.dispatchEvent(paste); });
    expect(paste.defaultPrevented).toBe(true);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
    await act(async () => { editor.dispatchEvent(drop); });
    expect(drop.defaultPrevented).toBe(true);
    expect(added).toHaveLength(3);
    expect(added.every(files => files[0] === file)).toBe(true);
    expect(ui.container.querySelector('img[alt="screenshot.png"]')).not.toBeNull();
    await act(async () => { ui.container.querySelector<HTMLButtonElement>('[aria-label="Remove screenshot.png"]')!.click(); });
    expect(removed).toBe("image-one");
    const send = ui.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!;
    expect(send.disabled).toBe(false);
    await act(async () => { send.click(); });
    expect(sent).toBe(true);
  } finally { await ui.close(); }
});

test("uploading images blocks sending; disabled composers swallow image paste without uploading", async () => {
  let added = false;
  let sent = false;
  const ui = await render({ disabled: true, onSend: () => { sent = true; }, tools, images: {
    items: [], busy: true, onAdd: () => { added = true; }, onRemove: () => {},
  } });
  try {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["x"], "x.png", { type: "image/png" })] } });
    await act(async () => { ui.container.querySelector('[contenteditable="true"]')!.dispatchEvent(paste); });
    expect(paste.defaultPrevented).toBe(true);
    expect(added).toBe(false);
    expect(ui.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.disabled).toBe(true);
    expect(sent).toBe(false);
  } finally { await ui.close(); }
});

test("opening a standing chat focuses its editor before selecting any starter", async () => {
  const ui = await render({ focusRequest: 0 });
  try {
    expect(document.activeElement === ui.container.querySelector("[data-composer-editor]")).toBe(true);
  } finally { await ui.close(); }
});
