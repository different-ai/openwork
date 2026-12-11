import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { askWithoutWaiting } from "../src/opencode-v2-background-questions.ts";
import { createV2ContextBridge } from "../src/opencode-v2-context-bridge.ts";

const questions = [{ header: "Format", question: "Which format?" }];
const directory = "/work/project A";
const sessionId = "ses_test";
const auth = `Basic ${Buffer.from("test:password").toString("base64")}`;
const answer = (id: string) => ({ id: `msg_${id.slice("frm_".length)}`, text: "Answer to your question “Which format?”: CSV", delivery: "steer" });
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fakeEngine(options: { createGate?: Promise<void>; createFailures?: number; promptFailures?: number; deleteStatus?: number } = {}) {
  const creates: { id: string }[] = [];
  const deletions: string[] = [];
  const prompts: unknown[] = [];
  const creating = Promise.withResolvers<void>();
  const prompting = Promise.withResolvers<void>();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const formPath = `/api/session/${sessionId}/form`;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("authorization") !== auth || url.searchParams.get("location[directory]") !== directory) {
      return new Response(null, { status: 401 });
    }
    if (request.method === "GET" && url.pathname === "/api/event") {
      let current: ReadableStreamDefaultController<Uint8Array>;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          current = controller;
          streams.add(controller);
          controller.enqueue(encoder.encode(": connected\n\n"));
        },
        cancel() { streams.delete(current); },
      }), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (request.method === "POST" && url.pathname === formPath) {
      const created: { id: string } = await request.json();
      creates.push(created);
      const fails = creates.length <= (options.createFailures ?? 0);
      creating.resolve();
      await options.createGate;
      return fails ? new Response(null, { status: 503 }) : Response.json({ data: { id: created.id } });
    }
    if (request.method === "DELETE" && url.pathname.startsWith(`${formPath}/`)) {
      deletions.push(url.pathname.slice(formPath.length + 1));
      return new Response(null, { status: options.deleteStatus ?? 204 });
    }
    if (request.method === "POST" && url.pathname === `/api/session/${sessionId}/prompt`) {
      prompts.push(await request.json());
      prompting.resolve();
      return new Response(null, { status: prompts.length <= (options.promptFailures ?? 0) ? 503 : 202 });
    }
    return new Response(null, { status: 404 });
  } });
  cleanups.push(() => server.stop(true));
  return {
    connection: { url: server.url.href, username: "test", password: "password" },
    creates, deletions, prompts, creating: creating.promise, prompting: prompting.promise,
    send(event: unknown) {
      for (const controller of streams) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    end() {
      for (const controller of streams) controller.close();
      streams.clear();
    },
  };
}

function ask(engine: ReturnType<typeof fakeEngine>, options: { lifetime?: AbortSignal; expiry?: AbortSignal } = {}) {
  const lifetime = new AbortController();
  cleanups.push(() => lifetime.abort());
  return askWithoutWaiting(engine.connection, { directory, sessionId, questions }, new AbortController().signal, options.lifetime ?? lifetime.signal, options.expiry);
}

const reply = (id: string) => ({ type: "form.replied", data: { id, answer: { q0: "CSV" } } });

describe("background questions", () => {
  test("returns immediately and steers a reply even after the session goes idle", async () => {
    const engine = fakeEngine();
    const asked = await ask(engine);
    expect(engine.creates).toEqual([{
      id: asked.id, title: "Format", metadata: { kind: "question", background: true },
      fields: [{ key: "q0", type: "string", title: "Format", description: "Which format?", options: [], custom: true }],
    }]);
    engine.send({ type: "session.idle", data: { sessionID: sessionId } });
    engine.send({ type: "session.deleted", data: { sessionID: "ses_other" } });
    engine.send(reply("form_other"));
    engine.send(reply(asked.id));
    await asked.settled;
    expect(engine.prompts).toEqual([answer(asked.id)]);
    expect(engine.deletions).toEqual([]);
  });

  test("an already cancelled form needs neither steering nor a DELETE", async () => {
    const engine = fakeEngine();
    const asked = await ask(engine);
    engine.send({ type: "form.cancelled", data: { id: asked.id } });
    await asked.settled;
    expect(engine.prompts).toEqual([]);
    expect(engine.deletions).toEqual([]);
  });

  test("the event stream ending cancels the form once", async () => {
    const engine = fakeEngine();
    const asked = await ask(engine);
    engine.end();
    await asked.settled;
    expect(engine.deletions).toEqual([asked.id]);
    expect(engine.prompts).toEqual([]);
  });

  test("bridge lifetime abort cancels the form once", async () => {
    const engine = fakeEngine();
    const lifetime = new AbortController();
    const asked = await ask(engine, { lifetime: lifetime.signal });
    lifetime.abort();
    await asked.settled;
    expect(engine.deletions).toEqual([asked.id]);
    expect(engine.prompts).toEqual([]);
  });

  test("lifetime abort during creation still cancels the form after reading its ID", async () => {
    const gate = Promise.withResolvers<void>();
    const engine = fakeEngine({ createGate: gate.promise });
    const lifetime = new AbortController();
    const asking = ask(engine, { lifetime: lifetime.signal });
    await engine.creating;
    lifetime.abort();
    gate.resolve();
    expect(await asking.then(() => "created", () => "stopped")).toBe("stopped");
    expect(engine.deletions).toEqual([engine.creates[0]?.id]);
  });

  test("a rejected create cancels the generated ID in case the write succeeded", async () => {
    const engine = fakeEngine({ createFailures: 1 });
    await expect(ask(engine)).rejects.toThrow("nothing was asked");
    expect(engine.deletions).toEqual([engine.creates[0]?.id]);
  });

  test("expiry cancels the form once", async () => {
    const engine = fakeEngine();
    const expiry = new AbortController();
    const asked = await ask(engine, { expiry: expiry.signal });
    expiry.abort();
    await asked.settled;
    expect(engine.deletions).toEqual([asked.id]);
    expect(engine.prompts).toEqual([]);
  });

  test.each([404, 409])("session deletion cancels the form and tolerates DELETE %i", async deleteStatus => {
    const warnings = spyOn(console, "warn");
    cleanups.push(() => warnings.mockRestore());
    const engine = fakeEngine({ deleteStatus });
    const asked = await ask(engine);
    engine.send({ type: "session.deleted", data: { sessionID: sessionId } });
    await asked.settled;
    expect(engine.deletions).toEqual([asked.id]);
    expect(engine.prompts).toEqual([]);
    expect(warnings).not.toHaveBeenCalled();
  });

  test("retries a reply that was accepted before expiry but failed delivery twice", async () => {
    const engine = fakeEngine({ promptFailures: 2 });
    const expiry = new AbortController();
    const asked = await ask(engine, { expiry: expiry.signal });
    engine.send(reply(asked.id));
    await engine.prompting;
    expiry.abort();
    await asked.settled;
    expect(engine.prompts).toEqual(Array.from({ length: 3 }, () => answer(asked.id)));
    expect(engine.deletions).toEqual([]);
  });

  test("the bridge shares a session reservation between both tools, even while creating the first form", async () => {
    const gate = Promise.withResolvers<void>();
    const engine = fakeEngine({ createGate: gate.promise });
    const bridge = await createV2ContextBridge(async () => { throw new Error("Unexpected host request"); }, () => engine.connection);
    let closing: Promise<void> | undefined;
    const close = () => closing ??= bridge.close();
    cleanups.push(close, () => gate.resolve());
    const call = async (name: string, input: unknown) => {
      const response = await fetch(bridge.url, {
        method: "POST", headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name, input, sessionId, caller: { directory, messageId: "msg_test", callId: "call_test" } }),
      });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ id?: string; ok: boolean; message: string }>;
    };
    const first = call("ask_without_waiting", { questions });
    await engine.creating;
    const form = { title: "Details", fields: [{ kind: "text", question: "Any notes?" }] };
    expect(await call("ask_form", form)).toMatchObject({ ok: false, message: expect.stringContaining("already waiting") });
    expect(engine.creates).toHaveLength(1);
    gate.resolve();
    const firstId = engine.creates[0]?.id;
    expect(await first).toMatchObject({ ok: true, id: firstId });
    engine.send({ type: "form.cancelled", data: { id: firstId } });
    let next = await call("ask_form", form);
    for (let attempt = 0; !next.ok && attempt < 20; attempt++) {
      await Bun.sleep(10);
      next = await call("ask_form", form);
    }
    expect(engine.creates).toHaveLength(2);
    expect(next).toMatchObject({ ok: true, id: engine.creates[1]?.id });
    await close();
    expect(engine.deletions).toEqual([next.id]);
  });
});
