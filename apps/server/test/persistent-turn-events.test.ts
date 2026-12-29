import assert from "node:assert/strict";
import { test } from "node:test";
import { createPersistentTurn } from "@openwork/agent-rules/plugins/persistent-turn";

const start = Date.UTC(2026, 11, 7, 14);
const now = () => start;
const model = "gpt-6.3-astra";
const signal = new AbortController().signal;
const first = { model, stream: true, input: "Inspect my schedule." };
const cut = { type: "reasoning_deadline", deadline: "2026-12-08T11:30:00Z", reason: "activated" };
const reasoning = { type: "reasoning", id: "opaque", encrypted_content: "opaque_value" };
const call = { type: "function_call", call_id: "call_1", name: "inspect", arguments: "{}" };
const result = { type: "function_call_output", call_id: "call_1", output: "verified" };
const headers = { "Content-Type": "text/event-stream; charset=utf-8", "x-request-id": "trace" };
const response = { id: "resp_1", model, status: "completed", output: [cut, reasoning, call] };
const created = { type: "response.created", response: { id: response.id, model, status: "in_progress" } };
const complete = { type: "response.completed", response };
const frame = (item: unknown) => "data: " + JSON.stringify(item) + "\n\n";

function stream(text: string, width = 1) {
  const bytes = new TextEncoder().encode(text);
  let cursor = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cursor >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(cursor, cursor + width));
      cursor += width;
    },
  }), { headers });
}

function live(contentType = "text/event-stream") {
  let cancelled = 0;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(contentType === "application/json" ? "{" : ": pending\n\n"));
    },
    cancel() { cancelled++; },
  }), { headers: { "content-type": contentType } });
  return { response, cancellations: () => cancelled };
}

test("the SSE proxy preserves every byte, including CRLF, multibyte text and split data lines", async () => {
  const frames = [
    ": keepalive\n\n", frame(created), "event: response.output_text.delta\n",
    'data: {"type":"response.output_text.delta",\ndata: "delta":"🌿 café"}\n\n',
    ...response.output.map((item, output_index) => frame({ type: "response.output_item.done", output_index, item })),
    frame(complete), "data: [DONE]\n\n",
  ].join("");
  for (const newline of ["\n", "\r\n", "\r"]) {
    const text = frames.replaceAll("\n", newline);
    const turn = createPersistentTurn({ now });
    turn.prepare(first, signal);
    const received = await turn.observe(stream(text), signal);
    assert.equal(received.headers.get("x-request-id"), "trace");
    assert.equal(await received.text(), text);
    assert.deepEqual(turn.status(), { state: "waiting", deadline: Date.parse(cut.deadline) });
    const next = turn.prepare({ model, input: [result] }, signal);
    assert.deepEqual(next.input, [{ role: "user", content: first.input }, ...response.output, result]);
    turn.dispose();
  }
});

test("without terminal output, finalized items replay in output-index order", async () => {
  const turn = createPersistentTurn({ now });
  turn.prepare(first, signal);
  const text = [
    frame(created),
    ...response.output.map((item, output_index) => frame({ type: "response.output_item.done", output_index, item })).reverse(),
    frame({ type: "response.completed", response: { status: "completed" } }).trimEnd(),
  ].join("");
  const received = await turn.observe(stream(text, 7), signal);
  assert.equal(await received.text(), text);
  assert.deepEqual(turn.prepare({ model, input: [result] }, signal).input,
    [{ role: "user", content: first.input }, ...response.output, result]);
  turn.dispose();
});

test("incomplete and failed frames reach the caller and permanently close the turn", async () => {
  for (const [event, state] of [
    [{ type: "response.incomplete", response: { incomplete_details: { reason: "reasoning_deadline_exceeded" } } }, "expired"],
    [{ type: "response.failed", response: { error: { code: "quota" } } }, "failed"],
    [{ type: "error", error: { code: "backend_down" } }, "failed"],
  ]) {
    const turn = createPersistentTurn({ now });
    turn.prepare(first, signal);
    const text = frame(created) + frame(event) + "data: [DONE]\n\n";
    const received = await turn.observe(stream(text, 3), signal);
    assert.equal(await received.text(), text);
    assert.equal(turn.status().state, state);
    assert.throws(() => turn.prepare(first, signal));
  }
});

test("truncated, duplicated, changed and ambiguous stream events cannot authorize the next step", async () => {
  const item = frame({ type: "response.output_item.done", output_index: 0, item: cut });
  for (const text of [
    frame(created), frame(created) + "data: [DONE]\n\n", frame(complete) + frame(complete),
    frame(created) + frame({ ...complete, response: { ...response, id: "resp_other" } }),
    frame({ ...created, response: { model: "another" } }) + frame(complete),
    item + item + frame(complete), item + frame({ ...complete, response: { ...response, output: [] } }),
    frame({ type: "response.incomplete", response }), "data: malformed\n\n",
  ]) {
    const turn = createPersistentTurn({ now });
    turn.prepare(first, signal);
    const received = await turn.observe(stream(text, 13), signal);
    await assert.rejects(received.text());
    assert.equal(turn.status().state, "failed");
    assert.throws(() => turn.prepare(first, signal));
  }
});

test("a terminal event cannot replace a streamed tool call, phase, timing or encrypted reasoning", async () => {
  const item = (index: number, value: unknown) => ({ type: "response.output_item.done", output_index: index, item: value });
  for (const before of [
    item(0, { ...cut, deadline: "2026-12-08T11:31:00Z" }),
    item(1, { ...reasoning, encrypted_content: "different" }),
    item(2, { ...call, arguments: '{"scope":"other"}' }),
    item(2, { ...call, name: "another" }),
    { ...item(2, { ...call, call_id: "other" }), type: "response.output_item.added" },
    { type: "response.function_call_arguments.done", arguments: '{"scope":"other"}', output_index: 2 },
    item(3, { type: "message", role: "assistant", phase: "commentary", content: [] }),
  ]) {
    const turn = createPersistentTurn({ now });
    turn.prepare(first, signal);
    const output = [...response.output, { type: "message", role: "assistant", phase: "final_answer", content: [] }];
    const text = frame(before) + frame({ ...complete, response: { ...response, output } });
    const observed = await turn.observe(stream(text, 17), signal);
    await assert.rejects(observed.text());
    assert.equal(turn.status().state, "failed");
    assert.throws(() => turn.prepare({ model, input: [result] }, signal));
  }
});

test("aborting an active JSON read or SSE reader cancels upstream and discards the turn", async () => {
  for (const source of ["lifetime", "prepare", "observe", "dispose"]) {
    for (const mediaType of ["text/event-stream", "application/json"]) {
      const lifetime = new AbortController();
      const outgoing = new AbortController();
      const incoming = new AbortController();
      const turn = createPersistentTurn({ signal: lifetime.signal, now });
      const slow = live(mediaType);
      turn.prepare(first, outgoing.signal);
      const response = turn.observe(slow.response, incoming.signal);
      const read = response.then(body => body.text());
      await Promise.resolve();
      if (source === "lifetime") lifetime.abort();
      if (source === "prepare") outgoing.abort();
      if (source === "observe") incoming.abort();
      if (source === "dispose") turn.dispose();
      await assert.rejects(read, { name: "AbortError" });
      assert.equal(slow.cancellations(), 1);
      assert.equal(turn.status().state, "cancelled");
      assert.throws(() => turn.prepare(first, signal), { name: "AbortError" });
      turn.dispose();
      assert.equal(slow.cancellations(), 1);
    }
  }
});

test("the client can read as data arrives and cancel without a terminal frame", async () => {
  const turn = createPersistentTurn({ now });
  turn.prepare(first, signal);
  const slow = live();
  const streaming = await turn.observe(slow.response, signal);
  const reader = streaming.body?.getReader();
  assert.ok(reader);
  assert.equal(new TextDecoder().decode((await reader.read()).value), ": pending\n\n");
  const other = live();
  await assert.rejects(turn.observe(other.response, signal));
  assert.equal(other.cancellations(), 1);
  assert.equal(turn.status().state, "active");
  await reader.cancel();
  assert.equal(slow.cancellations(), 1);
  assert.equal(turn.status().state, "cancelled");
});

test("an expired request signal stops before invocation and a revoked lifetime stops between requests", async () => {
  const aborted = AbortSignal.abort();
  const closed = createPersistentTurn({ now, signal: aborted });
  assert.throws(() => closed.prepare(first, signal), { name: "AbortError" });
  const turn = createPersistentTurn({ now });
  assert.throws(() => turn.prepare(first, aborted), { name: "AbortError" });
  const interrupted = createPersistentTurn({ now });
  interrupted.prepare(first, signal);
  const slow = live();
  await assert.rejects(interrupted.observe(slow.response, aborted), { name: "AbortError" });
  assert.equal(slow.cancellations(), 1);
  const lifecycle = new AbortController();
  const usable = createPersistentTurn({ now, signal: lifecycle.signal });
  usable.prepare(first, signal);
  await (await usable.observe(stream(frame(complete)), signal)).text();
  assert.equal(usable.status().state, "waiting");
  lifecycle.abort();
  assert.equal(usable.status().state, "cancelled");
  assert.throws(() => usable.prepare({ model, input: [result] }, signal), { name: "AbortError" });
});

test("a repeated tool call cannot reach the downstream engine as another SSE event", async () => {
  const turn = createPersistentTurn({ now });
  turn.prepare(first, signal);
  const added = { type: "response.output_item.added", output_index: 2, item: call };
  const done = { ...added, type: "response.output_item.done" };
  const text = frame(added) + frame(done) + frame(complete);
  assert.equal(await (await turn.observe(stream(text, text.length), signal)).text(), text);
  turn.prepare({ model, input: [result] }, signal);
  const repeated = frame(added);
  const received = await turn.observe(stream(repeated, repeated.length), signal);
  await assert.rejects(received.body?.getReader().read() ?? Promise.resolve());
  assert.equal(turn.status().state, "failed");
});

test("only a verified on-time tool call reaches the engine, even across split frames", async () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const prefix = frame(created) + frame({ type: "response.output_text.delta", delta: "Checking…" });
  const item = (type: string) => frame({ type, output_index: 2, item: call });
  const calls = item("response.output_item.added") +
    frame({ type: "response.function_call_arguments.delta", output_index: 2, delta: "{}" }) +
    frame({ type: "response.function_call_arguments.done", output_index: 2, arguments: "{}" }) +
    item("response.output_item.done");
  for (const outcome of ["valid", "expired", "failed", "cancelled", "inconsistent", "truncated"]) {
    let time = start;
    const turn = createPersistentTurn({ now: () => time });
    turn.prepare(first, signal);
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const incoming = new ReadableStream<Uint8Array>({ start(controller) { source = controller } });
    const received = await turn.observe(new Response(incoming, { headers }), signal);
    const reader = received.body!.getReader();
    source.enqueue(encoder.encode(prefix + calls.slice(0, 16)));
    assert.equal(decoder.decode((await reader.read()).value), prefix);
    const pending = reader.read();
    for (const byte of encoder.encode(calls.slice(16))) source.enqueue(Uint8Array.of(byte));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(source.desiredSize, 1, "the proxy consumed every call frame while the terminal frame is withheld");
    assert.equal(turn.status().state, "active");
    if (outcome === "expired") time = Date.parse(cut.deadline);
    if (outcome === "cancelled") turn.dispose();
    else {
      if (outcome === "failed") source.enqueue(encoder.encode(frame({ type: "response.failed", response: { status: "failed" } })));
      else if (outcome === "inconsistent") source.enqueue(encoder.encode(frame({ ...complete, response: { ...response, output: [cut] } })));
      else if (outcome !== "truncated") source.enqueue(encoder.encode(frame(complete)));
      source.close();
    }
    if (outcome === "valid") {
      assert.equal(decoder.decode((await pending).value), calls + frame(complete));
      assert.equal((await reader.read()).done, true);
      assert.equal(turn.status().state, "waiting");
      turn.dispose();
    } else {
      const reason = outcome === "expired" ? /deadline exceeded/ : outcome === "cancelled" ? /cancelled/ : /Invalid Persistent response/;
      await assert.rejects(pending, reason);
      assert.equal(turn.status().state, outcome === "expired" || outcome === "cancelled" ? outcome : "failed");
    }
  }
});

test("a withheld tool call is discarded if the SSE trailer exceeds its byte limit", async () => {
  const turn = createPersistentTurn({ now });
  turn.prepare(first, signal);
  const text = frame({ type: "response.output_item.done", output_index: 2, item: call }) +
    frame(complete) + ":" + "é".repeat(32_768) + "\n\n";
  const received = await turn.observe(stream(text, 4096), signal);
  await assert.rejects(received.body!.getReader().read(), /Invalid Persistent response/);
  assert.equal(turn.status().state, "failed");
});

test("an admitted SSE step can still stream a late final answer with no client call", async () => {
  let time = start;
  const turn = createPersistentTurn({ now: () => time });
  turn.prepare(first, signal);
  time += 86_400_001;
  const answer = { type: "message", role: "assistant", phase: "final_answer", content: [] };
  const text = frame(created) + frame({ type: "response.output_text.delta", delta: "Done." }) +
    frame({ ...complete, response: { ...response, output: [cut, answer] } });
  assert.equal(await (await turn.observe(stream(text, 2), signal)).text(), text);
  assert.equal(turn.status().state, "complete");
});
