import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { createDesktopStreamFetch, DESKTOP_STREAM_LIMIT } from "./stream-http-fetch.mjs";

const url = "https://den.example.test/v1/cloud/chats/engine/opencode2/api/event";
const options = { method: "GET", headers: { accept: "text/event-stream", authorization: "Bearer fixture", "x-openwork-org-id": "org-fixture" } };

function open(t, fetchStream, owner, target = url, init = options) {
  const { port1, port2 } = new MessageChannel();
  const port = {
    on: (event, callback) => port2.addEventListener(event, callback),
    removeListener: (event, callback) => port2.removeEventListener(event, callback),
    start: () => port2.start(),
    close: () => port2.close(),
    postMessage: (message) => port2.postMessage(message),
  };
  t.after(() => { port1.close(); port2.close(); });
  const next = async () => (await once(port1, "message"))[0];
  const header = next();
  const opened = fetchStream(owner, port, target, init);
  return { port: port1, opened, header, async pull() {
    const message = next();
    port1.postMessage("pull");
    return message;
  } };
}

test("sends metadata first and forwards only requested body chunks until EOF", { timeout: 2500 }, async (t) => {
  const owner = new EventEmitter();
  let reads = 0;
  const bytes = Uint8Array.of(1, 0, 255);
  const fetchStream = createDesktopStreamFetch(async (target, init) => {
    assert.equal(target, url);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.get("authorization"), "Bearer fixture");
    assert.equal(init.headers.get("x-openwork-org-id"), "org-fixture");
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    const body = new ReadableStream({ pull(controller) {
      if (++reads === 3) controller.close();
      else controller.enqueue(bytes);
    } }, { highWaterMark: 0 });
    return new Response(body, { status: 200, statusText: "OK", headers: { "content-type": "text/event-stream" } });
  });
  const stream = open(t, fetchStream, owner);
  assert.deepEqual(await stream.header, {
    type: "headers", status: 200, statusText: "OK", headers: [["content-type", "text/event-stream"]], hasBody: true,
  });
  assert.equal(reads, 0);
  assert.deepEqual(await stream.pull(), { type: "chunk", bytes });
  assert.equal(reads, 1);
  assert.deepEqual(await stream.pull(), { type: "chunk", bytes });
  assert.deepEqual(await stream.pull(), { type: "end" });
  assert.equal(reads, 3);
  assert.equal(owner.listenerCount("destroyed"), 0);
  assert.equal(owner.listenerCount("did-start-navigation"), 0);
});

test("closing a port before headers and renderer navigation or loss during reads abort upstream", { timeout: 2500 }, async (t) => {
  const owner = new EventEmitter();
  const waiting = createDesktopStreamFetch((_target, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const early = open(t, waiting, owner);
  early.port.close();
  await early.opened;
  assert.equal(owner.listenerCount("destroyed"), 0);
  for (const lifecycle of ["did-start-navigation", "render-process-gone", "destroyed"]) {
    const read = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const fetchStream = createDesktopStreamFetch(async (_target, { signal }) => new Response(new ReadableStream({
      pull() { read.resolve(signal); },
      cancel() { cancelled.resolve(); },
    }, { highWaterMark: 0 })));
    const stream = open(t, fetchStream, owner);
    assert.equal((await stream.header).type, "headers");
    stream.port.postMessage("pull");
    const signal = await read.promise;
    owner.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    assert.equal(signal.aborted, false);
    owner.emit(lifecycle, { isMainFrame: true, isSameDocument: false });
    await cancelled.promise;
    assert.equal(signal.aborted, true);
    assert.equal(owner.listenerCount("did-start-navigation"), 0);
  }
});

test("caps pending or open streams per window and frees a slot on cancellation", { timeout: 2500 }, async (t) => {
  const owner = new EventEmitter();
  let started = 0;
  const firstAborted = Promise.withResolvers();
  const fetchStream = createDesktopStreamFetch(async (_target, { signal }) => {
    if (++started === 1) signal.addEventListener("abort", firstAborted.resolve, { once: true });
    return new Response(new ReadableStream({}));
  });
  const streams = Array.from({ length: DESKTOP_STREAM_LIMIT }, () => open(t, fetchStream, owner));
  assert.equal(owner.listenerCount("did-start-navigation"), 1);
  assert.deepEqual((await open(t, fetchStream, owner).header).type, "error");
  assert.equal(started, DESKTOP_STREAM_LIMIT);
  assert.equal((await open(t, fetchStream, new EventEmitter()).header).type, "headers");
  await Promise.all(streams.map(stream => stream.header));
  const [first] = streams;
  first.port.close();
  await firstAborted.promise;
  assert.equal((await open(t, fetchStream, owner).header).type, "headers");
  assert.equal(started, DESKTOP_STREAM_LIMIT + 2);
});

test("denies non-HTTP URLs, credentialed URLs, other methods, missing SSE accept and redirects", { timeout: 2500 }, async (t) => {
  const owner = new EventEmitter();
  let started = 0;
  const fetchStream = createDesktopStreamFetch(async (_target, init) => {
    started += 1;
    assert.equal(init.redirect, "error");
    return Response.redirect("https://foreign.example.test");
  });
  for (const [target, init] of [
    ["file:///fixture", options], ["https://test:fixture@example.test", options],
    [url, { ...options, method: "POST" }], [url, { ...options, body: "fixture" }], [url, { headers: { accept: "application/json" } }],
  ]) {
    assert.equal((await open(t, fetchStream, owner, target, init).header).type, "error");
  }
  assert.equal(started, 0);
  assert.match((await open(t, fetchStream, owner).header).message, /redirects are not allowed/);
  assert.equal(started, 1);
  assert.equal(owner.listenerCount("destroyed"), 0);
});

test("returns HTTP errors, null bodies, and reports errors that interrupt a response", { timeout: 2500 }, async (t) => {
  const owner = new EventEmitter();
  const fetchStream = createDesktopStreamFetch(async () => new Response(new ReadableStream({
    pull(controller) { controller.error(new Error("fixture connection failure")); },
  }, { highWaterMark: 0 }), { status: 503 }));
  const stream = open(t, fetchStream, owner);
  assert.equal((await stream.header).status, 503);
  assert.equal((await stream.pull()).type, "error");
  const empty = open(t, createDesktopStreamFetch(async () => new Response(null, { status: 204 })), owner);
  assert.deepEqual(await empty.header, { type: "headers", status: 204, statusText: "", hasBody: false, headers: [] });
});

test("binary streaming is GET-only and restricted to a pinned extension frame path", async t => {
  const owner = new EventEmitter();
  const media = "application/vnd.openwork.frames";
  const stream = createDesktopStreamFetch(async () => new Response(Uint8Array.of(0, 255, 1), { headers: { "content-type": media } }));
  const endpoint = "https://den.example.test/api/den/v1/org/extensions/viewer/1/" + "a".repeat(64) + "/frames?channel=tab";
  const init = { method: "GET", headers: { accept: media } };
  for (const [target, options] of [
    [url, init], [endpoint.replace("frames", "call"), init], [endpoint, { ...init, method: "POST" }],
    [endpoint, { ...init, body: "data" }], [endpoint.replace("/1/", "/0/"), init],
  ]) assert.equal((await open(t, stream, owner, target, options).header).type, "error");
  const view = open(t, stream, owner, endpoint, init);
  assert.equal((await view.header).type, "headers");
  assert.deepEqual((await view.pull()).bytes, Uint8Array.of(0, 255, 1));
  assert.equal((await view.pull()).type, "end");
});
