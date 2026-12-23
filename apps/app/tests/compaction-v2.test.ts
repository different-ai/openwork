import { afterEach, expect, test } from "bun:test";
import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";
import { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest } from "../src/react-app/domains/session/sync/session-sync";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";

const sync = { workspaceId: "ws_compact", baseUrl: "http://localhost:9/workspace/ws_compact/opencode2", openworkToken: "test" };
const original = globalThis.fetch;
const sessionID = "ses_compact";
afterEach(() => {
  globalThis.fetch = original;
  useSessionActivityStore.getState().removeSession(sync.workspaceId, sessionID);
});

test("compaction progress and both outcomes reach only the owning session, without forwarding summary text", () => {
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const state = createV2EventTranslationState();
  const activity = () => useSessionActivityStore.getState().recordsByWorkspaceId[sync.workspaceId]?.[sessionID];
  try {
    for (const phase of ["started", "delta", "ended", "started", "failed"]) {
      const events = translateV2Event({ type: "session.compaction." + phase, data: {
        sessionID, reason: "manual", text: "private summary", error: { message: "private error" },
      } }, state);
      expect(events).toEqual([{ type: "session.compaction." + phase, properties: { sessionID } }]);
      for (const event of events ?? []) __applySessionSyncEventForTest(sync, event);
      expect(activity()?.compacting).toBe(phase === "started" || phase === "delta");
      expect(activity()?.compactionOutcome).toBe(phase === "ended" ? "completed" : phase === "failed" ? "failed" : undefined);
    }
    expect(translateV2Event({ type: "session.compaction.started", data: {} }, state)).toBeNull();
  } finally { dispose(); }
});

test("uses native session context usage and submits one manual compact request", async () => {
  const requests: Request[] = [];
  const usage = {
    sessionID, compactionCount: 1, estimatedTotal: 820,
    window: { measured: 800, limit: 128000, compactionTrigger: 108800 },
    buckets: [{ id: "shell", tokens: 700, items: [] }, { id: "chat", tokens: 120, items: [] }],
  };
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (req: Request) => {
    requests.push(req);
    return Response.json({ data: req.method === "GET" ? {
      ...usage, steps: [{ label: "private" }],
      buckets: usage.buckets.map(bucket => ({ ...bucket, items: [{ label: "private", tokens: 10 }] })),
    }
      : { type: "compaction", id: "msg_request", sessionID } });
  } });
  const client = createClientV2(sync.baseUrl, "/work", { token: sync.openworkToken });
  expect((await client.sessionContextUsage({ sessionID })).data).toEqual(usage);
  expect((await client.session.summarize({ sessionID })).data).toBe(true);
  expect(requests.map(req => [req.method, new URL(req.url).pathname])).toEqual([
    ["GET", "/workspace/ws_compact/opencode2/api/experimental/session/ses_compact/context/usage"],
    ["POST", "/workspace/ws_compact/opencode2/api/session/ses_compact/compact"],
  ]);
  expect(await requests[1]!.json()).toEqual({});
  for (const req of requests) {
    expect(req.headers.get("authorization")).toBe("Bearer test");
    expect(new URL(req.url).searchParams.get("location[directory]")).toBe("/work");
  }
});
