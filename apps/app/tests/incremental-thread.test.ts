import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { createSessionTargetSelector, deriveOpenTargets, deriveSessionFileEvidence } from "../src/react-app/domains/session/artifacts/open-target";
import { deriveComposerHistory } from "../src/react-app/domains/session/surface/session-render-state";

function text(id: string, content: string, role: UIMessage["role"] = "assistant"): UIMessage {
  return { role, id, parts: [{ type: "text", text: content }] };
}

function write(path: string): UIMessage {
  return { role: "assistant", id: "write", parts: [{
    type: "dynamic-tool", state: "output-available", toolCallId: "1", toolName: "write",
    input: { filePath: path }, output: { ok: true },
  }] };
}

test("unchanged tool output is parsed once even when the streaming message is replaced", () => {
  const file = write("assets/large.png");
  let reads = 0;
  Object.defineProperty(file.parts[0], "input", { get() { reads++; return { filePath: "assets/large.png" }; } });
  const initial = deriveSessionFileEvidence([file]);
  expect(initial.map(t => t.value)).toEqual(["assets/large.png"]);
  const count = reads;
  for (let i = 0; i < 20; i++) {
    const next = { ...file, parts: [...file.parts, ...text("tail", String(i)).parts] };
    expect(deriveSessionFileEvidence([next])).toEqual(initial);
  }
  expect(reads).toBe(count);
});

test("composer history reads at most 50 distinct recent prompts and reuses unchanged messages", () => {
  let reads = 0;
  const messages = Array.from({ length: 1000 }, (_, i): UIMessage => ({
    role: "user", id: String(i), get parts() { reads++; return text("prompt", String(i)).parts; },
  }));
  const history = deriveComposerHistory(messages);
  expect(history[0]).toBe("950");
  expect(history.at(-1)).toBe("999");
  expect(reads).toBe(50);
  expect(deriveComposerHistory([...messages, text("reply", "more")])).toEqual(history);
  expect(reads).toBe(50);
  expect(deriveComposerHistory([...messages, text("edited", "999", "user"), text("new", "1000", "user")])).toEqual([...history.slice(1), "1000"]);
});

test("a stream keeps stable targets until links, tool results, or older messages change", () => {
  const select = createSessionTargetSelector();
  const file = write("first.png");
  const initial = select([file, text("tail", "working")]);
  expect(select([file, text("tail", "working on it")])).toBe(initial);
  const link = text("tail", "https://example.test/photo");
  for (const messages of [[file, link], [write("new.png"), link], [link], [link, file], [file], []]) {
    const state = select(messages);
    expect(state.openTargets).toEqual(deriveOpenTargets(messages));
    expect(state.sessionFileEvidence).toEqual(deriveSessionFileEvidence(messages));
  }
});

test("new text leaves completed rows untouched and edits to older rows are picked up", () => {
  const select = createSessionTargetSelector();
  let reads = 0;
  const history = Array.from({ length: 500 }, (_, i): UIMessage => {
    const parts = write(`photo-${i}.png`).parts;
    return { role: "assistant", id: String(i), get parts() { reads++; return parts; } };
  });
  const initial = select([...history, text("tail", "waiting")]);
  expect(initial.sessionFileEvidence).toHaveLength(500);
  reads = 0;
  for (let i = 0; i < 20; i++) {
    expect(select([...history, text("tail", `reply ${i}`)])).toBe(initial);
  }
  expect(reads).toBe(0);
  const edited = history.with(100, { ...write("replacement.png"), id: "100" });
  const values = select([...edited, text("tail", "finished")]).sessionFileEvidence.map(file => file.value);
  expect(values).toContain("replacement.png");
  expect(values).not.toContain("photo-100.png");
});
