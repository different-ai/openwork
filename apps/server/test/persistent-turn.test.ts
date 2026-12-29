import assert from "node:assert/strict";
import { test } from "node:test";
import { createPersistentTurn } from "@openwork/agent-rules/plugins/persistent-turn";

const start = Date.UTC(2026, 11, 7, 14);
const now = () => start;
const day = 86_400_000;
const deadline = start + day;
const model = "gpt-6.3-astra";
const signal = new AbortController().signal;
const prompt = { role: "user", content: "Check the proposed schedule." };
const first = { model, input: [prompt] };
const cut = { type: "reasoning_deadline", id: "rd_1", deadline: new Date(deadline).toISOString(), reason: "activated" };
const clock = { type: "clock" };
const tool = { type: "function", name: "inspect", parameters: { type: "object" } };
const call = { type: "function_call", name: tool.name, call_id: "call_1", arguments: "{}" };
const result = { type: "function_call_output", call_id: call.call_id, output: "No conflicts." };
const answer = { type: "message", role: "assistant", phase: "final_answer", content: [] };

function response(output: unknown[], id = "resp_1") {
  return { id, status: "completed", model, output, usage: { total_tokens: 105 } };
}

function active() {
  const turn = createPersistentTurn({ now });
  turn.prepare(first, signal);
  return turn;
}

async function pending() {
  const turn = active();
  await turn.observe(Response.json(response([cut, call])), signal);
  return turn;
}

test("the native request has no effort, one clock, fresh MCP authorization and replayable reasoning", async () => {
  const turn = createPersistentTurn({ now });
  const mcp = { type: "mcp", server_label: "calendar", authorization: "first" };
  const fresh = { ...mcp, authorization: "second" };
  const rules = { summary: "auto", experimental: { persistent: { deadline: "24h" } } };
  const body = {
    ...first, reasoning: { summary: "auto", effort: "high" }, reasoning_effort: "medium",
    reasoningEffort: "low", openworkPersistent: true, instructions: "Verify each conflict.",
    tools: [clock, tool, mcp, clock], store: true, include: ["file_search_call.results", "reasoning.encrypted_content"],
  };
  const before = structuredClone(body);
  const firstSignal = new AbortController();
  assert.deepEqual(turn.status(), { state: "new" });
  const prepared = turn.prepare(body, firstSignal.signal);
  assert.deepEqual(body, before);
  assert.deepEqual(prepared, {
    ...first, reasoning: rules, tools: [tool, mcp, clock], instructions: body.instructions, store: false, include: body.include,
  });
  assert.deepEqual(turn.status(), { state: "active", deadline });
  const items = [
    cut, { type: "reasoning", id: "r1", summary: [], encrypted_content: "ciphertext" },
    { type: "message", role: "assistant", phase: "commentary", content: [] },
    { type: "current_time_reminder", current_time: new Date(start).toISOString() },
    { type: "clock_call", call_id: "wall" }, { type: "clock_call_output", call_id: "wall", output: cut.deadline },
    { type: "web_search_call", id: "web", status: "completed" }, call,
  ];
  const data = response(items);
  const forwarded = await turn.observe(Response.json(data, { headers: { "x-request-id": "upstream" } }), firstSignal.signal);
  assert.deepEqual(await forwarded.json(), data);
  assert.equal(forwarded.headers.get("x-request-id"), "upstream");
  firstSignal.abort();
  assert.deepEqual(turn.status(), { state: "waiting", deadline });
  assert.throws(() => turn.prepare({ ...first, input: [result] }, signal), /MCP/);
  const next = turn.prepare({
    ...body, tools: [tool, fresh], input: [prompt, call, result],
  }, signal);
  assert.deepEqual(next.input, [prompt, ...items, result]);
  assert.deepEqual(next.tools, [tool, fresh, clock]);
  assert.deepEqual(next.reasoning, rules);
  assert.deepEqual(next.include, body.include);
  const final = response([answer], "resp_2");
  const done = await turn.observe(Response.json(final), signal);
  assert.deepEqual(await done.json(), final);
  assert.deepEqual(turn.status(), { state: "complete", deadline });
  assert.throws(() => turn.prepare(first, signal), /closed/);
  turn.dispose();
  assert.equal(turn.status().state, "complete");
});

test("the first request pins reasoning and tool definitions without carrying MCP credentials forward", async () => {
  const turn = createPersistentTurn({ now });
  const mcp = { type: "mcp", server_label: "calendar", server_url: "https://example.test/mcp",
    authorization: "first", headers: { "X-Project": "old" } };
  const request = { ...first, reasoning: { summary: "auto" }, tools: [tool, mcp] };
  turn.prepare(request, signal);
  await turn.observe(Response.json(response([cut, call])), signal);
  for (const drift of [
    { reasoning: { summary: "detailed" } }, { tools: [mcp] }, { tools: [mcp, tool] },
    { tools: [{ ...tool, name: "write" }, mcp] }, { tools: [tool, mcp, { type: "web_search" }] },
    { tools: [{ ...tool, parameters: { type: "string" } }, mcp] },
    { tools: [tool, { ...mcp, authorization: undefined }] },
    { tools: [tool, { ...mcp, server_url: "https://other.test/mcp" }] },
    { tools: [tool, { ...mcp, headers: {} }] },
  ]) assert.throws(() => turn.prepare({ ...request, ...drift, input: [result] }, signal), /changed/);
  const fresh = { ...mcp, authorization: "second", headers: { "X-Project": "new" } };
  const reordered = { parameters: tool.parameters, name: tool.name, type: tool.type };
  const next = turn.prepare({ ...request, tools: [reordered, fresh], input: [result] }, signal);
  assert.deepEqual(next.tools, [tool, fresh, clock]);
  assert.deepEqual(next.input, [prompt, cut, call, result]);
  turn.dispose();
});

test("a call already present in prior chat history cannot be executed again", async () => {
  const turn = createPersistentTurn({ now });
  const next = { role: "user", content: "Check again." };
  turn.prepare({ ...first, input: [prompt, call, result, answer, next] }, signal);
  await assert.rejects(turn.observe(Response.json(response([cut, call])), signal));
  assert.equal(turn.status().state, "failed");
});

test("the hosted clock must return one valid UTC result per call", async () => {
  const read = { type: "clock_call", call_id: "clock_1" };
  const reply = { type: "clock_call_output", call_id: "clock_1", output: new Date(start).toISOString() };
  for (const items of [
    [read], [reply], [reply, read], [read, read, reply], [read, reply, reply], [read, reply, read, reply],
    [read, { ...reply, call_id: "other" }], [read, { ...reply, output: "not UTC" }],
    [{ type: "current_time_reminder", current_time: "invalid" }],
    [{ ...cut, reason: "updated" }], [call, result],
  ]) {
    const turn = active();
    await assert.rejects(turn.observe(Response.json(response([cut, ...items])), signal));
    assert.equal(turn.status().state, "failed");
  }
});

test("parallel results and compaction keep the same cutoff and full unmodified history", async () => {
  let time = start;
  const turn = createPersistentTurn({ now: () => time });
  const simple = turn.prepare({ model, input: prompt.content }, signal);
  assert.deepEqual(simple.tools, [clock]);
  assert.deepEqual(simple.include, ["reasoning.encrypted_content"]);
  const second = { type: "custom_tool_call", call_id: "call_2", name: "custom", input: "sample" };
  const otherResult = { type: "custom_tool_call_output", call_id: second.call_id, output: [] };
  const step = [cut, call, second];
  await turn.observe(Response.json(response(step)), signal);
  const replies = [otherResult, result];
  const history = [prompt, ...step, ...replies];
  time += day / 2;
  const continuation = turn.prepare({ model, input: replies }, signal);
  assert.deepEqual(continuation.input, history);
  const third = { ...call, call_id: "call_3" };
  const compacted = [{ type: "compaction", encrypted_content: "opaque" }, cut, third];
  await turn.observe(Response.json(response(compacted, "resp_2")), signal);
  assert.deepEqual(turn.status(), { state: "waiting", deadline });
  const reply = { ...result, call_id: third.call_id };
  const replay = turn.prepare({ model, input: [...history, third, reply] }, signal);
  assert.deepEqual(replay.input, [...history, ...compacted, reply]);
  const fourth = { ...call, call_id: "call_4" };
  await turn.observe(Response.json(response([fourth], "resp_3")), signal);
  assert.deepEqual(turn.status(), { state: "waiting", deadline });
  time = deadline;
  assert.throws(() => turn.prepare({ model, input: [{ ...result, call_id: fourth.call_id }] }, signal), /deadline exceeded/);
  assert.deepEqual(turn.status(), { state: "expired", deadline });
});

test("only matching tool results can continue a turn, and a new prompt cannot steer over HTTP", async () => {
  const turn = await pending();
  for (const input of [
    [], [result, result], [{ ...result, call_id: "other" }], [{ ...result, type: "computer_call_output" }],
    [{ ...result, output: [false] }],
    [{ type: "function_call_output", call_id: call.call_id }], [result, { role: "user", content: "another task" }],
    [prompt, { role: "user", content: "interloper" }, result], [result, { type: "configuration_update" }],
    [result, { ...result, call_id: "unrelated" }], "Repeat",
  ]) assert.throws(() => turn.prepare({ model, input }, signal));
  assert.equal(turn.status().state, "waiting");
  const body = { model, input: [result] };
  assert.throws(() => turn.prepare({ ...body, model: "unsupported" }, signal));
  turn.prepare(body, signal);
  assert.throws(() => turn.prepare(body, signal), /active/);
  await assert.rejects(turn.observe(Response.json(response([call], "resp_2")), signal));
  assert.equal(turn.status().state, "failed");
  assert.throws(() => turn.prepare(body, signal));
});

test("client-executed tool search, computer and MCP approval use their own result keys", async () => {
  const turn = active();
  const items = [
    cut, { type: "tool_search_call", execution: "client", call_id: "search" },
    { type: "computer_call", call_id: "device" }, { type: "mcp_approval_request", id: "approval" },
    { type: "tool_search_call", execution: "server", call_id: null },
    { type: "tool_search_output", execution: "server", call_id: null, tools: [] },
  ];
  await turn.observe(Response.json(response(items)), signal);
  const replies = [
    { type: "mcp_approval_response", approval_request_id: "approval", approve: false },
    { type: "computer_call_output", call_id: "device", output: { type: "computer_screenshot", image_url: "sample" } },
    { type: "tool_search_output", call_id: "search", tools: [tool] },
  ];
  assert.throws(() => turn.prepare({ model, input: replies.slice(1) }, signal), /Missing/);
  const next = turn.prepare({ model, input: replies }, signal);
  assert.deepEqual(next.input, [prompt, ...items, ...replies]);
  turn.dispose();
});

test("reject incompatible models, stored or multi-agent sessions, alternate deadlines and unsupported input", () => {
  for (const override of [
    { model: "astra" }, { model: "gpt-6.3-astra-proxy" }, { previous_response_id: "resp_1" },
    { conversation: { id: "conversation" } }, { truncation: "auto" }, { background: true },
    { multi_agent: { enabled: true } }, { tools: [{ type: "multi_agent" }] },
    { reasoning: { experimental: { multi_agent: true } } }, { input: [prompt, cut] }, { input: [result] },
    { input: [{ type: "current_time_reminder" }, prompt] }, { input: [{ type: "clock_call" }, prompt] },
    { input: [prompt, { type: "configuration_update" }] }, { input: [{ type: "item_reference" }, prompt] },
    { input: "" }, { input: [null] }, { input: [{ role: "user", content: [null] }] },
    { type: "response.steer" }, { tools: [1] }, { include: [null] }, { stream: "yes" }, { reasoning: [] },
  ]) {
    const turn = createPersistentTurn({ now });
    assert.throws(() => turn.prepare({ ...first, ...override }, signal));
    assert.equal(turn.status().state, "new");
  }
});

test("missing or invalid UTC cutoff, changing deadlines, wrong response or duplicate call fail closed", async () => {
  for (const data of [
    response([call]), response([cut, call, call]), response([cut, { ...call, call_id: "" }]),
    response([{ ...cut, deadline: "invalid" }, call]), response([{ ...cut, deadline: "2026-02-30T12:00:00Z" }, call]),
    response([{ ...cut, deadline: "2026-12-08T14:00:00-08:00" }, call]), { ...response([cut, call]), model: "wrong" },
  ]) {
    const turn = active();
    await assert.rejects(turn.observe(Response.json(data), signal));
    assert.equal(turn.status().state, "failed");
  }
  for (const data of [
    response([cut, answer]), response([{ ...cut, deadline: new Date(deadline + day).toISOString() }, answer], "resp_2"),
  ]) {
    const turn = await pending();
    turn.prepare({ model, input: [result] }, signal);
    await assert.rejects(turn.observe(Response.json(data), signal));
    assert.equal(turn.status().state, "failed");
  }
});

test("an already active inference can finish late, but the host never extends the deadline", async () => {
  let time = start;
  for (const output of [answer, call]) {
    time = start;
    const turn = createPersistentTurn({ now: () => time });
    turn.prepare(first, signal);
    time = deadline + 1;
    const future = { ...cut, deadline: new Date(deadline + day).toISOString() };
    const data = response([future, output]);
    const received = turn.observe(Response.json(data), signal);
    if (output === call) await assert.rejects(received, /deadline exceeded/);
    else assert.deepEqual(await (await received).json(), data);
    assert.deepEqual(turn.status(), { state: output === answer ? "complete" : "expired", deadline });
  }
});

test("the provider cutoff and unsuccessful responses withhold tool calls from JSON consumers", async () => {
  const earlier = { ...cut, deadline: new Date(start).toISOString() };
  for (const data of [
    response([earlier, call]),
    { status: "incomplete", output: [call], incomplete_details: { reason: "reasoning_deadline_exceeded" } },
    { status: "failed", output: [call] },
    { status: "cancelled", output: [call] },
  ]) {
    const turn = active();
    await assert.rejects(turn.observe(Response.json(data), signal));
    assert.equal(turn.status().state, data.status === "cancelled" || data.status === "failed" ? data.status : "expired");
    assert.throws(() => turn.prepare({ model, input: [result] }, signal));
  }
});

test("upstream expired and ordinary failure responses keep status, body and headers without a retry", async () => {
  const cases = [
    { status: 200, data: { status: "incomplete", incomplete_details: { reason: "reasoning_deadline_exceeded" } }, state: "expired" },
    { status: 400, data: { error: { code: "reasoning_deadline_exceeded" } }, state: "expired" },
    { status: 429, data: { error: { code: "quota_exceeded" } }, state: "failed" },
    { status: 200, data: { status: "failed" }, state: "failed" },
    { status: 200, data: { status: "cancelled" }, state: "cancelled" },
  ];
  const denied = active();
  const payload = new Response(null, { status: 401, headers: { "x-should-retry": "false" } });
  assert.equal(await denied.observe(payload, signal), payload);
  assert.equal(denied.status().state, "failed");
  for (const { status, data, state } of cases) {
    const turn = active();
    const received = await turn.observe(Response.json(data, { status, headers: { "retry-after": "10" } }), signal);
    assert.equal(received.status, status);
    assert.equal(received.headers.get("retry-after"), "10");
    assert.deepEqual(await received.json(), data);
    assert.equal(turn.status().state, state);
    assert.throws(() => turn.prepare(first, signal));
  }
});

test("a lost turn cannot be silently restarted from a normalized tool follow-up", () => {
  const turn = createPersistentTurn({ now });
  const history = [prompt, call, result];
  assert.throws(() => turn.prepare({ model, input: history }, signal));
  const user = { role: "user", content: "Verify another schedule." };
  const next = turn.prepare({ model, input: [...history, user] }, signal);
  assert.deepEqual(next.input, [...history, user]);
  turn.dispose();
});
