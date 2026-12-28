import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ExtensionBinding } from "@openwork/types/extension-points";
import type { SpeechDictationEvent } from "../src/app/lib/desktop";
import {
  DesktopSpeechProvider, type DesktopSpeechService,
} from "../src/react-app/domains/session/surface/composer/desktop-speech-dictation";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
await import("lexical");
await import("@lexical/react/LexicalComposer.js");
const { TextComposer } = await import("../src/react-app/domains/session/surface/composer/text-composer");
const { clipDictation } = await import("../src/react-app/kernel/gateway-dictation");
const { encodeClip } = await import("../src/react-app/kernel/clip-recorder");

function replace(target: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  return () => previous ? Object.defineProperty(target, key, previous) : Reflect.deleteProperty(target, key);
}
const restoreAct = replace(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  restoreAct();
  if (ownsDom) await GlobalRegistrator.unregister();
});

function service(key: string, local = true) {
  const takes: Parameters<DesktopSpeechService["start"]>[0][] = [];
  const calls: string[] = [];
  const binding: ExtensionBinding<DesktopSpeechService> = {
    key, version: 1, value: {
      title: `Dictate with ${key}`, local,
      start(request) {
        takes.push(request);
        request.signal.addEventListener("abort", () => {
          calls.push("cleanup");
          request.emit({ type: "result", segments: ["during cleanup"] });
        });
        return { stop() { calls.push("stop"); } };
      },
    },
  };
  return { binding, takes, calls };
}

function composer(bindings: readonly ExtensionBinding<DesktopSpeechService>[]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient();
  const sent: string[] = [];
  const commands: string[][] = [];
  const listeners = new Set<(event: SpeechDictationEvent) => void>();
  const restore = [
    replace(window, "__OPENWORK_ELECTRON__", {
      dictation: { onEvent(callback: (event: SpeechDictationEvent) => void) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      } },
      async invokeDesktop(command: string, ...args: string[]) {
        commands.push([command, ...args]);
        return command === "__speechDictationMode" ? "local" : { ok: true };
      },
    }),
    replace(navigator, "userAgent", "Macintosh"),
    replace(window, "isSecureContext", true),
    replace(window, "SpeechRecognition", class {
      start() { commands.push(["browser"]); }
    }),
  ];
  let text = "";
  function Harness() {
    const [draft, setDraft] = useState("");
    text = draft;
    return <TextComposer label="Message" draft={draft} onDraftChange={setDraft} onSend={() => { sent.push(draft); }}
      disabled={false} sending={false} sendLabel="Send" />;
  }
  function button(label: string) {
    const result = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!result) throw new Error(`Missing ${label}`);
    return result;
  }
  return {
    sent, commands, listeners, button, draft: () => text,
    async render(selected?: string) {
      await act(async () => {
        root.render(<QueryClientProvider client={client}>
          <DesktopSpeechProvider bindings={bindings} selected={selected}><Harness /></DesktopSpeechProvider>
        </QueryClientProvider>);
      });
    },
    async click(label: string) { await act(async () => { button(label).click(); }); },
    async close() {
      await act(async () => root.unmount());
      client.clear();
      container.remove();
      for (const reset of restore) reset();
    },
  };
}

test("a refused microphone shows how to enable access without switching speech services", async () => {
  const account = { generation: 1, token: "fixture", organizationId: "org_example", baseUrl: "https://example.test", apiBaseUrl: "https://example.test" };
  let uploads = 0;
  const voice = clipDictation({
    account: () => account,
    subscribe: () => () => {},
    record: async () => { throw new DOMException("Permission denied", "NotAllowedError"); },
    send: async () => { uploads++; return "denied"; },
  });
  const ui = composer([{ version: 1, key: "clips", value: voice }]);
  try {
    await ui.render("clips");
    await ui.click("Dictate message");
    expect(ui.button("Dictate message").title).toContain("system settings");
    expect(ui.commands).toEqual([]);
    expect(uploads).toBe(0);
  } finally { await ui.close(); }
});

test("only a reviewed clip reaches the draft, while discard, account change and denied clips never submit", async () => {
  const wav = () => encodeClip(new Float32Array([-1, 0, 1]));
  const receipt = { text: "Morning", requestId: "request", priceMicroUsd: 20000, revision: "clips-1" };
  let account = { generation: 1, token: "fixture", organizationId: "org_example", baseUrl: "https://example.test", apiBaseUrl: "https://example.test" };
  let changed = () => {};
  let finished = 0;
  let pending = Promise.withResolvers<typeof receipt | "denied">();
  const clips: Uint8Array[] = [];
  const signals: AbortSignal[] = [];
  const service = clipDictation({
    account: () => account,
    subscribe: fn => { changed = fn; return () => { changed = () => {}; }; },
    record: async signal => {
      signals.push(signal);
      return async () => { finished++; return wav(); };
    },
    send: async bytes => { clips.push(bytes); return pending.promise; },
  });
  const ui = composer([{ version: 1, key: "clips", value: service }]);
  try {
    await ui.render("clips");
    await ui.click("Dictate message");
    await ui.click("Discard dictation");
    expect(signals[0].aborted).toBe(true);
    expect(finished).toBe(0);
    await ui.click("Dictate message");
    await ui.click("Stop dictation");
    expect(finished).toBe(1);
    expect(Array.from(clips[0].slice(44))).toEqual([0, 128, 0, 0, 255, 127]);
    await act(async () => { pending.resolve("denied"); });
    expect(ui.draft()).toBe("");
    expect(clips[0].every(n => !n)).toBe(true);
    pending = Promise.withResolvers();
    await ui.click("Dictate message");
    await ui.click("Stop dictation");
    await act(async () => { account = { ...account, generation: 2 }; changed(); pending.resolve(receipt); });
    expect(signals[2].aborted).toBe(true);
    expect(ui.draft()).toBe("");
    pending = Promise.withResolvers();
    await ui.click("Dictate message");
    await ui.click("Stop dictation");
    await act(async () => { pending.resolve(receipt); });
    expect(ui.draft()).toBe("Morning");
    await ui.click("Dictate message");
    expect(ui.button("Send").disabled).toBe(true);
    await ui.click("Discard dictation");
    expect(ui.draft()).toBe("Morning");
    expect(ui.sent).toEqual([]);
    expect(ui.commands).toEqual([]);
    expect(clips).toHaveLength(3);
    await ui.click("Send");
    expect(ui.sent).toEqual(["Morning"]);
  } finally { await ui.close(); }
});

test("switching the selected service revokes a pending Send and fences old transcripts", async () => {
  const first = service("first");
  const second = service("second");
  const ui = composer([first.binding, second.binding]);
  try {
    await ui.render("first");
    expect(first.takes).toHaveLength(0);
    await ui.click("Dictate message");
    const take = first.takes[0];
    expect(take.language).toBe(navigator.language);
    await act(async () => {
      take.emit({ type: "ready" });
      take.emit({ type: "result", segments: ["first", "draft"] });
    });
    await ui.click("Send");
    expect(first.calls).toEqual(["stop"]);
    await ui.render("second");
    expect(first.calls).toEqual(["stop", "cleanup"]);
    expect(ui.button("Dictate message").title).toBe("Dictate with second");
    expect(second.takes).toHaveLength(0);
    await ui.click("Dictate message");
    const next = second.takes[0];
    await act(async () => {
      next.emit({ type: "ready" });
      take.emit({ type: "result", segments: ["late"] });
      take.emit({ type: "end" });
    });
    expect(ui.draft()).toBe("first draft");
    expect(ui.sent).toEqual([]);
    await ui.click("Stop dictation");
    await act(async () => {
      next.emit({ type: "result", segments: ["continued"] });
      next.emit({ type: "end" });
      next.emit({ type: "result", segments: ["late again"] });
    });
    expect(ui.draft()).toBe("first draft continued");
    expect(second.calls).toEqual(["stop", "cleanup"]);
    expect(ui.commands).toEqual([]);
  } finally { await ui.close(); }
});

test("discard during startup and unmount both cancel the take without requesting final words", async () => {
  const selected = service("custom");
  const ui = composer([selected.binding]);
  try {
    await ui.render("custom");
    await ui.click("Dictate message");
    const take = selected.takes[0];
    await ui.click("Discard dictation");
    expect(take.signal.aborted).toBe(true);
    await act(async () => {
      take.emit({ type: "ready" });
      take.emit({ type: "result", segments: ["late"] });
    });
    expect(ui.draft()).toBe("");
    await ui.click("Dictate message");
  } finally { await ui.close(); }
  expect(selected.calls).toEqual(["cleanup", "cleanup"]);
});

test("an unavailable selection cannot launch a different service, the OS, or the browser", async () => {
  const other = service("other");
  const ui = composer([other.binding]);
  try {
    await ui.render("missing");
    expect(ui.button("Dictate message").getAttribute("aria-disabled")).toBe("true");
    expect(ui.button("Dictate message").title).toContain("unavailable");
    await ui.click("Dictate message");
    window.__OPENWORK_ELECTRON__ = undefined;
    await ui.render("other");
    expect(ui.button("Dictate message").getAttribute("aria-disabled")).toBe("true");
    await ui.click("Dictate message");
    expect(other.takes).toHaveLength(0);
    expect(ui.commands).toEqual([]);
  } finally { await ui.close(); }
});

test("a failed stop cleans up and does not send an interim draft", async () => {
  const original = service("custom");
  const ui = composer([{
    ...original.binding,
    value: {
      ...original.binding.value,
      start(request) {
        original.binding.value.start(request);
        request.emit({ type: "ready" });
        request.emit({ type: "result", segments: ["interim"] });
        return { async stop() { throw new Error("unavailable"); } };
      },
    },
  }]);
  try {
    await ui.render("custom");
    await ui.click("Dictate message");
    await ui.click("Send");
    expect(ui.draft()).toBe("interim");
    expect(ui.sent).toEqual([]);
    expect(original.calls).toEqual(["cleanup"]);
  } finally { await ui.close(); }
});

test("an online service failing before ready cleans up without native fallback", async () => {
  const online = service("online", false);
  const ui = composer([online.binding]);
  try {
    await ui.render("online");
    await ui.click("Dictate message");
    await act(async () => { online.takes[0].emit({ type: "error", code: "network" }); });
    expect(online.calls).toEqual(["cleanup"]);
    expect(ui.button("Dictate message").title).toContain("couldn’t connect");
    expect(ui.commands).toEqual([]);
  } finally { await ui.close(); }
});

test("without a selection the built-in desktop bridge owns start, event filtering, stop and abort", async () => {
  const other = service("other");
  const ui = composer([other.binding]);
  try {
    await ui.render();
    await act(async () => { await Bun.sleep(10); });
    expect(ui.button("Dictate message").title).toContain("Transcribed on this device");
    await ui.click("Dictate message");
    const id = ui.commands[1][1];
    expect(ui.commands).toEqual([["__speechDictationMode"], ["__startSpeechDictation", id, navigator.language]]);
    await act(async () => {
      for (const emit of ui.listeners) {
        emit({ id, type: "ready" });
        emit({ id: "unrelated", type: "result", segments: ["ignored"] });
      }
    });
    expect(ui.draft()).toBe("");
    await ui.click("Stop dictation");
    await act(async () => {
      for (const emit of ui.listeners) {
        emit({ id, type: "result", segments: ["built in"] });
        emit({ id, type: "end" });
      }
    });
    expect(ui.draft()).toBe("built in");
    expect(ui.commands.slice(2)).toEqual([["__stopSpeechDictation", id]]);
    expect(ui.listeners.size).toBe(0);
    await ui.click("Dictate message");
    await ui.click("Discard dictation");
    expect(ui.commands.at(-1)).toEqual(["__abortSpeechDictation", ui.commands[3][1]]);
    expect(ui.listeners.size).toBe(0);
    expect(other.takes).toHaveLength(0);
  } finally { await ui.close(); }
});
