import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunQualityTracker } from "./analytics-run-quality.js";
import { toolCallOutcomes } from "./analytics-feature-tools.js";
import { createTaskTurnTracker, type TaskTurnProperties } from "./analytics-task-turns.js";

type TurnCallbacks = Pick<Parameters<typeof createTaskTurnTracker>[0], "onOutput" | "onCompleted">;

function fixture(callbacks?: TurnCallbacks) {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); } };
  const events: { event: string; properties: TaskTurnProperties }[] = [];
  let sequence = 0;
  let time = 100;
  let enabled = true;
  const now = () => time;
  const newTracker = () => createTaskTurnTracker({
    quality: createRunQualityTracker(() => storage, now), storage: () => storage,
    persistEnabled: () => enabled, now,
    uuid: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    capture: (event, properties) => events.push({ event, properties }),
    ...callbacks,
  });
  return { tracker: newTracker(), newTracker, events, values,
    set time(value: number) { time = value; }, set enabled(value: boolean) { enabled = value; } };
}

const model = { providerId: "direct", modelId: "test-model" };

test("late registration includes send preparation in failure and output timings without duplicating a turn", () => {
  const f = fixture();
  f.time = 800;
  const id = f.tracker.start("session", "steer", "steer", model, {}, 100);
  assert.equal(f.tracker.start("session", "steer", "steer", model, {}), id);
  f.tracker.reject(id, "preparation", { preparation_step: "history" });
  assert.deepEqual(f.events.map(e => e.event), ["task_message_sent", "task_send_failed"]);
  assert.partialDeepStrictEqual(f.events.at(-1)?.properties, {
    duration_ms: 700, preparation_step: "history", time_to_dispatch_ms: null, time_to_acceptance_ms: null,
  });

  const next = f.tracker.start("session", "edit", "edit_resend", model, {}, 550);
  f.tracker.dispatch(next);
  f.time = 850;
  f.tracker.accept(next);
  f.tracker.assistant("session", "reply", "edit");
  f.time = 900;
  f.tracker.output("session", "reply", true);
  f.tracker.completeTurn(next);
  assert.partialDeepStrictEqual(f.events.at(-1)?.properties, {
    duration_ms: 350, time_to_dispatch_ms: 250, time_to_acceptance_ms: 300,
    time_to_first_output_ms: 350, time_to_first_text_ms: 350,
  });
});

test("automatic retries belong to the active turn once and never create another send", () => {
  const { tracker, events } = fixture();
  const first = tracker.start("scope", "prompt", "composer", model, {});
  tracker.accept(first);
  tracker.automaticRetry("unrelated");
  tracker.running("scope", model, "prompt");
  tracker.automaticRetry("scope");
  tracker.automaticRetry("scope");
  const result = tracker.fail("scope", () => ({ reason: "rate_limited" }), { messageId: "prompt", aborted: false });
  assert.equal(result?.turnId, first);
  tracker.automaticRetry("scope");
  const next = tracker.start("scope", "new", "composer", model, {});
  assert.notEqual(next, first);
  assert.deepEqual(events.filter(e => e.event === "task_turn_retry"), [
    { event: "task_turn_retry", properties: { turn_id: first, retry_kind: "automatic" } },
  ]);
  assert.equal(events.filter(e => e.event === "task_message_sent").length, 2);
});

test("output callbacks distinguish first visible output from first text across parallel scopes", () => {
  const output: Parameters<NonNullable<TurnCallbacks["onOutput"]>>[] = [];
  const completed: Parameters<NonNullable<TurnCallbacks["onCompleted"]>>[] = [];
  const { tracker, events, values } = fixture({
    onOutput: (...args) => output.push(args),
    onCompleted: (...args) => completed.push(args),
  });
  const left = "raw-scope-left";
  const right = "raw-scope-right";
  const parent = "raw-parent";
  const reply = "raw-reply";
  const finalReply = "raw-final-reply";
  const first = tracker.start(left, parent, "composer", model, {});
  const second = tracker.start(right, parent, "composer", model, {});
  tracker.assistant(left, reply, parent);
  tracker.assistant(right, reply, parent);
  tracker.tool(left, reply, "raw-tool-call");
  assert.equal(tracker.output(left, reply, false), true);
  assert.equal(tracker.output(right, reply, true), true);
  tracker.assistant(left, finalReply, parent);
  assert.equal(tracker.output(left, finalReply, true), false);

  // Replaying a snapshot must not report either milestone again.
  tracker.assistant(left, reply, parent);
  tracker.output(left, reply, false);
  tracker.assistant(left, finalReply, parent);
  tracker.output(left, finalReply, true);
  tracker.output(right, reply, true);
  assert.deepEqual(output, [[first, true, false], [second, true, true], [first, false, true]]);
  assert.deepEqual(completed, []);
  assert.doesNotMatch(JSON.stringify([...values]), /raw-/);

  tracker.completeTurn(second);
  tracker.complete(left, finalReply);
  tracker.complete(left, finalReply);
  assert.deepEqual(completed, [[right, [reply], second], [left, [reply, finalReply], first]]);
  assert.doesNotMatch(JSON.stringify(events), /raw-/);
});

test("a slow tool-first turn separates dispatch, acceptance, assistant activity and confirmed text", () => {
  const f = fixture();
  const id = f.tracker.start("session", "prompt", "composer", model, {});
  f.time = 120;
  f.tracker.dispatch(id);
  f.time = 200;
  f.tracker.accept(id);
  f.time = 350;
  f.tracker.assistant("session", "reply", "prompt");
  f.time = 10300;
  f.tracker.tool("session", "reply", "call");
  f.tracker.output("session", "reply", false);
  f.time = 10800;
  f.tracker.tool("session", "reply", "call");
  f.tracker.toolResult("session", "reply", { id: "call", tool: "read", failed: false, errorCode: null });
  f.tracker.assistant("session", "next", "prompt");
  f.time = 11200;
  f.tracker.output("session", "next", true, false);
  f.time = 11300;
  f.tracker.output("session", "next", true);
  f.time = 11600;
  f.tracker.output("session", "next", true);
  assert.doesNotMatch(JSON.stringify([...f.values]), /time_to_|firstTool|firstText|dispatch/);
  f.tracker.complete("session", "next");
  assert.partialDeepStrictEqual(f.events.at(-1), { event: "task_run_completed", properties: {
    time_to_dispatch_ms: 20, time_to_acceptance_ms: 100, time_to_first_assistant_ms: 250,
    time_to_first_output_ms: 10200, time_to_first_visible_part_ms: 10200, time_to_first_tool_ms: 10200,
    time_to_first_tool_result_ms: 10700, time_to_first_text_ms: 11200, tool_call_count: 1,
  } });
});

test("an untyped delta and completion alone do not manufacture milestones", () => {
  const f = fixture();
  const id = f.tracker.start("session", "prompt", "composer", model, {});
  f.tracker.running("session", model, "prompt");
  f.tracker.assistant("session", "reply");
  f.time = 250;
  f.tracker.output("session", "reply", true, false);
  f.time = 500;
  f.tracker.completeTurn(id);
  assert.partialDeepStrictEqual(f.events.at(-1)?.properties, {
    time_to_dispatch_ms: null, time_to_acceptance_ms: null, time_to_first_assistant_ms: 0,
    time_to_first_output_ms: 150, time_to_first_visible_part_ms: null, time_to_first_tool_ms: null,
    time_to_first_tool_result_ms: null, time_to_first_text_ms: null,
  });
});

test("completion callbacks exclude tool-only completions, errors with text, and stopped turns", () => {
  const completed: Parameters<NonNullable<TurnCallbacks["onCompleted"]>>[] = [];
  const { tracker, events } = fixture({ onCompleted: (...args) => completed.push(args) });
  const scope = "session";
  for (const [id, text] of [["tool-only", false], ["errored", true], ["stopped", true]] as const) {
    tracker.start(scope, id, "composer", model, {});
    tracker.assistant(scope, `${id}-reply`, id);
    tracker.output(scope, `${id}-reply`, text);
    if (id === "errored") tracker.fail(scope, () => ({ reason: "rate_limited" }), { messageId: id, aborted: false });
    if (id === "stopped") tracker.interrupted(scope, id);
    tracker.complete(scope, id);
  }
  assert.deepEqual(events.filter(({ event }) => event.startsWith("task_run_")).map(({ event }) => event), [
    "task_run_completed", "task_run_errored", "task_run_stopped",
  ]);
  assert.deepEqual(completed, []);
});

test("an unclassified early error still has a reason when the turn is accepted", () => {
  const { tracker, events } = fixture();
  const id = tracker.start("session", "prompt", "composer", model, {});
  tracker.fail("session", () => ({}), { messageId: "prompt", aborted: false });
  tracker.accept(id);
  const failure = events.find(({ event }) => event === "task_run_errored");
  assert.equal(failure?.properties.reason, "unknown");
  assert.equal(failure?.properties.reason_source, "none");
});

test("untyped streaming deltas do not prove a reply or make a completed task rateable", () => {
  const output: string[] = [];
  const rated: string[] = [];
  const { tracker } = fixture({
    onOutput: id => output.push(id),
    onCompleted: (_scope, _messages, id) => rated.push(id),
  });
  const hidden = tracker.start("a", "prompt", "composer", model, {});
  const visible = tracker.start("b", "prompt", "composer", model, {});
  for (const scope of ["a", "b"]) {
    tracker.assistant(scope, "reply", "prompt");
    tracker.output(scope, "reply", true, false);
  }
  tracker.completeTurn(hidden);
  assert.deepEqual(output, []);
  tracker.output("b", "reply", true);
  tracker.completeTurn(visible);
  assert.deepEqual(output, [visible]);
  assert.deepEqual(rated, [visible]);
});

test("overlapping admissions in one session retain distinct outcomes and reply evidence", () => {
  const { tracker, events } = fixture();
  const first = tracker.start("workspace-session", "one", "composer", model, { text_length: 12 });
  const second = tracker.start("workspace-session", "two", "queue", model, {});
  assert.equal(events.length, 2);
  tracker.accept(second);
  tracker.user("workspace-session", "one");
  tracker.assistant("workspace-session", "reply-1", "one", { providerId: "routed", modelId: "actual" });
  tracker.assistant("workspace-session", "reply-2", "two");
  tracker.output("workspace-session", "reply-1", true);
  tracker.output("workspace-session", "reply-2", false);
  tracker.complete("workspace-session", "reply-1");
  tracker.complete("workspace-session", "reply-1");
  tracker.complete("workspace-session", "two");
  assert.deepEqual(events.map(({ event, properties }) => [event, properties.turn_id, properties.origin]), [
    ["task_message_sent", first, "composer"], ["task_message_sent", second, "queue"],
    ["task_message_accepted", second, "queue"], ["task_message_accepted", first, "composer"],
    ["task_run_completed", first, "composer"], ["task_run_completed", second, "queue"],
  ]);
  assert.equal(events[4]?.properties.has_text_output, true);
  assert.equal(events[4]?.properties.provider_id, "routed");
  assert.equal(events[4]?.properties.model_id, "actual");
  assert.equal(events[5]?.properties.has_text_output, false);
});

test("a delivered follow-up shares an engine terminal, but an undelivered submission remains open", () => {
  const { tracker, events } = fixture();
  const root = tracker.start("session", "root", "composer", model, {});
  tracker.accept(root);
  tracker.running("session");
  tracker.assistant("session", "reply", "root");
  const delivered = tracker.start("session", "delivered", "queue", model, {});
  const waiting = tracker.start("session", "waiting", "queue", model, {});
  tracker.accept(waiting);
  tracker.delivered("session", "delivered");
  tracker.output("session", "reply", true);
  tracker.complete("session");
  assert.deepEqual(events.filter(({ event }) => event === "task_run_completed").map(({ properties }) => [properties.turn_id, properties.has_text_output]), [
    [root, true], [delivered, true],
  ]);
  tracker.running("session");
  tracker.complete("session");
  assert.equal(events.at(-1)?.properties.turn_id, waiting);
});

test("a bare failure racing admission is emitted only if the request was accepted", () => {
  const { tracker, events } = fixture();
  const first = tracker.start("session", "first", "composer", model, {});
  tracker.fail("session", () => ({ reason: "rate_limited" }), { aborted: false });
  tracker.reject(first, "explicit_rejection", { reason: "rate_limited", reason_source: "http_status" });
  assert.equal(events.length, 2);
  const second = tracker.start("session", "second", "composer", model, {});
  tracker.fail("session", () => ({ reason: "rate_limited" }), { aborted: false });
  tracker.accept(second);
  assert.deepEqual(events.map(({ event, properties }) => [event, properties.turn_id]), [
    ["task_message_sent", first], ["task_send_failed", first],
    ["task_message_sent", second], ["task_message_accepted", second], ["task_run_errored", second],
  ]);
});

test("a confirmed admission rejection and a late stream event cannot emit two terminals", () => {
  const { tracker, events } = fixture();
  const turn = tracker.start("session", "unknown-admission", "queue", model, {});
  tracker.running("session");
  tracker.assistant("session", "unkeyed-reply");
  assert.deepEqual(events.map(({ event }) => event), ["task_message_sent"]);
  tracker.fail("session", () => ({ error_kind: "rate-limited", reason: "rate_limited" }), { aborted: false });
  tracker.notAdmitted("session", "unknown-admission");
  tracker.user("session", "unknown-admission");
  tracker.accept(turn);
  tracker.completeTurn(turn);
  assert.deepEqual(events.map(({ event }) => event), ["task_message_sent", "task_send_failed"]);
  assert.equal(events[1]?.properties.turn_id, turn);
  assert.equal(events[1]?.properties.reason, "rate_limited");
  assert.equal(events[1]?.properties.failure_stage, "confirmed_non_admission");
  assert.equal(events[1]?.properties.admission_verified_absent, true);
});

test("an admission deadline is a failure only after absence is verified", () => {
  const { tracker, events } = fixture();
  const accepted = tracker.start("session", "accepted", "composer", model, {});
  tracker.admissionUnknown(accepted, true);
  tracker.user("session", "accepted");
  tracker.notAdmitted("session", "accepted");
  const absent = tracker.start("session", "absent", "composer", model, {});
  tracker.admissionUnknown(absent, true);
  assert.equal(events.filter(({ event }) => event === "task_send_failed").length, 0);
  tracker.notAdmitted("session", "absent");
  assert.deepEqual(events.filter(({ event }) => event === "task_send_failed")
    .map(({ properties: { reason, reason_source, failure_stage, admission_verified_absent } }) =>
      ({ reason, reason_source, failure_stage, admission_verified_absent })), [
    { reason: "send_timeout", reason_source: "deadline", failure_stage: "timeout", admission_verified_absent: true },
  ]);
});

test("an abort arriving before Stop confirmation terminates only once and is not an error", () => {
  const { tracker, events } = fixture();
  const turn = tracker.start("session", "message", "composer", model, {});
  tracker.accept(turn);
  tracker.running("session");
  const stop = tracker.intent("session", "stopped");
  assert.equal(tracker.complete("session"), null);
  assert.equal(tracker.fail("session", () => { throw new Error("not a provider failure"); }, { aborted: true })?.outcome, "stopped");
  stop.confirm();
  stop.clear();
  assert.deepEqual(events.map(({ event }) => event), ["task_message_sent", "task_message_accepted", "task_run_stopped"]);
  assert.equal(events[2]?.properties.turn_id, turn);
  assert.equal(events[2]?.properties.responsible, "user_action");
});

test("replacing a turn never terminates the replacement or revives the retired turn", () => {
  const { tracker, events } = fixture();
  const first = tracker.start("session", "old", "composer", model, {});
  tracker.accept(first);
  tracker.running("session");
  const replacement = tracker.intent("session", "superseded");
  const second = tracker.start("session", "new", "steer", model, {});
  tracker.accept(second);
  tracker.interrupted("session", "old");
  replacement.confirm();
  tracker.running("session", undefined, "new");
  tracker.complete("session", "old");
  tracker.complete("session", "new");
  assert.deepEqual(events.filter(({ event }) => event.startsWith("task_run_")).map(({ event, properties }) => [event, properties.turn_id]), [
    ["task_run_superseded", first], ["task_run_completed", second],
  ]);
});

test("recovery emits each open submission once, even without acceptance, and stores no engine identifiers", () => {
  const f = fixture();
  const open = f.tracker.start("private-session", "private-engine-message", "queue", model, { text_length: 80 });
  const rejected = f.tracker.start("private-session", "not admitted", "queue", model, {});
  f.tracker.reject(rejected, "unknown", { reason: "unknown" });
  f.tracker.accept(open);
  const pending = f.tracker.start("private-session", "waiting for acceptance", "queue", model, {});
  const completed = f.tracker.start("private-session", "completed message", "queue", model, {});
  f.tracker.accept(completed);
  f.tracker.completeTurn(completed);
  assert.doesNotMatch(JSON.stringify([...f.values]), /private-session|private-engine-message|text_length|completed message/);
  f.time = 150;
  const next = f.newTracker();
  next.recover();
  next.recover();
  f.newTracker().recover();
  const recovered = f.events.filter(({ event }) => event === "task_run_abandoned");
  assert.deepEqual(recovered.map(({ properties }) => [properties.turn_id, properties.duration_ms, properties.reason]), [
    [open, 50, "app_closed"], [pending, 50, "app_closed"],
  ]);
});

test("opted-out or excluded installs do not persist or later recover open turns", () => {
  const f = fixture();
  f.enabled = false;
  const pending = f.tracker.start("scope", "id", "composer", model, {});
  f.tracker.accept(pending);
  assert.equal(f.values.size, 0);
  f.enabled = true;
  f.newTracker().recover();
  assert.equal(f.events.filter(({ event }) => event === "task_run_abandoned").length, 0);
});

test("tool results report per-tool counts and one failure event per failed call, with private tool names bucketed", () => {
  const { tracker, events } = fixture();
  const turn = tracker.start("session", "root", "composer", model, {});
  tracker.accept(turn);
  tracker.assistant("session", "reply", "root");
  const part = (id: string, tool: string, state: { status: string; input?: unknown; output?: unknown; metadata?: unknown }) =>
    ({ id, sessionID: "session", messageID: "reply", tool, state: { input: {}, ...state } });
  const calls = [
    part("1", "bash", { status: "error" }),
    part("2", "bash", { status: "completed", output: "ok" }),
    part("3", "browser_act", { status: "completed", output: JSON.stringify({ ok: false, code: "element_obscured", message: "Hidden /Users/someone/file" }) }),
    part("4", "openwork-cloud_execute_capability", { status: "completed", input: { name: "remote-session:create" }, output: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "expired" }) }] } }),
    part("5", "openwork-cloud_execute_capability", { status: "completed", input: { name: "mcp:emc_private:acme_lookup" }, output: "{}" }),
    part("6", "acme_internal_crm_lookup", { status: "error" }),
  ];
  assert.deepEqual(calls.flatMap(toolCallOutcomes).map(({ tool, failed, errorCode }) => [tool, failed, errorCode]), [
    ["bash", true, null], ["bash", false, null], ["browser_act", true, "element_obscured"],
    ["remote-session:create", true, "expired"], ["execute_capability:connector", false, null], ["mcp", true, null],
  ]);
  for (const call of calls) for (const outcome of toolCallOutcomes(call)) tracker.toolResult("session", "reply", outcome);
  tracker.complete("session", "reply");
  const failures = events.filter(({ event }) => event === "tool_call_failed").map(({ properties }) => properties)
  assert.deepEqual(failures.map(({ tool, error_code, recovered, turn_id, turn_outcome }) => [tool, error_code, recovered, turn_id, turn_outcome]), [
    ["bash", null, true, turn, "completed"], ["browser_act", "element_obscured", false, turn, "completed"],
    ["remote-session:create", "expired", false, turn, "completed"], ["mcp", null, false, turn, "completed"],
  ]);
  const completed = events.find(({ event }) => event === "task_run_completed")?.properties;
  assert.equal(completed?.tool_calls, "bash=2;browser_act=1;remote-session:create=1;execute_capability:connector=1;mcp=1");
  assert.equal(completed?.tool_error_count, 4);
  assert.equal(completed?.tool_recovered_count, 1);
  assert.doesNotMatch(JSON.stringify(events), /acme|someone|Hidden/);
});

test("accepted turns report a single wait without inferring failure or leaking message identifiers", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const id = f.tracker.start("private-session", "private-message", "composer", model, {});
  const waits = () => f.events.filter(e => e.event === "task_turn_waiting_for_text");
  t.mock.timers.tick(10_000);
  assert.equal(waits().length, 0);
  f.time = 200;
  f.tracker.accept(id);
  f.tracker.assistant("private-session", "private-reply", "private-message");
  f.tracker.output("private-session", "private-reply", true, false);
  f.tracker.tool("private-session", "private-reply", "private-tool");
  f.time = 10_200;
  t.mock.timers.tick(9_999);
  assert.equal(waits().length, 0);
  t.mock.timers.tick(1);
  t.mock.timers.tick(30_000);
  assert.equal(waits().length, 1);
  assert.partialDeepStrictEqual(waits()[0]?.properties, { turn_id: id, work_state: "tool_started", wait_ms: 10_000 });
  assert.doesNotMatch(JSON.stringify(waits()), /private-/);
  f.tracker.output("private-session", "private-reply", true);
  f.tracker.completeTurn(id);
  assert.equal(f.events.at(-1)?.event, "task_run_completed");
});

test("visible text, terminal outcomes and disabled analytics suppress pending wait observations", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  for (const scope of ["visible", "closed", "disabled"]) {
    const id = f.tracker.start(scope, "msg", "composer", model, {});
    f.tracker.accept(id);
    f.tracker.assistant(scope, "reply", "msg");
    if (scope === "visible") f.tracker.output(scope, "reply", true);
    if (scope === "closed") f.tracker.completeTurn(id);
  }
  f.enabled = false;
  t.mock.timers.tick(10_000);
  f.enabled = true;
  t.mock.timers.tick(10_000);
  assert.equal(f.events.filter(e => e.event === "task_turn_waiting_for_text").length, 0);
});

test("observed work and transport evidence remain independent when a run fails", () => {
  for (const [state, transport, stage] of [
    ["none", "dns", "connection"], ["assistant", "headers_timeout", "response_headers"],
    ["visible_part", "body_timeout", "response_body"], ["text", "reset", "after_text"],
    ["tool_started", null, "after_tool_start"], ["tool_result", "connect_timeout", "connection"],
  ] as const) {
    const f = fixture();
    const id = f.tracker.start("scope", "msg", "composer", model, {});
    f.tracker.accept(id);
    if (state !== "none") f.tracker.assistant("scope", "reply", "msg");
    if (state === "visible_part" || state === "text") f.tracker.output("scope", "reply", state === "text");
    if (state.startsWith("tool")) f.tracker.tool("scope", "reply", "call");
    if (state === "tool_result") f.tracker.toolResult("scope", "reply", { id: "call", tool: "read", failed: true, errorCode: null });
    f.tracker.fail("scope", () => ({ transport_failure: transport, http_status: null }), { messageId: "msg", aborted: false });
    assert.partialDeepStrictEqual(f.events.at(-1)?.properties, {
      work_state: state, failure_stage: stage, http_status: null, transport_failure: transport,
    });
  }
});

test("a steer cannot claim matching text from its execution owner", () => {
  const f = fixture();
  f.tracker.start("scope", "original", "composer", model, {});
  f.tracker.assistant("scope", "reply", "original");
  const steer = f.tracker.start("scope", "steer", "steer", model, {});
  f.tracker.delivered("scope", "steer");
  f.tracker.output("scope", "reply", true);
  f.tracker.complete("scope", "original");
  const results = f.events.filter(e => e.event === "task_run_completed");
  assert.deepEqual(results.map(e => e.properties.time_to_own_text_ms), [0, null]);
  assert.equal(results[1]?.properties.turn_id, steer);
});

test("a reported status in unstructured text cannot establish receipt of a provider response", () => {
  for (const source of ["message", "response"] as const) {
    const f = fixture();
    const id = f.tracker.start("scope", "msg", "composer", model, {});
    f.tracker.accept(id);
    f.tracker.fail("scope", () => ({ http_status: 405, http_status_source: source }), { messageId: "msg", aborted: false });
    assert.partialDeepStrictEqual(f.events.at(-1)?.properties, {
      failure_stage: source === "message" ? "accepted" : "response",
      response_state: source === "message" ? "unknown" : "status_observed",
      failure_layer: "unknown", work_state: "none",
    });
  }
});
