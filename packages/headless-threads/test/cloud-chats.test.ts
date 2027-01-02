import assert from "node:assert/strict";
import test from "node:test";
import { createHeadlessThreadClient, HeadlessThreadError, isHeadlessModelAccessError, type HeadlessFetch } from "../src/index.js";

function machine(fetch: HeadlessFetch) {
  return createHeadlessThreadClient({ baseUrl: "https://worker.invalid", workspaceId: "one/two", token: "fixture", fetch });
}
const native = "/workspace/one%2Ftwo/opencode2/api/session";
const enabled = () => Response.json({ enabled: true, chatRouting: true });

for (const engine of ["v1", "v2"] as const) test(`${engine} snapshots and Cloud transcripts keep the Gateway reason without provider details`, async () => {
  let error: unknown;
  const client = machine(async url => {
    const { pathname } = new URL(url);
    if (pathname === "/experimental/engine-v2-preview/status") return engine === "v2" ? enabled() : Response.json({ enabled: false, chatRouting: false });
    if (engine === "v1") {
      const session = "/workspace/one%2Ftwo/opencode/session";
      if (pathname === `${session}/status`) return Response.json({});
      if (pathname === `${session}/ses_one`) return Response.json({ id: "ses_one" });
      if (pathname === `${session}/ses_one/todo`) return Response.json([]);
      assert.equal(pathname, `${session}/ses_one/message`);
      return Response.json([{ info: { id: "msg_reply", role: "assistant", error }, parts: [] }]);
    }
    if (pathname === `${native}/active`) return Response.json({ data: {} });
    if (pathname === `${native}/ses_one`) return Response.json({ data: { id: "ses_one" } });
    assert.equal(pathname, `${native}/ses_one/message`);
    return Response.json({ data: [{ id: "msg_reply", type: "assistant", error }] });
  });
  const reason = { source: "openwork_gateway", code: "openwork_gateway_out_of_credit", message: "private details" };
  for (error of [reason, { type: "api", data: { cause: { responseBody: JSON.stringify({ error: reason }) } } }, JSON.stringify({ error: reason })]) {
    const snapshot = await client.getThreadSnapshot("ses_one");
    const transcript = await client.exportTranscript("ses_one");
    assert.deepEqual(transcript.terminalError, {
      name: "GatewayModelError", source: reason.source, code: reason.code, retryable: false,
      message: "Out of credit. Ask an organization admin to add credit, or change model.",
    });
    assert.deepEqual(snapshot.messages[0]?.error, transcript.terminalError);
    assert.equal(isHeadlessModelAccessError(transcript.terminalError), true);
    assert.doesNotMatch(JSON.stringify(snapshot), /private/);
    assert.doesNotMatch(JSON.stringify(transcript), /private/);
  }
  for (error of [{ ...reason, source: "provider" }, { ...reason, code: "unknown" }, { type: "api", message: "Try again", statusCode: 503 }]) {
    const { terminalError } = await client.exportTranscript("ses_one");
    assert.ok(terminalError);
    assert.equal(isHeadlessModelAccessError(terminalError), false);
    assert.equal(terminalError.source, undefined);
  }
  error = { name: "ProviderAuthError", data: { message: "Reconnect this provider", retryable: false } };
  const legacy = await client.exportTranscript("ses_one");
  assert.equal(isHeadlessModelAccessError(legacy.terminalError), true);
  assert.equal(legacy.terminalError?.message, "Reconnect this provider");
});

for (const engine of ["v1", "v2"] as const) test(`a refused ${engine} prompt reports the same safe model error as a failed turn`, async () => {
  const client = machine(async url => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/status")) return engine === "v2" ? enabled() : Response.json({ enabled: false, chatRouting: false });
    const legacy = "/workspace/one%2Ftwo/opencode/session";
    if (pathname === legacy) return Response.json({ id: "ses_one" });
    if (pathname === native) return Response.json({ data: { id: "ses_one" } });
    if (pathname.endsWith("/model")) return Response.json({});
    assert.equal(pathname, engine === "v2" ? `${native}/ses_one/prompt` : `${legacy}/ses_one/prompt_async`);
    return Response.json({ error: { source: "openwork_gateway", code: "openwork_gateway_sign_in_required",
      message: "private text" } }, { status: 401 });
  });
  await assert.rejects(client.createThread({ title: "Test", model: { providerId: "fixture", modelId: "one" }, prompt: "Hello" }), error => {
    assert.ok(error instanceof HeadlessThreadError);
    assert.equal(isHeadlessModelAccessError(error), true);
    assert.equal(error.code, "openwork_gateway_sign_in_required");
    assert.equal(error.status, 401);
    assert.equal(error.retryable, false);
    assert.equal(error.message, "Sign in again in AI Providers, or change model.");
    assert.doesNotMatch(JSON.stringify(error), /private/);
    return true;
  });
});

test("Cloud list follows the Web engine flag and returns root titles, never engine metadata", async () => {
  const seen: URL[] = [];
  const client = machine(async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    const u = new URL(url);
    seen.push(u);
    if (u.pathname.endsWith("/status")) return enabled();
    assert.equal(u.pathname, native);
    return Response.json({ data: [
      { id: "ses_1", title: "  Review  ", metadata: { private: true }, location: { directory: "/work" } },
      { id: "ses_2", parentID: "ses_1" }, { id: "ses_3", time: { archived: 1000 } }, { id: "ses_4", title: "" },
    ], cursor: { next: "opaque+/=cursor" } });
  });
  const listed = await client.listRootThreads();
  assert.deepEqual(listed, { chats: [{ sessionId: "ses_1", title: "Review" }, { sessionId: "ses_4", title: "Untitled chat" }], nextCursor: "opaque+/=cursor" });
  assert.deepEqual(Object.fromEntries(seen[1]!.searchParams), { limit: "30", parentID: "null", archived: "false" });
  await client.listRootThreads({ cursor: listed.nextCursor! });
  assert.deepEqual(Object.fromEntries(seen[2]!.searchParams), { limit: "30", cursor: listed.nextCursor });
  assert.equal(seen.length, 3);
});

for (const status of [404, 200]) test(`V1 routing (${status}) cannot list or create a second, unkeyed chat`, async () => {
  let requests = 0;
  const client = machine(async () => {
    requests++;
    return Response.json({ enabled: true, chatRouting: false }, { status });
  });
  await assert.rejects(client.listRootThreads(), { code: "engine_not_supported" });
  await assert.rejects(client.createThread({ id: "ses_keep", title: "Keep" }), { code: "invalid_payload" });
  assert.equal(requests, 1);
});

test("a malformed response is not an empty Cloud computer", async () => {
  const client = machine(async url => url.endsWith("/status") ? enabled() : Response.json({ data: [{ id: "../bad" }] }));
  await assert.rejects(client.listRootThreads(), { code: "invalid_response" });
});

test("retrying a lost create receipt uses the original native session ID and sends no prompt", async () => {
  const posts: string[] = [];
  const client = machine(async (url, init) => {
    if (url.endsWith("/status")) return enabled();
    if (url.endsWith("/default-model")) return Response.json({ model: { providerID: "fixture", modelID: "model" } });
    assert.equal(new URL(url).pathname, native);
    assert.equal(init?.method, "POST");
    posts.push(init.body!);
    if (posts.length === 1) throw new Error("Lost response");
    return Response.json({ data: { id: "ses_keep", title: "Keep" } });
  });
  const intent = { title: "Keep", id: "ses_keep" };
  await assert.rejects(client.createThread(intent));
  const result = await client.createThread(intent);
  assert.equal(result.started, false);
  assert.equal(result.id, intent.id);
  assert.equal(posts.length, 2);
  assert.equal(posts[0], posts[1]);
  assert.equal(JSON.parse(posts[0]!).id, intent.id);
});
