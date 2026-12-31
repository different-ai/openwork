import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../src/app/types";
import {
  messageCreated,
  mergeSnapshotAndLiveMessages,
  mergeSnapshotIntoCachedMessages,
  upsertMessageByChronology,
} from "../src/react-app/domains/session/sync/message-merge";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";
import { failedTurnProgress } from "../src/react-app/domains/session/sync/transcript-reconcile";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

function row(id: string, created?: number | null): UIMessage {
  return { id, role: "assistant", metadata: { opencode: { created } }, parts: [] };
}

const appendLive = (snapshot: UIMessage[], live: UIMessage[]) =>
  mergeSnapshotAndLiveMessages(snapshot, live, { appendLiveOnlyMessages: true });

function expectSameRows(actual: UIMessage[], expected: UIMessage[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((item, index) => expect(actual[index]).toBe(item));
}

for (const merge of [mergeSnapshotIntoCachedMessages, appendLive]) {
  test(`${merge.name}: prefers the nearest active successor even with a closer predecessor and reversed base`, () => {
    const p = row("p");
    const a = row("a");
    const gap = row("gap");
    const b = row("b");
    const c = row("c");
    expectSameRows(merge([c, b, p], [p, a, gap, b, c]), [c, a, gap, b, p]);
    expectSameRows(merge([p, b, c], [c, b, gap, a, p]), [gap, a, p, b, c]);
  });

  test(`${merge.name}: appends when no source neighbor is present and there is no greater timestamp`, () => {
    const anchor = row("snapshot-only", null);
    const first = row("first", -0);
    const last = row("last", +0);
    expectSameRows(merge([anchor], [first, last]), [anchor, first, last]);
  });

  test(`${merge.name}: retains source order when every timestamp is NaN`, () => {
    const a = row("a", NaN);
    const b = row("b", NaN);
    const c = row("c", NaN);
    expectSameRows(merge([b], [a, b, c]), [a, b, c]);
  });

  test(`${merge.name}: compares infinities without treating null, undefined or NaN as timestamps`, () => {
    const plus = row("plus", Infinity);
    const minus = row("minus", -Infinity);
    const absent = row("absent", null);
    const unknown = row("unknown", undefined);
    const nan = row("nan", NaN);
    const zero = row("zero", -0);
    expectSameRows(merge([unknown, plus, absent], [absent, plus, nan, zero, minus]),
      [unknown, minus, zero, plus, nan, absent]);
  });
}

test("updates the first result occurrence when a duplicate inserts before it", () => {
  const anchor = row("anchor");
  const first = row("duplicate");
  const second = row("duplicate");
  const tail = row("tail");
  const source = [anchor, first, second, tail];
  expectSameRows(appendLive([anchor], source), [anchor, second, tail, first]);
  expectSameRows(mergeSnapshotIntoCachedMessages([anchor], source), [anchor, first, tail]);
});

test("keeps the first duplicate base node as the source-neighbor anchor", () => {
  const first = row("anchor");
  const second = row("anchor");
  const intervening = row("base-only");
  const tail = row("tail");
  for (const merge of [mergeSnapshotIntoCachedMessages, appendLive]) {
    expectSameRows(merge([first, intervening, second], [first, tail]), [first, tail, intervening, first]);
  }
});

test("a new message with no source position does not build an ID index on upsert", () => {
  let idReads = 0;
  const messages = Array.from({ length: 500 }, (_, index): UIMessage => ({
    ...row(`row-${index}`, index === 0 ? null : 2),
    get id() { idReads += 1; return `row-${index}`; },
  }));
  const incoming = row("new", 1);
  const result = upsertMessageByChronology(messages, incoming);
  expect(idReads).toBeLessThanOrEqual(3 * messages.length);
  expectSameRows(result, [messages[0], incoming, ...messages.slice(1)]);
});

test("keeps a streaming reply above a later follow-up on snapshot refresh and upsert", () => {
  const user = { ...row("user", 10), role: "user" } as const;
  const reply = { ...row("reply", 20), parts: [{ type: "text", text: "Streaming answer", state: "streaming" }] } satisfies UIMessage;
  const followUp = { ...row("follow-up", 30), role: "user" } as const;
  const partial = { ...reply, parts: [{ type: "text", text: "Streaming", state: "streaming" }] } satisfies UIMessage;
  const updated = { ...reply, parts: [...reply.parts, { type: "step-start" }] } satisfies UIMessage;
  expectSameRows(upsertMessageByChronology([user, reply, followUp], updated), [user, updated, followUp]);
  expectSameRows(upsertMessageByChronology([user, followUp], reply), [user, reply, followUp]);
  for (const merge of [mergeSnapshotIntoCachedMessages, appendLive]) {
    expectSameRows(merge([user, partial], [user, reply, followUp]), [user, reply, followUp]);
  }
});

test("an existing reply keeps its position when another streaming block starts after a follow-up", () => {
  const sessionID = "ses_merge_reply_order";
  const sync = { workspaceId: "ws_merge_reply_order", baseUrl: "http://127.0.0.1:9/w/fixture/opencode2", openworkToken: "fixture" };
  const location = { directory: "/fixture" };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ location, data: [] }), { preconnect: originalFetch.preconnect });
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const release = trackWorkspaceSessionSync(sync, sessionID);
  const key = transcriptKey(sync.workspaceId, sessionID);
  const client = getReactQueryClient();
  const translation = createV2EventTranslationState();
  const apply = (event: Record<string, unknown>) => {
    for (const translated of translateV2Event({ location, ...event }, translation) ?? []) {
      __applySessionSyncEventForTest(sync, translated);
    }
  };
  const prompt = (inboxID: string, created: number) => apply({
    type: "session.inbox.enqueued", created,
    data: { sessionID, inboxID, item: { type: "user", payload: { text: inboxID } } },
  });
  const replyBlock = (ordinal: number, timestamp: number) => apply({
    type: "session.text.started", created: timestamp,
    data: { sessionID, messageID: "msg_reply", ordinal, timestamp },
  });
  const ids = () => client.getQueryData<UIMessage[]>(key)?.map(({ id }) => id);
  try {
    prompt("msg_first", 1_000);
    replyBlock(0, 1_100);
    prompt("msg_follow_up", 3_000);
    expect(ids()).toEqual(["msg_first", "msg_reply", "msg_follow_up"]);
    replyBlock(1, 5_000);
    expect(ids()).toEqual(["msg_first", "msg_reply", "msg_follow_up"]);
  } finally {
    release();
    dispose();
    globalThis.fetch = originalFetch;
    client.removeQueries({ queryKey: key });
  }
});

test("a live failure uses its own message ID and never borrows a previous reply", () => {
  const sessionID = "ses_failure";
  const sync = { workspaceId: "ws_failure", baseUrl: "http://127.0.0.1:9/opencode2", openworkToken: "fixture" };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ data: [] }), { preconnect: originalFetch.preconnect });
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const release = trackWorkspaceSessionSync(sync, sessionID);
  const key = transcriptKey(sync.workspaceId, sessionID);
  const client = getReactQueryClient();
  const failure = (messageID?: string) => {
    __applySessionSyncEventForTest(sync, { type: "session.error", properties: { sessionID, messageID, error: { name: "TimeoutError" } } });
    return client.getQueryData<UIMessage[]>(key)?.at(-1)?.id;
  };
  try {
    const current: UIMessage[] = [row("old"), { id: "new", role: "user", parts: [] }];
    client.setQueryData(key, current);
    expect(failure()).toBe(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${sessionID}:new`);
    client.setQueryData(key, [...current, row("failed"), row("unrelated")]);
    expect(failure("failed")).toBe(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}failed`);
  } finally {
    release();
    dispose();
    globalThis.fetch = originalFetch;
    client.removeQueries({ queryKey: key });
  }
});

function failedReply(withText: boolean) {
  const sessionID = "session-fixture";
  return snapshotToUIMessages({ messages: [{
    info: {
      id: "reply", sessionID, role: "assistant", parentID: "user", time: { created: 2 },
      modelID: "model", providerID: "fixture", mode: "build", agent: "build", path: { cwd: "/fixture", root: "/fixture" },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      error: { name: "UnknownError", data: { message: "The stream stopped" } },
    },
    parts: withText ? [{ type: "text", id: "text", sessionID, messageID: "reply", text: "Partial answer" }] : [],
  }] });
}

test("an empty failed reply can recover an earlier tool step only through the same parent ID", () => {
  const [error] = failedReply(false);
  const step: UIMessage = { ...row("earlier"), metadata: { opencode: { parentID: "user" } }, parts: [
    { type: "dynamic-tool", toolName: "write", toolCallId: "call", state: "input-available", input: {} },
  ] };
  expect(failedTurnProgress([step, error], error)).toBe("tool");
  expect(failedTurnProgress([{ ...step, metadata: { opencode: { parentID: "other" } } }, error], error)).toBeUndefined();
});

test("keeps a failed assistant turn's visible reply before its same-timestamp synthetic error", () => {
  const [reply, error] = failedReply(true);
  expect(reply.parts[0]).toMatchObject({ type: "text", text: "Partial answer" });
  expect(error.id).toBe(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${reply.id}`);
  expect(messageCreated(reply)).toBe(2);
  expect(messageCreated(error)).toBe(2);
  const first = row("user", 1);
  const next = row("next", 3);
  for (const merge of [mergeSnapshotIntoCachedMessages, appendLive]) {
    expectSameRows(merge([first], [first, reply, error, next]), [first, reply, error, next]);
  }
});

for (const n of [200, 500, 2_500, 6_000, 12_000]) {
  for (const shape of ["single tie", "all tied", "missing"] as const) {
    test(`oldest-anchor merge stays bounded at ${n} rows (${shape})`, () => {
      let reads = 0;
      const transcript = Array.from({ length: n }, (_, index): UIMessage => ({
        ...row(`row-${index}`),
        get id() { reads += 1; return `row-${index}`; },
        metadata: { opencode: { get created() {
          reads += 1;
          if (shape === "missing") return undefined;
          return shape === "all tied" ? 1 : index === 11 ? 10 : index;
        } } },
      }));
      Object.freeze(transcript);
      const anchor = [transcript[0]];
      Object.freeze(anchor);
      for (const merge of [mergeSnapshotIntoCachedMessages, appendLive]) {
        reads = 0;
        const result = merge(anchor, transcript);
        // The former neighbor scans re-read IDs inside nested searches.
        expect(reads).toBeLessThan(12 * n);
        expect(result.length === n && result.every((item, index) => item === transcript[index])).toBe(true);
      }
    });
  }
}

test("matches the legacy merge and upsert in 10,000 small and 300 deep fixed-seed cases", async () => {
  // Mixed NaN timestamps make the legacy comparator non-transitive. Compare
  // exact order in V8, the Electron renderer's engine, rather than JSC's sort.
  const oracle = fileURLToPath(new URL("../test-fixtures/message-merge-oracle.ts", import.meta.url));
  const child = Bun.spawn(["node", oracle], { stdout: "inherit", stderr: "inherit", timeout: 55_000 });
  const code = await child.exited;
  if (child.signalCode) throw new Error(`Message merge oracle terminated by ${child.signalCode}`);
  expect(code).toBe(0);
}, 60_000);

function message(id: string, role: "user" | "assistant", text: string, created: number): UIMessage {
  return {
    id,
    role,
    metadata: { opencode: { created } },
    parts: [{ type: "text", text, state: "done" }],
  };
}

for (const { name, merge } of [
  {
    name: "mergeSnapshotAndLiveMessages",
    merge: (snapshot: UIMessage[], cached: UIMessage[]) =>
      mergeSnapshotAndLiveMessages(snapshot, cached, { appendLiveOnlyMessages: true }),
  },
  { name: "mergeSnapshotIntoCachedMessages", merge: mergeSnapshotIntoCachedMessages },
]) {
  describe(name, () => {
    test("keeps terminal tools by call identity without blocking fresh snapshot output", () => {
      const running = {
        id: "tools", role: "assistant", parts: [{
          type: "dynamic-tool", toolName: "bash", toolCallId: "call-a",
          state: "input-streaming", input: { command: "pwd" },
        }],
      } satisfies UIMessage;
      for (const terminal of [
        { state: "output-available", output: "finished" } as const,
        { state: "output-error", errorText: "failed" } as const,
      ]) {
        const completed: UIMessage = {
          ...running, parts: [{ ...running.parts[0], ...terminal }],
        };
        expect(merge([running], [completed])[0]).toBe(completed);
        const inputAvailable: UIMessage = {
          ...running, parts: [{ ...running.parts[0], state: "input-available" }],
        };
        expect(merge([inputAvailable], [completed])[0]).toBe(completed);
        expect(merge([completed], [running])[0]?.parts).toEqual(completed.parts);
        const reordered: UIMessage = {
          ...running, parts: [{
            type: "dynamic-tool", toolName: "bash", toolCallId: "call-b",
            state: "input-streaming", input: {},
          }, ...running.parts],
        };
        expect(merge([reordered], [completed])[0]?.parts).toEqual([
          reordered.parts[0], completed.parts[0],
        ]);
        expect(merge([running], [reordered])[0]?.parts).toEqual([
          running.parts[0], reordered.parts[0],
        ]);
        const refreshed: UIMessage = { ...completed, parts: [{
          type: "dynamic-tool", toolName: "bash", toolCallId: "call-a",
          state: "output-available", input: {}, output: "fresh snapshot output",
        }] };
        expect(merge([refreshed], [completed])[0]?.parts).toEqual(refreshed.parts);
      }
    });

    for (const historySize of [200, 400, 800]) {
      test(`bounds timestamp reads for a 140-message snapshot over ${historySize} cached messages`, () => {
        let reads = 0;
        function countedMessage(index: number, text = `answer-${index}`): UIMessage {
          return {
            ...message(`msg-${index}`, "assistant", text, index),
            metadata: { opencode: { get created() { reads += 1; return index; } } },
          };
        }
        const cached = Array.from({ length: historySize }, (_, index) => countedMessage(index));
        const snapshot = Array.from({ length: 140 }, (_, index) => countedMessage(historySize - 140 + index));
        const first = merge(snapshot, cached);
        const active = countedMessage(historySize - 1, `answer-${historySize - 1} live delta`);
        const current = [...first.slice(0, -1), active];
        reads = 0;

        const result = merge(snapshot, current);
        const timestampReads = reads;
        expect(result.map((item) => item.id)).toEqual(cached.map((item) => item.id));
        for (let index = 0; index < historySize - 1; index += 1) {
          expect(first[index]).toBe(cached[index]);
          expect(result[index]).toBe(first[index]);
        }
        expect(result.at(-1)).toBe(active);
        expect(current.at(-1)).toBe(active);
        expect(snapshot.at(-1)?.parts).toEqual([
          { type: "text", text: `answer-${historySize - 1}`, state: "done" },
        ]);
        // A bounded snapshot must not make each missing message scan the growing history.
        expect(timestampReads).toBeLessThanOrEqual(historySize + 2 * snapshot.length);
      });
    }

    test("preserves empty-input array identity", () => {
      const messages = [message("one", "user", "one", 1)];
      expect(merge([], messages)).toBe(messages);
      expect(merge(messages, [])).toBe(messages);
    });

    test("sorts unique timestamps without losing snapshot history, live parts, or references", () => {
      const historical = message("history", "user", "old prompt", 0);
      const snapshotActive = message("active", "assistant", "short", 3);
      snapshotActive.parts.push({ type: "reasoning", text: "thinking", state: "done" });
      const liveActive = message("active", "assistant", "short plus live text", 30);
      liveActive.parts.push(
        { type: "reasoning", text: "thinking more", state: "done" },
        { type: "text", text: "extra part", state: "done" },
      );
      const middle = message("middle", "user", "next prompt", 2);
      const tail = message("tail", "assistant", "tail", 4);
      const snapshot = [snapshotActive, historical];
      const cached = [tail, liveActive, middle];
      const result = merge(snapshot, cached);

      expect(result.map((item) => item.id)).toEqual(["history", "middle", "active", "tail"]);
      expect(result[0]).toBe(historical);
      expect(result[1]).toBe(middle);
      expect(result[3]).toBe(tail);
      expect(result[2]?.metadata).toBe(snapshotActive.metadata);
      expect(result[2]?.parts).toEqual(liveActive.parts);
      expect(merge(snapshot, cached)[2]).toBe(result[2]);
      expect(snapshot).toEqual([snapshotActive, historical]);
      expect(cached).toEqual([tail, liveActive, middle]);
      expect(snapshotActive.parts[0]).toEqual({ type: "text", text: "short", state: "done" });
    });

    for (const created of [2, undefined, NaN, Infinity, -Infinity, "2"]) {
      test(`preserves source-neighbor ordering for tied or invalid timestamps (${String(created)})`, () => {
        const before = message("before", "user", "before", 2);
        const anchor = message("anchor", "assistant", "anchor", 2);
        const after = message("after", "user", "after", 2);
        for (const item of [before, anchor, after]) {
          item.metadata = { opencode: { created } };
        }

        const result = merge([anchor], [before, anchor, after]);
        expect(result.map((item) => item.id)).toEqual(["before", "anchor", "after"]);
        expect(result[0]).toBe(before);
        expect(result[1]).toBe(anchor);
        expect(result[2]).toBe(after);
      });
    }

    test("keeps timestamp insertion precedence over source neighbors when timestamps tie", () => {
      const before = message("before", "user", "before", 2);
      const anchor = message("anchor", "assistant", "anchor", 2);
      const later = message("later", "assistant", "later", 3);
      expect(merge([anchor, later], [before, anchor]).map((item) => item.id)).toEqual([
        "anchor", "before", "later",
      ]);
      expect(merge([later, anchor], [before, anchor]).map((item) => item.id)).toEqual([
        "before", "anchor", "later",
      ]);
    });

    test("does not sort mixed missing timestamps away from their source anchors", () => {
      const before = message("before", "user", "before", 1);
      delete before.metadata;
      const anchor = message("anchor", "assistant", "anchor", 2);
      const later = message("later", "assistant", "later", 3);
      const result = merge([later, anchor], [before, anchor]);
      expect(result.map((item) => item.id)).toEqual(["later", "before", "anchor"]);
      expect(result[0]).toBe(later);
      expect(result[1]).toBe(before);
      expect(result[2]).toBe(anchor);
    });
  });
}

describe("message merge duplicate and inclusion semantics", () => {
  test("only appends live-only messages when requested", () => {
    const snapshot = [message("history", "user", "history", 1)];
    const live = [message("tail", "assistant", "tail", 2)];
    expect(mergeSnapshotAndLiveMessages(snapshot, live)).toEqual(snapshot);
    expect(mergeSnapshotAndLiveMessages(snapshot, live, { appendLiveOnlyMessages: false })).toEqual(snapshot);
  });

  for (const created of [2, 3]) {
    test(`retains live duplicates but deduplicates cached-only ids (second timestamp ${created})`, () => {
      const anchor = message("anchor", "user", "anchor", 1);
      const first = message("duplicate", "assistant", "first", 2);
      const second = message("duplicate", "assistant", "second", created);
      const cached = [first, anchor, second];
      const liveResult = mergeSnapshotAndLiveMessages([anchor], cached, { appendLiveOnlyMessages: true });
      expect(liveResult.map((item) => item.id)).toEqual(["anchor", "duplicate", "duplicate"]);
      expect(liveResult[1]).toBe(first);
      expect(liveResult[2]).toBe(second);
      const cachedResult = mergeSnapshotIntoCachedMessages([anchor], cached);
      expect(cachedResult).toHaveLength(2);
      expect(cachedResult[1]).toBe(first);
    });
  }

  test("preserves each function's existing duplicate snapshot selection and last cached match", () => {
    const first = message("duplicate", "assistant", "first", 1);
    const second = message("duplicate", "assistant", "second", 2);
    const liveFirst = message("duplicate", "assistant", "short", 2);
    const liveLast = message("duplicate", "assistant", "longest live answer", 2);
    const tail = message("tail", "assistant", "tail", 3);
    const snapshot = [first, second];
    const cached = [liveFirst, liveLast, tail];
    const liveResult = mergeSnapshotAndLiveMessages(snapshot, cached, { appendLiveOnlyMessages: true });
    const cachedResult = mergeSnapshotIntoCachedMessages(snapshot, cached);
    expect(liveResult).toHaveLength(3);
    expect(cachedResult).toHaveLength(3);
    expect(liveResult[0]?.metadata).toBe(first.metadata);
    expect(liveResult[1]).toBe(liveLast);
    expect(cachedResult[0]).toBe(liveLast);
    expect(cachedResult[1]).toBe(liveLast);
    for (const result of [liveResult, cachedResult]) {
      expect(result[0]?.parts).toEqual(liveLast.parts);
      expect(result[1]?.parts).toEqual(liveLast.parts);
      expect(result[2]).toBe(tail);
    }
  });
});
