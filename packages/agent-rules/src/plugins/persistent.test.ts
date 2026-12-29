import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOrdinary, prepareHttp } from "./persistent-http.js";
import { startTurn } from "./persistent-lease.js";
import { hostRest, type RestEditor } from "./persistent-rest.js";
import { addVariants, findRoute, type PersistentContext, type PersistentRoute } from "./persistent-route.js";

const route: PersistentRoute = {
  providerID: "openai", modelID: "gpt-6.3-astra", endpoint: "https://example.test/v1/responses",
  variant: "ow_persist_" + "b".repeat(24), pin: "persistent:2:" + "a".repeat(64), gateway: false,
};
const model = { providerID: route.providerID, id: route.modelID, variant: route.variant };
const sessionID = "session";
const registration = async () => ({ dispose: async () => {} });
const body = { model: model.id, input: "Read the brief." };

function setup(selected = route) {
  let stops = 0;
  const ctx: PersistentContext = {
    event: { async *subscribe() {} },
    model: { transform: registration },
    session: {
      hook: registration,
      get: async () => ({ model: { ...model, variant: selected.variant } }),
      interrupt: async () => { stops++ },
    },
  };
  const options = { routes: [selected], authorize: async () => true };
  const turn = startTurn(ctx, options, selected, sessionID, "first");
  return { turn, options, stops: () => stops };
}

const custom: PersistentRoute = {
  ...route, gateway: true, variant: "ow_behavior_" + "c".repeat(24),
  plan: { id: "brief", label: "Brief", protocol: "openai.responses", effort: "low", maxOutputTokens: 256 },
};

test("custom variants require a native effort setting and never inherit arbitrary overlays", () => {
  const resolve = (native: { id: string; settings: Record<string, unknown>; disabled?: boolean }[]) => {
    const item = { variants: [...native, { id: custom.variant, settings: { reasoningEffort: "low" } }] };
    addVariants({ update: (_, __, edit) => edit(item) }, { routes: [custom], authorize: async () => true });
    return item.variants.find(entry => entry.id === custom.variant);
  };
  const alias = { id: "economy", settings: { reasoningEffort: "low", serviceTier: "priority", headers: {}, body: {} } };
  assert.equal(resolve([]), undefined);
  assert.equal(resolve([{ id: "low", settings: { reasoningEffort: "high" } }]), undefined);
  assert.equal(resolve([{ ...alias, disabled: true }]), undefined);
  assert.equal(resolve([{ ...alias, id: "ow_behavior_" + "f".repeat(24) }]), undefined);
  assert.deepEqual(resolve([alias]), { id: custom.variant, settings: { reasoningEffort: "low" } });
});

test("custom requests check the resolved effort, preserve defaults and respect stricter output limits", async () => {
  const send = async (selected: PersistentRoute, effort: string, input: unknown = body.input) => {
    const { turn } = setup(selected);
    try {
      const request = new Request(route.endpoint, { method: "POST", headers: { "x-opencode-session-id": sessionID },
        body: JSON.stringify({ ...body, input, reasoning: { effort, summary: "detailed" }, max_output_tokens: 64 }) });
      return await (await prepareHttp(request, turn, sessionID)).json();
    } finally {
      turn.stop();
    }
  };
  await assert.rejects(send(custom, "high"), /unavailable/);
  const update = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });
  await assert.rejects(send(custom, "low", [update("high")]), /unavailable/);
  const input = [update("medium"), { role: "user", content: "More." }, update("low")];
  assert.deepEqual(await send(custom, "high", input), { ...body, input, reasoning: { effort: "high", summary: "detailed" }, max_output_tokens: 64 });
  assert.deepEqual(await send(custom, "low"), { ...body, reasoning: { effort: "low", summary: "detailed" }, max_output_tokens: 64 });
  const capped = { ...custom, plan: { ...custom.plan!, effort: undefined } };
  assert.deepEqual(await send(capped, "high"), { ...body, reasoning: { effort: "high", summary: "detailed" }, max_output_tokens: 64 });
});

test("registration rejects ambiguous, unpinned, wrong-model and unsafe routes", () => {
  const lookup = (...routes: PersistentRoute[]) => findRoute({ routes, authorize: async () => true }, model);
  assert.deepEqual(lookup(route), route);
  assert.equal(lookup(route, route), undefined);
  for (const endpoint of [
    "http://example.test/v1/responses", "https://user@example.test/v1/responses",
    route.endpoint + "#fragment", route.endpoint + "?admin=true", "https://example.test/chat/completions",
  ]) assert.equal(lookup({ ...route, endpoint }), undefined);
  for (const pin of [route.pin.toUpperCase(), route.pin.replace(":2:", ":4294967296:"), "bad"]) {
    assert.equal(lookup({ ...route, pin }), undefined);
  }
  assert.equal(lookup({ ...route, modelID: "unknown" }), undefined);
});

test("wire dispatch checks the actual POST, session, model, pin and current grant", async () => {
  const { turn, options } = setup();
  const send = (url = route.endpoint, payload = body, session = sessionID, pin = route.pin, method = "POST") =>
    new Request(url, { method, body: JSON.stringify(payload), headers: {
      "x-opencode-session-id": session, "x-openwork-persistent": pin,
    } });
  for (const request of [
    send("https://other.test/v1/responses"), send(undefined, { ...body, model: "wrong" }),
    send(undefined, body, "child"), send(undefined, body, sessionID, "stale"),
    send(undefined, body, sessionID, route.pin, "PUT"),
  ]) await assert.rejects(prepareHttp(request, turn, sessionID), /unavailable/);
  await assert.rejects(checkOrdinary(send()), /unavailable/);
  options.routes = [];
  await assert.rejects(prepareHttp(send(), turn, sessionID), /unavailable/);
  options.routes = [route];
  options.authorize = async () => { throw new Error("unreachable") };
  await assert.rejects(prepareHttp(send(), turn, sessionID), /unavailable/);
  assert.equal(turn.turn.status().state, "new");
  turn.stop();
});

test("ordinary Responses calls cannot enable Persistent inline or replay stale timing items", async () => {
  const send = (item: unknown, endpoint = route.endpoint) => checkOrdinary(new Request(endpoint, {
    method: "POST", body: JSON.stringify({ ...body, input: [item] }),
  }));
  for (const type of ["reasoning_deadline", "current_time_reminder", "clock_call", "clock_call_output"]) {
    await assert.rejects(send({ type }), /unavailable/);
  }
  const reasoning = { experimental: { persistent: { deadline: "24h" } } };
  await assert.rejects(send({ type: "configuration_update", reasoning }), /unavailable/);
  await assert.rejects(send({ type: "configuration_update", tools: [{ type: "clock" }] }, route.endpoint + "/"), /unavailable/);
  await send({ type: "configuration_update", reasoning: { effort: "medium" } });
  await send({ role: "user", content: "Describe clock_call and reasoning_deadline." });
  await send({ type: "function_call_output", call_id: "call", output: JSON.stringify({ reasoning }) });
});

test("an engine stopping its SSE reader at response.completed retains the validated tool continuation", async () => {
  const { turn } = setup();
  const signal = turn.signal;
  turn.turn.prepare(body, signal);
  const response = {
    id: "resp_first", status: "completed", model: model.id, output: [
      { type: "reasoning_deadline", deadline: new Date(Date.now() + 30_000).toISOString() },
      { type: "function_call", name: "read", call_id: "call_first", arguments: "{}" },
    ],
  };
  const frame = "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n";
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frame));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  const received = await turn.turn.observe(new Response(stream, { headers: { "content-type": "text/event-stream" } }), signal);
  const reader = received.body?.getReader();
  assert.ok(reader);
  assert.equal(new TextDecoder().decode((await reader.read()).value), frame);
  await reader.cancel();
  assert.equal(turn.turn.status().state, "waiting");
  const result = { type: "function_call_output", call_id: "call_first", output: "ok" };
  const request = turn.turn.prepare({ model: model.id, input: [result] }, signal);
  assert.deepEqual(request.input, [{ role: "user", content: body.input }, ...response.output, result]);
  turn.stop();
});

test("host rest wakes once at the timer or a queued prompt, with no duplicate hint", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { turn, stops } = setup();
  const call = { sessionID, signal: new AbortController().signal };
  turn.turn.prepare(body, call.signal);
  const hints: string[] = [];
  const rest = hostRest(new Map([[sessionID, turn]]), event => { hints.push(event.messageID); return "continue" });
  const tools: Parameters<RestEditor["add"]>[0][] = [];
  rest.install({ get: () => undefined, add: tool => tools.push(tool) });
  const run = () => tools[0].execute({ seconds: 10 }, call);
  const timer = run();
  t.mock.timers.tick(10_000);
  assert.equal((await timer).content, "Rest finished.");
  const queued = run();
  await assert.rejects(run(), /one rest/);
  rest.wake(turn, "second");
  rest.wake(turn, "second");
  t.mock.timers.tick(10_000);
  assert.match((await queued).content, /Continue the current task/);
  assert.deepEqual(hints, ["second"]);
  assert.equal(stops(), 0);
  turn.stop();
});

test("a Desktop wake is authorized once and stays bound to one live rest", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { turn, options } = setup();
  t.after(turn.stop);
  const active = new Map([[sessionID, turn]]);
  const rest = hostRest(active);
  const tools: Parameters<RestEditor["add"]>[0][] = [];
  rest.install({ get: () => undefined, add: tool => tools.push(tool) });
  const input = { sessionID, turnID: turn.messageID, variant: route.variant, messageID: "next" };
  const run = () => tools[0].execute({ seconds: 2 }, { sessionID, signal: turn.signal });
  turn.turn.prepare(body, turn.signal);
  assert.equal(await rest.wakeCurrent(input), false);
  const timer = run();
  let checks = 0;
  let allow = () => {};
  const grant = new Promise<boolean>(resolve => { allow = () => resolve(true) });
  options.authorize = () => { checks++; return grant };
  for (const wrong of [{ sessionID: "other" }, { turnID: "stale" }, { variant: "other" }, { messageID: turn.messageID }]) {
    assert.equal(await rest.wakeCurrent({ ...input, ...wrong }), false);
  }
  assert.equal(checks, 0);
  const pending = rest.wakeCurrent(input);
  assert.equal(await rest.wakeCurrent(input), false);
  assert.equal(checks, 1);
  t.mock.timers.tick(2000);
  assert.equal((await timer).content, "Rest finished.");
  const current = run();
  allow();
  assert.equal(await pending, false, "late checks cannot wake a different rest");
  options.authorize = async () => false;
  assert.equal(await rest.wakeCurrent(input), false);
  options.authorize = async () => true;
  options.routes = [{ ...route, binding: "another-actor" }];
  assert.equal(await rest.wakeCurrent(input), false);
  options.routes = [route];
  const stale = rest.wakeCurrent(input);
  active.clear();
  assert.equal(await stale, false);
  active.set(sessionID, turn);
  assert.deepEqual(await Promise.all([rest.wakeCurrent(input), rest.wakeCurrent(input)]), [true, false]);
  assert.match((await current).content, /queued for the next turn/);
  assert.equal(await rest.wakeCurrent(input), false);
});

test("a server cutoff ends tool waiting and blocks new dispatches without discarding an admitted step", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 7, 14) });
  const call = { type: "function_call", name: "inspect", call_id: "first", arguments: "{}" };
  const result = { type: "function_call_output", call_id: call.call_id, output: "done" };
  for (const scenario of ["waiting", "running", "nextTool"]) {
    const { turn, stops } = setup();
    const cutoff = Date.now() + 2000;
    const timing = { type: "reasoning_deadline", reason: "activated", deadline: new Date(cutoff).toISOString() };
    turn.turn.prepare(body, turn.signal);
    await turn.turn.observe(Response.json({ status: "completed", output: [timing, call] }), turn.signal);
    t.mock.timers.tick(1000);
    if (scenario !== "waiting") turn.turn.prepare({ ...body, input: [result] }, turn.signal);
    t.mock.timers.tick(1500);
    if (scenario === "waiting") {
      assert.equal(stops(), 1);
      assert.ok(turn.signal.aborted);
      assert.equal(turn.turn.status().state, "expired");
    } else {
      assert.equal(stops(), 0);
      assert.equal(turn.signal.aborted, false);
      const output = scenario === "running" ? { type: "message", role: "assistant", phase: "final_answer", content: [] }
        : { ...call, call_id: "late" };
      const received = turn.turn.observe(Response.json({ status: "completed", output: [output] }), turn.signal);
      if (scenario === "nextTool") await assert.rejects(received, /deadline exceeded/);
      else assert.deepEqual(await (await received).json(), { status: "completed", output: [output] });
      assert.equal(turn.turn.status().state, scenario === "running" ? "complete" : "expired");
    }
    assert.throws(() => turn.turn.prepare({ ...body, input: [{ ...result, call_id: "late" }] }, turn.signal));
    turn.stop();
  }
});

test("the independent per-request transport timeout interrupts a stalled stream once", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { turn, stops } = setup();
  turn.turn.prepare(body, turn.signal);
  t.mock.timers.tick(86_400_000);
  assert.equal(turn.signal.aborted, true);
  turn.interrupt();
  assert.equal(stops(), 1);
});
