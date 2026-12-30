import { afterEach, expect, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";

const device = "http://127.0.0.1:9/workspace/ws_1/opencode2";
const originalFetch = globalThis.fetch;
const saved = { provider: "personal", model: "vendor/large-1" };
const signal = new AbortController().signal;

function stub(response: Response) {
  const requests: Request[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return response;
    },
  });
  return requests;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("a saved connection test sends the exact model once without opening a chat", async () => {
  const requests = stub(Response.json({ data: { text: "OK" } }));
  const client = createClientV2(device, "/tmp/ws", { token: "t" });
  expect(await client.testSavedModel(saved, signal)).toEqual({ outcome: "working" });
  expect(requests.map(r => [r.method, r.url])).toEqual([["POST", device + "/api/experimental/generate"]]);
  expect(await requests[0].json()).toEqual({ prompt: "Reply with OK.", model: { providerID: "personal", id: saved.model } });
});

test("saved model errors are reduced to a category", async () => {
  const client = createClientV2(device, "/tmp/ws", { token: "t" });
  stub(Response.json({ error: { message: "credit balance is too low" } }, { status: 400 }));
  expect(await client.testSavedModel(saved, signal)).toEqual({ outcome: "credit" });
  stub(Response.json({ data: { text: " " } }));
  expect(await client.testSavedModel(saved, signal)).toEqual({ outcome: "no_reply" });
});

test("a remote workspace or a cancelled test cannot spend a request", async () => {
  const requests = stub(Response.json({ text: "OK" }));
  const remote = createClientV2("https://example.org/workspace/ws/opencode2", "/tmp/ws", { token: "t" });
  expect(await remote.testSavedModel(saved, signal)).toEqual({ outcome: "need_key" });
  const local = createClientV2(device, "/tmp/ws", { token: "t" });
  expect(await local.testSavedModel(saved, AbortSignal.abort())).toEqual({ outcome: "cancelled" });
  expect(requests).toHaveLength(0);
});
