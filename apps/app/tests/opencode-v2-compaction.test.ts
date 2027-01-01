import { afterEach, describe, expect, test } from "bun:test";

import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";
import { chatContextTokens } from "../src/react-app/domains/session/sync/context-use";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";

const base = "http://127.0.0.1:9/workspace/ws_compaction/opencode2";
const sessionID = "ses_compaction";
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubEngine(messages: readonly unknown[], compactStatus = 200) {
  const requests: { path: string; body: unknown }[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/api/info")) return Response.json({ version: "2.1.0" });
      if (request.method === "POST") {
        requests.push({ path: path.split(`/api/session/${sessionID}`).at(-1) ?? path, body: await request.json() });
        return Response.json({ data: {} }, { status: path.endsWith("/compact") ? compactStatus : 200 });
      }
      if (path.endsWith(`/api/session/${sessionID}/message`)) return Response.json({ data: messages });
      if (path.endsWith(`/api/session/${sessionID}`)) return Response.json({ data: { id: sessionID, title: "Example chat", time: { created: 1, updated: 1 } } });
      throw new Error(`Unexpected request: ${path}`);
    },
  });
  return { requests, client: createClientV2(base, "/tmp/ws", { token: "t" }) };
}

const user = (id: string, created: number) => ({ id, type: "user", text: "Example question", time: { created } });
const reply = (id: string, created: number, input: number) => ({
  id, type: "assistant", content: [{ type: "text", text: "Example answer" }], time: { created, completed: created + 1 },
  tokens: { input, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
});
const compaction = (status: string, created: number) => ({ id: `msg_compaction_${created}`, type: "compaction", status, reason: "manual", summary: "Example", time: { created } });

async function contextTokens(messages: readonly unknown[]) {
  const history = await stubEngine(messages).client.session.messages({ sessionID });
  return chatContextTokens(snapshotToUIMessages({ messages: history.data ?? [] }));
}

describe("OpenCode v2 compaction", () => {
  test("a finished step reports the tokens the model held", () => {
    expect(translateV2Event({ type: "session.step.ended", data: { sessionID, assistantMessageID: "msg_a", tokens: { input: 7, output: 3, reasoning: 0, cache: { read: 0, write: 0 } } } },
      createV2EventTranslationState())).toMatchObject([{ type: "message.updated", properties: { info: { id: "msg_a", sessionID, role: "assistant", tokens: { input: 7, output: 3 } } } }]);
    expect(translateV2Event({ type: "session.step.ended", data: { sessionID, assistantMessageID: "msg_a" } }, createV2EventTranslationState())).toBeNull();
  });

  test("history starts over after a completed compaction and follows the next reply", async () => {
    expect(await contextTokens([user("msg_1", 1), reply("msg_2", 2, 500)])).toBe(510);
    expect(await contextTokens([user("msg_1", 1), reply("msg_2", 2, 500), compaction("completed", 4)])).toBe(0);
    expect(await contextTokens([user("msg_1", 1), reply("msg_2", 2, 500), compaction("completed", 4), user("msg_5", 5), reply("msg_6", 6, 90)])).toBe(100);
  });

  test("a compaction that did not finish changes nothing", async () => {
    expect(await contextTokens([user("msg_1", 1), reply("msg_2", 2, 500), compaction("failed", 4)])).toBe(510);
    expect(await contextTokens([user("msg_1", 1), reply("msg_2", 2, 500), compaction("running", 4)])).toBe(510);
  });

  test("a compaction adds no message to the chat", async () => {
    const history = await stubEngine([user("msg_1", 1), reply("msg_2", 2, 500), compaction("completed", 4)]).client.session.messages({ sessionID });
    expect(history.data?.map((message) => message.info.id)).toEqual(["msg_1", "msg_2"]);
  });

  test("compacting by hand uses the chosen model", async () => {
    const { client, requests } = stubEngine([]);
    const result = await client.session.summarize({ sessionID, providerID: "example", modelID: "example-model" });
    expect(result.data).toBe(true);
    expect(requests).toEqual([
      { path: "/model", body: { model: { providerID: "example", id: "example-model" } } },
      { path: "/compact", body: {} },
    ]);
  });

  test("a refused compaction is reported", async () => {
    const result = await stubEngine([], 409).client.session.summarize({ sessionID });
    expect(result.data).toBeUndefined();
    expect(result.error).toBeDefined();
  });
});
