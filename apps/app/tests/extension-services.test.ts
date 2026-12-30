import { expect, test } from "bun:test";
import { CHANNEL_FRAME_TYPE, CHANNEL_FRAME_LIMIT, type ExtensionPin, type OpenChannel } from "@openwork/types/extensions";
import { frameReader, servicePeers } from "../src/react-app/kernel/modules/extension-services";

function frames(...chunks: number[][]) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  }), { headers: { "content-type": CHANNEL_FRAME_TYPE } });
}

test("a record can span chunks and a chunk can contain multiple records", async () => {
  const signal = new AbortController().signal;
  const view = frameReader(frames([0, 0], [0, 2, 9], [6, 0, 0, 0, 1, 31, 0], [0, 0, 0]), signal);
  expect((await view.next()).value).toEqual(Uint8Array.of(9, 6));
  expect((await view.next()).value).toEqual(Uint8Array.of(31));
  expect((await view.next()).done).toBe(true);
  const large = new Uint8Array(4);
  new DataView(large.buffer).setUint32(0, CHANNEL_FRAME_LIMIT + 1);
  for (const malformed of [frames([0, 0]), frames([0, 0, 0, 2, 4]), frames([...large]), new Response("false")]) {
    await expect(frameReader(malformed, signal).next()).rejects.toThrow("interrupted");
  }
});

function fixture(control = true) {
  const scope = new AbortController();
  const pin: ExtensionPin = { id: "lab", revision: 2, digest: "a".repeat(64), version: "1.1.0", name: "Lab", client: false, actions: [] };
  const operations: string[] = [];
  const id = crypto.randomUUID();
  let available = true, reads = 0;
  const peers = servicePeers({
    memberId: "pilot", permissions: ["service.lab.title", "channel.lab.tab.watch", ...(control ? ["channel.lab.tab.control"] : [])],
    resolve: key => available && key === pin.id ? pin : undefined,
    signal: scope.signal,
    async frames(query) {
      expect(query.get("id")).toBe(id);
      expect(query.get("revision")).toBe("2");
      return frames([0, 0, 0, 1, ++reads, 0, 0, 0, 0]);
    },
    async send(body, signal, path) {
      signal.throwIfAborted();
      const { memberId, provider, operation, name } = JSON.parse(body);
      expect(memberId).toBe("pilot");
      expect(provider).toEqual({ id: pin.id, digest: pin.digest, revision: pin.revision });
      if (path === "/service") return Response.json({ result: name });
      operations.push(operation.op);
      if (operation.op === "open") return Response.json({ id });
      if (operation.op === "send") return new Response(null, { status: 502 });
      return Response.json({ ok: true });
    },
  });
  return { open: peers["openwork:channels"].openChannel as OpenChannel, service: peers["openwork:service/lab"],
    operations, scope, withdraw() { available = false; } };
}

test("a viewer cannot claim control, cross pins or silently resume after withdrawal", async () => {
  const { open, service, operations, withdraw } = fixture(false);
  expect(Object.keys(service)).toEqual(["title"]);
  expect(await (service.title as (input: object) => Promise<string>)({})).toBe("title");
  await expect(open("lab.tab", { mode: "control" })).rejects.toThrow();
  await expect(open("lab.other")).rejects.toThrow();
  const view = await open("lab.tab");
  await expect(view.send({ key: "x" })).rejects.toThrow();
  expect(await view.next()).toEqual(Uint8Array.of(1));
  expect(await view.next()).toEqual(Uint8Array.of(2));
  withdraw();
  await expect(view.next()).rejects.toThrow();
  expect(view.signal.aborted).toBe(true);
  expect(operations).toEqual(["open"]);
});

test("an uncertain input cancels the lease before queued input can run", async () => {
  const { open, operations } = fixture();
  const view = await open("lab.tab", { mode: "control" });
  const result = await Promise.allSettled([view.send({ key: "a" }), view.send({ key: "b" })]);
  expect(result.map(item => item.status)).toEqual(["rejected", "rejected"]);
  expect(view.signal.aborted).toBe(true);
  expect(operations).toEqual(["open", "send", "close"]);
});

test("switching accounts cancels outstanding authority without using the new session", async () => {
  const { open, operations, scope } = fixture();
  const view = await open("lab.tab", { mode: "control" });
  scope.abort();
  expect(view.signal.aborted).toBe(true);
  await expect(view.send({ key: "x" })).rejects.toThrow();
  await expect(view.next()).rejects.toThrow();
  expect(operations).toEqual(["open"]);
});
