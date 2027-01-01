import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { autoCompacts, chatContextTokens, contextTokensFromInfo, contextUse, withCompactedContext } from "../src/react-app/domains/session/sync/context-use";
import { mergeReplyMetadata } from "../src/react-app/domains/session/sync/reply-model";

const message = (id: string, role: UIMessage["role"], contextTokens?: number): UIMessage => ({
  id, role, parts: [], metadata: { opencode: contextTokens === undefined ? {} : { contextTokens } },
});

describe("context tokens", () => {
  test("adds up everything the model held for its latest reply", () => {
    expect(contextTokensFromInfo({ role: "assistant", tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 300, write: 10 } } })).toBe(435);
    expect(contextTokensFromInfo({ role: "assistant", tokens: { total: 500, input: 100, output: 20 } })).toBe(500);
  });
  test("has nothing to report before a reply is measured", () => {
    expect(contextTokensFromInfo({ role: "assistant", tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } })).toBeUndefined();
    expect(contextTokensFromInfo({ role: "assistant" })).toBeUndefined();
    expect(contextTokensFromInfo({ role: "user", tokens: { input: 9 } })).toBeUndefined();
  });
  test("starts over after either engine compacts", () => {
    expect(contextTokensFromInfo({ role: "system", compacted: true })).toBe(0);
    expect(contextTokensFromInfo({ role: "assistant", summary: true, time: { completed: 4 }, tokens: { input: 9_000 } })).toBe(0);
    expect(contextTokensFromInfo({ role: "assistant", summary: true, time: {}, tokens: { input: 9_000 } })).toBeUndefined();
    expect(contextTokensFromInfo({ role: "assistant", summary: true, time: { completed: 4 }, error: { name: "x" }, tokens: { input: 9_000 } })).toBeUndefined();
  });
  test("reads the latest measured message", () => {
    expect(chatContextTokens([message("a", "assistant", 40), message("b", "user"), message("c", "assistant", 90), message("d", "user")])).toBe(90);
    expect(chatContextTokens([message("a", "assistant", 40), message("b", "system", 0)])).toBe(0);
    expect(chatContextTokens([message("a", "user")])).toBeUndefined();
  });
  test("marks a live compaction and keeps the rest of the message", () => {
    const before: UIMessage[] = [message("a", "assistant", 40), { ...message("b", "assistant", 90), metadata: { opencode: { contextTokens: 90, replyModel: { modelID: "m" } } } }];
    const after = withCompactedContext(before);
    expect(chatContextTokens(after)).toBe(0);
    expect(after[1]?.metadata).toEqual({ opencode: { contextTokens: 0, replyModel: { modelID: "m" } } });
    expect(chatContextTokens([...after, message("c", "assistant", 12)])).toBe(12);
    expect(withCompactedContext([])).toEqual([]);
  });
  test("keeps the figure when a later update does not carry it", () => {
    expect(mergeReplyMetadata({ opencode: { contextTokens: 90 } }, { opencode: { completed: 3 } })).toEqual({ opencode: { contextTokens: 90, completed: 3 } });
  });
});

describe("context use", () => {
  const limit = { context: 200_000, output: 64_000 };
  test("measures against the point where each engine compacts", () => {
    expect(contextUse({ tokens: 85_000, limit, engine: "v2", auto: true })).toEqual({ room: 170_000, percent: 50, tooLong: false });
    expect(contextUse({ tokens: 84_000, limit, engine: "v1", auto: true })).toEqual({ room: 168_000, percent: 50, tooLong: false });
  });
  test("follows an input limit when the model has one", () => {
    expect(contextUse({ tokens: 50_000, limit: { ...limit, input: 100_000 }, engine: "v2", auto: true })?.room).toBe(84_000);
    expect(contextUse({ tokens: 50_000, limit: { ...limit, input: 100_000 }, engine: "v1", auto: true })?.room).toBe(80_000);
  });
  test("counts the whole context when nothing compacts by itself", () => {
    expect(contextUse({ tokens: 50_000, limit, engine: "v2", auto: false })).toEqual({ room: 200_000, percent: 25, tooLong: false });
  });
  test("stops at full and says when the chat no longer fits", () => {
    expect(contextUse({ tokens: 190_000, limit, engine: "v2", auto: true })).toEqual({ room: 170_000, percent: 100, tooLong: false });
    expect(contextUse({ tokens: 210_000, limit, engine: "v2", auto: true })).toEqual({ room: 170_000, percent: 100, tooLong: true });
  });
  test("shows a trace as soon as there is something to show", () => {
    expect(contextUse({ tokens: 10, limit, engine: "v2", auto: true })?.percent).toBe(1);
    expect(contextUse({ tokens: 0, limit, engine: "v2", auto: true })?.percent).toBe(0);
  });
  test("stays quiet when the model does not say how much it holds", () => {
    expect(contextUse({ tokens: 10, limit: { context: 0, output: 0 }, engine: "v2", auto: true })).toBeNull();
    expect(contextUse({ tokens: 10, limit: { context: 8_000, output: 8_000 }, engine: "v1", auto: true })).toBeNull();
  });
  test("compacts by itself unless the setting is off", () => {
    expect(autoCompacts(undefined)).toBe(true);
    expect(autoCompacts({ compaction: { prune: true } })).toBe(true);
    expect(autoCompacts({ compaction: { auto: false } })).toBe(false);
  });
});
