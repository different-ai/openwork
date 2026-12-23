import assert from "node:assert/strict";
import { test } from "node:test";
import { transferResponseBody } from "../src/server-fetch.js";

test("a session response stays readable across the ownership wait and CORS wrapping", async () => {
  const upstream = Response.json({ id: "ses_example" });
  const sanitized = new Response(transferResponseBody(upstream));
  assert.equal(upstream.body?.locked, true);

  await new Promise<void>(resolve => setImmediate(resolve));
  const outgoing = new Response(transferResponseBody(sanitized));
  assert.equal(sanitized.body?.locked, true);
  assert.deepEqual(await outgoing.json(), { id: "ses_example" });
});

test("rejecting a session read cancels the original stream through the proxy", async () => {
  const stopped = Promise.withResolvers<void>();
  const upstream = new Response(new ReadableStream<Uint8Array>({
    cancel() { stopped.resolve(); },
  }));
  const sanitized = new Response(transferResponseBody(upstream));
  await sanitized.body?.cancel();
  await stopped.promise;
});

test("a bodyless proxy response stays bodyless", () => {
  assert.equal(transferResponseBody(new Response(null, { status: 204 })), null);
});
