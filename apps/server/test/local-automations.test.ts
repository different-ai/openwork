import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createLocalAutomationSession } from "../src/local-automation-session.js";
import {
  createLocalAutomations,
  createLocalAutomationSchema,
  LOCAL_AUTOMATION_LATE_WINDOW_MS,
  type LocalAutomations,
  type LocalAutomationTask,
} from "../src/local-automations.js";
import type { ServerConfig } from "../src/types.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";

const HOUR = 60 * 60_000;
const nineOClock = Date.UTC(2026, 11, 23, 9);
const definition = {
  name: "Morning report",
  instructions: "Summarize the new files.",
  schedule: { kind: "daily" as const, timezone: "UTC", hour: 9, minute: 0 },
  model: { providerId: "local", modelId: "fast", variant: null },
  workspaceId: "ws_1",
};

async function setup(context: TestContext, runTask: (task: LocalAutomationTask) => Promise<string | null>) {
  const directory = await mkdtemp(join(tmpdir(), "local-automations-"));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "token", hostToken: "host", approval: { mode: "auto", timeoutMs: 1 }, corsOrigins: [],
    workspaces: [], authorizedRoots: [], readOnly: false, startedAt: 0, tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false, configPath: join(directory, "server.json"),
  };
  const clock = { now: nineOClock - HOUR, signedIn: false };
  const opened: LocalAutomations[] = [];
  const open = async () => {
    const automations = await createLocalAutomations({ config, runTask, signedIn: () => clock.signedIn, now: () => clock.now });
    opened.push(automations);
    return automations;
  };
  context.after(async () => {
    await Promise.all(opened.map((automations) => automations.stop()));
    await closeWorkspaceKvStoreForTests(config);
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  return { clock, open };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

test("a due automation runs once, opens its chat and moves to the next day", async (context) => {
  const tasks: LocalAutomationTask[] = [];
  const { clock, open } = await setup(context, async (task) => {
    tasks.push(task);
    await task.started("ses_1");
    return "Two new files.";
  });
  const automations = await open();
  const { automation } = await automations.create(definition);
  assert.equal(automation.nextDueAt, nineOClock);

  await automations.tick();
  assert.equal(tasks.length, 0);

  clock.now = nineOClock + 1_000;
  await automations.tick();
  await automations.tick();
  await settled();

  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]?.title, definition.name);
  assert.equal(tasks[0]?.instructions, definition.instructions);
  assert.deepEqual(tasks[0]?.model, definition.model);
  const { latestRun, automation: after } = automations.get(automation.id);
  assert.equal(latestRun?.status, "succeeded");
  assert.equal(latestRun?.trigger, "scheduled");
  assert.equal(latestRun?.resultSummary, "Two new files.");
  assert.equal(latestRun?.executionThread?.nativeThreadId, "ses_1");
  assert.equal(latestRun?.executionThread?.workspaceId, "ws_1");
  assert.equal(after.nextDueAt, nineOClock + 24 * HOUR);
});

test("a computer that wakes late still runs today's occurrence, but never an old backlog", async (context) => {
  let runs = 0;
  const { clock, open } = await setup(context, async () => { runs += 1; return "ok"; });
  const automations = await open();
  const { automation } = await automations.create(definition);

  clock.now = nineOClock + 10 * 24 * HOUR + 20 * 60_000;
  await automations.tick();
  await settled();
  assert.equal(runs, 1);
  assert.equal(automations.get(automation.id).latestRun?.trigger, "recovery");
  assert.equal(automations.get(automation.id).latestRun?.scheduledFor, nineOClock + 10 * 24 * HOUR);

  clock.now = nineOClock + 11 * 24 * HOUR + LOCAL_AUTOMATION_LATE_WINDOW_MS + 60_000;
  await automations.tick();
  await settled();
  assert.equal(runs, 1);
  const { latestRun } = automations.get(automation.id);
  assert.equal(latestRun?.status, "skipped");
  assert.equal(latestRun?.error?.code, "runner_unavailable");
});

test("signing in pauses the automations saved on this computer", async (context) => {
  let runs = 0;
  const { clock, open } = await setup(context, async () => { runs += 1; return "ok"; });
  const automations = await open();
  const { automation } = await automations.create(definition);
  clock.now = nineOClock + 1_000;
  clock.signedIn = true;
  await automations.tick();
  await assert.rejects(automations.runNow(automation.id), { code: "automation_signed_in" });
  assert.equal(runs, 0);

  clock.signedIn = false;
  await automations.tick();
  await settled();
  assert.equal(runs, 1);
});

test("one automation never runs twice at the same time and can be stopped", async (context) => {
  const { clock, open } = await setup(context, (task) => new Promise((_, reject) => {
    task.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const automations = await open();
  const { automation } = await automations.create(definition);
  const run = await automations.runNow(automation.id);
  await assert.rejects(automations.runNow(automation.id), { code: "automation_running" });

  clock.now = nineOClock + 1_000;
  await automations.tick();
  assert.equal(automations.get(automation.id).latestRun?.status, "skipped");
  assert.equal(automations.receipt(run.id).run.status, "running");

  assert.equal((await automations.cancel(run.id)).status, "cancelled");
});

test("automations survive a restart and an unfinished run is reported", async (context) => {
  const { open } = await setup(context, (task) => new Promise((_, reject) => {
    task.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const first = await open();
  const { automation } = await first.create(definition);
  const run = await first.runNow(automation.id);
  const second = await open();
  assert.equal(second.get(automation.id).automation.nextDueAt, nineOClock);
  assert.equal(second.receipt(run.id).run.error?.code, "lease_lost");
  await first.stop();
  assert.equal(first.receipt(run.id).run.error?.code, "lease_lost");
});

test("editing, pausing, archiving and restoring keep the schedule right", async (context) => {
  const { clock, open } = await setup(context, async () => "ok");
  const automations = await open();
  const { automation } = await automations.create(definition);
  const edited = await automations.update(automation.id, { schedule: { ...definition.schedule, hour: 10 } });
  assert.equal(edited.revision.version, 2);
  assert.equal(edited.revision.instructions, definition.instructions);
  assert.equal(edited.automation.nextDueAt, nineOClock + HOUR);
  assert.equal((await automations.setState(automation.id, "inactive")).automation.nextDueAt, null);
  assert.equal((await automations.setState(automation.id, "archived")).automation.archivedAt, clock.now);
  await assert.rejects(automations.runNow(automation.id), { code: "automation_archived" });
  assert.equal((await automations.setState(automation.id, "active")).automation.nextDueAt, nineOClock + HOUR);

  const once = { ...definition, schedule: { kind: "once" as const, timezone: "UTC", at: clock.now - 1 } };
  await assert.rejects(automations.create(once), { code: "automation_time_in_past" });
  assert.equal(createLocalAutomationSchema.safeParse({ ...definition, schedule: { kind: "event" } }).success, false);
});

for (const native of [true, false]) {
  test(`a run writes to a normal chat and returns its answer on the ${native ? "new" : "previous"} engine`, async () => {
    const calls: { path: string; body: unknown; recovery: string | null }[] = [];
    let polls = 0;
    const request = async (incoming: Request) => {
      const path = new URL(incoming.url).pathname;
      const body: unknown = incoming.method === "POST" ? await incoming.json() : null;
      calls.push({ path, body, recovery: incoming.headers.get("x-openwork-task-recovery") });
      if (path.endsWith("/session") && incoming.method === "POST") return Response.json(native ? { data: { id: "ses_1" } } : { id: "ses_1" });
      if (path.endsWith("/session/active")) return Response.json({ data: polls++ ? {} : { ses_1: { type: "running" } } });
      if (path.endsWith("/session/status")) return Response.json(polls++ ? {} : { ses_1: { type: "busy" } });
      if (path.endsWith("/message")) {
        return Response.json(native
          ? { data: [
            { id: "m2", type: "assistant", time: { created: 2, completed: 3 }, content: [{ type: "text", text: "Done." }] },
            { id: "m1", type: "user", time: { created: 1 }, text: "Go" },
          ] }
          : [
            { info: { id: "m1", role: "user", time: { created: 1 } }, parts: [] },
            { info: { id: "m2", role: "assistant", time: { created: 2, completed: 3 } }, parts: [{ type: "text", text: "Done." }] },
          ]);
      }
      return Response.json({ data: null });
    };
    const config: Pick<ServerConfig, "port" | "token"> = { port: 1, token: "token" };
    const started: string[] = [];
    const run = createLocalAutomationSession({ config, request, usesNativeEngine: () => native });
    const answer = await run({
      workspaceId: "ws_1", title: "Morning report", instructions: "Go", model: { providerId: "local", modelId: "fast" },
      signal: AbortSignal.timeout(20_000), started: async (id) => { started.push(id); },
    });
    assert.equal(answer, "Done.");
    assert.deepEqual(started, ["ses_1"]);
    assert.ok(calls.every((call) => call.recovery === "off"));
    assert.ok(calls.some((call) => JSON.stringify(call.body).includes("Go")));
    assert.ok(calls.some((call) => JSON.stringify(call.body).includes("fast")));
  });
}
