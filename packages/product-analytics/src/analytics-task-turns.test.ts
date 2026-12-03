import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunQualityTracker } from "./analytics-run-quality.js";
import { createTaskTurnTracker, type TaskTurnProperties } from "./analytics-task-turns.js";

function fixture() {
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
  });
  return { tracker: newTracker(), newTracker, events, values,
    set time(value: number) { time = value; }, set enabled(value: boolean) { enabled = value; } };
}

const model = { providerId: "direct", modelId: "test-model" };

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
  tracker.reject(first, { reason: "rate_limited" });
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
  f.tracker.reject(rejected, { reason: "unknown" });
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
