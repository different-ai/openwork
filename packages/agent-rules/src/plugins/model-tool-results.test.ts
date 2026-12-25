import assert from "node:assert/strict";
import { test } from "node:test";
import plugin, { reduceRepeatedToolResults } from "./model-tool-results.ts";

const line = "unchanged text ".repeat(12);
const file = (from: number, to: number, change = 0, path = "/notes.txt") => [
  `Read file ${path}, lines ${from}-${to}`,
  ...Array.from({ length: to - from + 1 }, (_, index) => {
    const number = from + index;
    return `${number}: ${number === change ? "corrected version" : line}`;
  }),
].join("\n");
const result = (id: string, value: string, name = "read") => ({
  type: "tool-result", id, name, result: { type: "text", value },
});
const tools = (...content: unknown[]) => ({ role: "tool", content });
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });

test("repeated reads keep one full copy, the original tool pairs and every user correction", () => {
  const body = file(1, 30);
  const first = result("call_1", body);
  const second = result("call_2", body);
  const last = result("call_3", body);
  const call = { role: "assistant", content: [{ type: "tool-call", id: "call_1", name: "read", input: { path: "/notes.txt" } }] };
  const goal = user("Use EUR. " + body);
  const correction = user("Use the amended file. Do not send anything.");
  const messages = [goal, call, tools(first), tools(second), correction, tools(last)];
  const original = structuredClone(messages);
  reduceRepeatedToolResults(messages);
  for (const item of [second, last]) {
    assert.match(item.result.value, /call_1/);
    assert.ok(item.result.value.length < 200);
  }
  assert.deepEqual(messages, [original[0], original[1], original[2],
    tools(result("call_2", second.result.value)), original[4], tools(result("call_3", last.result.value))]);
  const once = structuredClone(messages);
  reduceRepeatedToolResults(messages);
  assert.deepEqual(messages, once);
});

test("overlapping reads keep edits, uncovered lines, path and the original continuation hint", () => {
  const hint = "[Output truncated. Continue reading with offset: 46]";
  const old = result("early", file(6, 42));
  const current = result("late", file(1, 45, 24) + "\n" + hint);
  reduceRepeatedToolResults([tools(old), tools(current)]);
  assert.ok(current.result.value.startsWith(file(1, 5).replace("1-5", "1-45")));
  assert.match(current.result.value, /6-23.*early/);
  assert.match(current.result.value, /24: corrected version/);
  assert.match(current.result.value, /25-42.*early/);
  assert.ok(current.result.value.endsWith("45: " + line + "\n" + hint));
  assert.equal(old.result.value, file(6, 42));
});

test("identical inspection results share text inside one request only", () => {
  const payload = "matching text ".repeat(320);
  for (const name of ["grep", "glob", "browser_observe", "computer_observe"]) {
    const a = result("first", payload, name);
    const b = result("last", payload, name);
    reduceRepeatedToolResults([tools(a, b)]);
    assert.match(b.result.value, /first/);
    assert.equal(a.result.value, payload);
    const next = result("next", payload, name);
    reduceRepeatedToolResults([tools(next)]);
    assert.equal(next.result.value, payload);
  }
});

test("leave errors, actions, media, provider tools, short text and ambiguous source ranges intact", () => {
  const body = file(1, 30);
  const messages = [
    tools(result("a", body, "shell"), result("b", body, "shell")),
    tools(result("c", body, "execute"), result("d", body, "execute")),
    tools(result("e", "short"), result("f", "short")),
    tools({ ...result("g", body), providerExecuted: true }, { ...result("h", body), namespace: "custom" }),
    tools({ ...result("i", body), result: { type: "error", value: body } }),
    tools({ ...result("j", body), result: { type: "content", value: [{ type: "text", text: body }, { type: "media" }] } }),
    tools(result("k", file(1, 30, 0, "/other.txt")), result("l", body.replace("10: ", "88: "))),
    tools(result("m", body + "\nimportant warning"), result("n", body)),
    tools(null, 123, { type: "text", text: body }),
  ];
  const original = structuredClone(messages);
  reduceRepeatedToolResults(messages);
  assert.deepEqual(messages, original);
});

test("the same rule runs on model and compaction requests and releases both hooks", async () => {
  const hooks = new Map<string, (event: { messages: unknown }) => Promise<void>>();
  const dispose = await plugin.setup({ session: {
    async hook(name, run) {
      hooks.set(name, run);
      return { async dispose() { hooks.delete(name); } };
    },
  } });
  for (const name of ["context", "compaction"]) {
    const run = hooks.get(name);
    assert.ok(run);
    const first = result("one", file(1, 20));
    const last = result("two", file(1, 20));
    await run({ messages: [tools(first), user("Keep this"), tools(last)] });
    assert.match(last.result.value, /one/);
    assert.equal(first.result.value, file(1, 20));
  }
  await dispose();
  assert.equal(hooks.size, 0);
});

test("appending a changed read preserves the already sent prefix and points only to visible text", () => {
  const first = result("v1", file(1, 60));
  const copy = result("copy", file(1, 60));
  const amended = result("v2", file(1, 60, 34));
  const repeated = result("v3", file(1, 60, 34));
  const saved = [tools(first), tools(copy), tools(amended), tools(repeated)];
  let prefix: unknown[] = [];
  for (let size = 1; size <= saved.length; size++) {
    const request = structuredClone(saved.slice(0, size));
    reduceRepeatedToolResults(request);
    assert.deepEqual(request.slice(0, -1), prefix);
    prefix = request;
  }
  const fresh = result("post_checkpoint", file(1, 60, 34));
  reduceRepeatedToolResults([user("Summary"), tools(fresh)]);
  assert.equal(fresh.result.value, amended.result.value);
});

test("a short intervening edit keeps the restored line visible on a later full read", () => {
  const first = result("first", file(1, 40));
  const edit = result("edit", file(22, 22, 22));
  const restored = result("restored", file(1, 40));
  reduceRepeatedToolResults([tools(first), tools(edit), tools(restored)]);
  assert.equal(edit.result.value, file(22, 22, 22));
  assert.ok(restored.result.value.includes("22: " + line));
  assert.match(restored.result.value, /1-21.*first/);
  assert.match(restored.result.value, /23-40.*first/);
});
