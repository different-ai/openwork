import assert from "node:assert/strict";
import test from "node:test";
import { createHeadlessThreadClient, type HeadlessFetch } from "../src/index.js";

function machine(fetch: HeadlessFetch) {
  return createHeadlessThreadClient({ baseUrl: "https://worker.invalid", workspaceId: "one/two", token: "fixture", fetch });
}
const native = "/workspace/one%2Ftwo/opencode2/api/session";
const enabled = () => Response.json({ enabled: true, chatRouting: true });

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
