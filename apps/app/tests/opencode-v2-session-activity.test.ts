import { afterEach, describe, expect, test } from "bun:test";

import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";

const base = "http://127.0.0.1:9/workspace/ws_activity/opencode2";
const directory = "/tmp/ws";
const sessionID = "ses_activity";
const created = 1_764_000_000_000;
const busy = created + 1_000;
const idle = busy + 5_000;
const updated = idle + 86_400_000;
const turnTimes = { created, updated, busy, idle };
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubSession(time: Record<string, unknown>) {
  const data = { id: sessionID, title: "Example chat", time };
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/api/info")) return Response.json({ version: "2.1.0" });
      if (path.endsWith(`/api/session/${sessionID}`)) return Response.json({ data });
      if (path.endsWith("/api/session")) return Response.json({ data: [data] });
      throw new Error(`Unexpected request: ${path}`);
    },
  });
  return createClientV2(base, directory, { token: "t" });
}

describe("OpenCode v2 session activity", () => {
  test("get and list preserve turn timestamps separately from updated", async () => {
    const client = stubSession(turnTimes);
    const detail = await client.session.get({ sessionID });
    const list = await client.session.list();
    expect(detail.error).toBeUndefined();
    expect(list.error).toBeUndefined();
    expect(detail.data?.time).toEqual(turnTimes);
    expect(list.data?.map((session) => session.time)).toEqual([turnTimes]);
  });

  test.each([null, undefined, 0, -1])("get and list omit absent turn timestamps (%s)", async (absent) => {
    const client = stubSession({ created, updated, busy: absent, idle: absent });
    const detail = await client.session.get({ sessionID });
    const list = await client.session.list();
    expect(detail.data?.time).toStrictEqual({ created, updated });
    expect(list.data?.map((session) => session.time)).toStrictEqual([{ created, updated }]);
  });

  test("a session.created event preserves the full turn timestamps", () => {
    const event = translateV2Event({
      type: "session.created", created, location: { directory },
      data: { id: sessionID, title: "Example chat", time: turnTimes },
    }, createV2EventTranslationState());
    expect(event).toMatchObject([{ type: "session.created", properties: { info: { id: sessionID, time: turnTimes } } }]);
  });

  test("a rename event translates to a title-only update", () => {
    expect(translateV2Event({
      type: "session.renamed", created: updated, data: { sessionID, title: "New title" },
    }, createV2EventTranslationState())).toStrictEqual([
      { type: "session.updated", properties: { info: { id: sessionID, title: "New title" } } },
    ]);
  });

  test.each(["session.archived", "session.unarchived"])("%s only updates archive and mutation times", (type) => {
    expect(translateV2Event({ type, created: updated, data: { sessionID } }, createV2EventTranslationState())).toStrictEqual([
      { type: "session.updated", properties: { info: { id: sessionID, time: { updated, archived: type === "session.archived" ? updated : 0 } } } },
    ]);
  });

  test("an unknown model-switch event does not produce a session update", () => {
    expect(translateV2Event({
      type: "session.model.switched", created: updated, data: { sessionID },
    }, createV2EventTranslationState())).toBeNull();
  });
});
