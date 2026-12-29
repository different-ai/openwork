import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { guestFrame } from "./frame.ts";

const page = { name: "Review", rows: [], creatable: [["data", "notes"]] };
const cursor = "a".repeat(64);
const edit = () => ({
  type: "change", request: crypto.randomUUID(),
  change: { op: "create", path: ["data", "notes"], data: { text: "One note" } },
});

function mount(t, save) {
  const host = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const parent = globalThis.window;
  globalThis.window = host;
  const frame = Object.assign(new EventTarget(), { contentWindow: {} });
  const shown = [];
  const failed = Promise.withResolvers();
  const bridge = guestFrame("document.title='Review'", save, id => shown.push(id), () => failed.resolve());
  const detach = bridge.attach(frame);
  bridge.update(page, cursor);
  const nonce = bridge.srcDoc.match(/<script nonce="([^"]+)"/)[1];
  const clients = [];
  t.after(() => {
    detach();
    for (const channel of clients) {
      channel.port1.close();
      channel.port2.close();
    }
    if (parent === undefined) delete globalThis.window;
    else globalThis.window = parent;
  });
  function connect(options = {}) {
    const channel = new MessageChannel();
    clients.push(channel);
    host.dispatchEvent(Object.assign(new Event("message"), {
      data: { type: "openwork-guest", nonce }, ports: [channel.port1],
      origin: "null", source: frame.contentWindow, ...options,
    }));
    return channel.port2;
  }
  return { connect, shown, failed: failed.promise, frame, detach, bridge };
}

test("only the correct guest window and challenge receive the filtered page and can submit once", { timeout: 4000 }, async t => {
  const writes = [];
  const { connect, shown, failed, bridge } = mount(t, async change => { writes.push(change); return null; });
  const untrusted = [connect({ source: {} }), connect({ origin: "https://example.test" }),
    connect({ data: { type: "openwork-guest", nonce: crypto.randomUUID() } })];
  const client = connect();
  untrusted.push(connect());
  const unexpected = [];
  for (const other of untrusted) {
    other.on("message", data => unexpected.push(data));
    other.postMessage(edit());
  }
  assert.deepEqual((await once(client, "message"))[0], { type: "page", page, cursor });
  client.postMessage({ type: "rendered", cursor: "wrong" });
  client.postMessage(edit());
  assert.match((await once(client, "message"))[0].error, /latest version/);
  assert.deepEqual(shown, []);
  client.postMessage({ type: "rendered", cursor });
  const operation = edit();
  client.postMessage(operation);
  assert.deepEqual((await once(client, "message"))[0], { type: "result", request: operation.request, error: null });
  assert.deepEqual(shown, [cursor]);
  bridge.update(page, cursor);
  client.postMessage(operation);
  await failed;
  assert.deepEqual(writes, [operation.change]);
  assert.deepEqual(unexpected, []);
});

test("guest navigation closes the channel and aborts an outstanding edit", { timeout: 4000 }, async t => {
  const started = Promise.withResolvers();
  const { connect, frame, failed } = mount(t, async (_, signal) => {
    started.resolve(signal);
    await once(signal, "abort");
    return null;
  });
  frame.dispatchEvent(new Event("load"));
  const client = connect();
  await once(client, "message");
  client.postMessage({ type: "rendered", cursor });
  client.postMessage(edit());
  const signal = await started.promise;
  frame.dispatchEvent(new Event("load"));
  await failed;
  assert.equal(signal.aborted, true);
});
