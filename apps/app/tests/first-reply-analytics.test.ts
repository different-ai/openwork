import { expect, spyOn, test } from "bun:test";
import * as inspector from "../src/app/lib/app-inspector";
import type { AnalyticsProperties } from "../src/app/lib/analytics";

type Analytics = typeof import("../src/app/lib/analytics");

function storageFixture() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

async function withAnalytics(
  fixture: string,
  run: (analytics: Analytics, events: (name: string) => AnalyticsProperties[], localStorage: ReturnType<typeof storageFixture>) => void,
) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const localStorage = storageFixture();
  const sessionStorage = storageFixture();
  const record = spyOn(inspector, "recordInspectorEvent").mockImplementation(() => {});
  const intervals = spyOn(globalThis, "setInterval");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      localStorage,
      sessionStorage,
      __OPENWORK_ELECTRON__: {
        analytics: { launchId: fixture, configure: () => {}, enqueue: async () => true, flush: () => {} },
      },
    }),
  });
  try {
    const analytics: Analytics = await import(`../src/app/lib/analytics.ts?fixture=${fixture}`);
    const events = (name: string) => record.mock.calls.flatMap(([event, data]) =>
      event === `analytics.${name}` ? [data as AnalyticsProperties] : [],
    );
    run(analytics, events, localStorage);
  } finally {
    for (const timer of intervals.mock.results) {
      if (timer.type === "return") clearInterval(timer.value);
    }
    intervals.mockRestore();
    record.mockRestore();
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

function submit(analytics: Analytics, turnId: string, hasAttachments = false) {
  analytics.captureTaskTurnEvent("task_message_sent", { turn_id: turnId, origin: "composer", attachment_count: hasAttachments ? 1 : 0 });
  analytics.captureTaskTurnEvent("task_message_accepted", { turn_id: turnId });
}

const replyEvents = ["onboarding_reply_received", "onboarding_first_text_received", "first_submit_reply_recovered"];

test("a blocked first submit recovers at acceptance and again at the first text on its own turn", async () => {
  await withAnalytics("blocked-reply", (analytics, events) => {
    const turnId = "first-turn";
    analytics.startFirstTask("typed");
    analytics.attemptFirstSubmit();
    analytics.blockFirstSubmit("policy", "admin_disabled");
    const [started] = events("first_task_started");
    expect(started?.attempt_id).toEqual(expect.any(String));
    const correlation = { attempt_id: started.attempt_id, turn_id: turnId };
    expect(events("first_submit_blocked")).toEqual([
      expect.objectContaining({ attempt_id: started.attempt_id, reason: "policy", block_detail: "admin_disabled" }),
    ]);

    analytics.attemptFirstSubmit();
    submit(analytics, turnId, true);
    expect(events("onboarding_composer_submitted")).toEqual([
      expect.objectContaining({ ...correlation, has_attachments: true }),
    ]);
    expect(events("first_submit_recovery")).toEqual([
      expect.objectContaining({ attempt_id: started.attempt_id, outcome: "accepted" }),
    ]);
    for (const name of replyEvents) expect(events(name)).toEqual([]);

    const unrelatedTurn = "unrelated-turn";
    submit(analytics, unrelatedTurn);
    analytics.captureOnboardingOutput(unrelatedTurn, true, true);
    for (const name of ["task_message_sent", "onboarding_composer_submitted", ...replyEvents]) {
      expect(events(name)).not.toContainEqual(expect.objectContaining({
        turn_id: unrelatedTurn, attempt_id: started.attempt_id,
      }));
    }
    expect(events("first_submit_reply_recovered")).toEqual([]);

    analytics.captureOnboardingOutput(turnId, true, false);
    expect(events("onboarding_reply_received").filter((event) => event.turn_id === turnId)).toEqual([
      expect.objectContaining(correlation),
    ]);
    expect(events("onboarding_first_text_received").filter((event) => event.turn_id === turnId)).toEqual([]);
    expect(events("first_submit_reply_recovered")).toEqual([]);

    analytics.captureOnboardingOutput(turnId, false, true);
    expect(events("onboarding_first_text_received").filter((event) => event.turn_id === turnId)).toEqual([
      expect.objectContaining(correlation),
    ]);
    expect(events("first_submit_reply_recovered")).toEqual([expect.objectContaining(correlation)]);
    expect(events("first_submit_recovery")).toHaveLength(1);
  });
});

test("first-submit policy telemetry redacts unknown detail", async () => {
  await withAnalytics("redacted-detail", (analytics, events) => {
    const privateDetail = "unrecognized error with /private/example.txt";
    analytics.startFirstTask("typed");
    analytics.attemptFirstSubmit();
    analytics.blockFirstSubmit("policy", privateDetail);
    const blocked = events("first_submit_blocked");
    expect(blocked).toEqual([expect.objectContaining({ reason: "policy", block_detail: "unknown" })]);
    expect(JSON.stringify(blocked)).not.toContain(privateDetail);
  });
});

test("changing the disabled cause is observable even within the same category", async () => {
  await withAnalytics("disabled", (analytics, events) => {
    analytics.startFirstTask("typed");
    analytics.observeFirstSubmitDisabled("model", "model_transition");
    analytics.observeFirstSubmitDisabled("model", "model_transition");
    analytics.observeFirstSubmitDisabled("model", "model_unavailable");
    expect(events("first_submit_disabled").map(event => event.block_detail)).toEqual(["model_transition", "model_unavailable"]);
  });
});

test("a queue acceptance cannot close the first composer attempt or claim its recovery", async () => {
  await withAnalytics("other-acceptance", (analytics, events) => {
    analytics.startFirstTask("typed");
    analytics.attemptFirstSubmit();
    analytics.blockFirstSubmit("policy", "admin_disabled");
    analytics.captureTaskTurnEvent("task_message_sent", { turn_id: "other", origin: "queue" });
    analytics.captureTaskTurnEvent("task_message_accepted", { turn_id: "other" });
    analytics.captureOnboardingOutput("other", true, true);
    expect(events("onboarding_composer_submitted")).toHaveLength(0);
    expect(events("onboarding_first_text_received")[0]).not.toHaveProperty("attempt_id");
    expect(events("first_submit_reply_recovered")).toHaveLength(0);
    submit(analytics, "retry");
    analytics.captureOnboardingOutput("retry", true, true);
    expect(events("first_submit_reply_recovered").map(event => event.turn_id)).toEqual(["retry"]);
  });
});

test("a retry link requires the original source and continuous consent", async () => {
  await withAnalytics("retry-consent", (analytics, events, storage) => {
    analytics.initAnalytics();
    const source = { draft: "private" };
    analytics.rememberFailedTurn(source, "first");
    analytics.captureTaskRetry({ ...source }, "different", "draft");
    analytics.captureTaskRetry(source, "first", "draft");
    storage.setItem("openwork.preferences", JSON.stringify({ analyticsEnabled: false }));
    analytics.syncAnalyticsPreference();
    analytics.captureTaskRetry(source, "disabled", "draft");
    storage.removeItem("openwork.preferences");
    analytics.syncAnalyticsPreference();
    analytics.captureTaskRetry(source, "enabled", "draft");
    expect(events("task_turn_retry")).toHaveLength(0);
  });
});

test("opting out between acceptance and reply clears the first-submit correlation", async () => {
  await withAnalytics("opted-out", (analytics, events, localStorage) => {
    const turnId = "opted-out-turn";
    analytics.startFirstTask("typed");
    analytics.attemptFirstSubmit();
    analytics.blockFirstSubmit("policy", "admin_disabled");
    submit(analytics, turnId);
    const [started] = events("first_task_started");
    expect(started?.attempt_id).toEqual(expect.any(String));
    expect(events("onboarding_composer_submitted")).toEqual([
      expect.objectContaining({ turn_id: turnId, attempt_id: started.attempt_id }),
    ]);

    localStorage.setItem("openwork.preferences", JSON.stringify({ analyticsEnabled: false }));
    analytics.syncAnalyticsPreference();
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.captureOnboardingOutput(turnId, true, true);
    for (const name of replyEvents) expect(events(name)).toEqual([]);

    localStorage.removeItem("openwork.preferences");
    analytics.syncAnalyticsPreference();
    expect(analytics.isAnalyticsEnabled()).toBe(true);
    analytics.captureOnboardingOutput(turnId, true, true);
    expect(events("first_submit_reply_recovered")).toEqual([]);
    for (const name of replyEvents) {
      expect(events(name)).not.toContainEqual(expect.objectContaining({ attempt_id: started.attempt_id }));
    }
  });
});

test("only a linked retry can report recovery, with a separate outcome for missing or late matching text", async () => {
  await withAnalytics("retry-outcome", (analytics, events) => {
    const source = { message: "private draft" };
    analytics.rememberFailedTurn(source, "original");
    for (const [id, time] of [["answered", 0], ["late", 300_001], ["other-output", null], ["failed", 1]] as const) {
      analytics.captureTaskRetry(source, id, "resume");
      analytics.captureTaskTurnEvent(id === "failed" ? "task_run_errored" : "task_run_completed", {
        turn_id: id, time_to_own_text_ms: time, has_text_output: true,
      });
    }
    analytics.captureTaskTurnEvent("task_run_completed", { turn_id: "unrelated", time_to_own_text_ms: 0 });
    expect(events("task_run_completed").map(p => p.recovery_outcome)).toEqual([
      "answered", "answered_late", "no_matching_text", undefined,
    ]);
    expect(events("task_run_errored")[0]).toMatchObject({
      recovery_action: "resume", previous_turn_id: "original", recovery_outcome: "failed_again",
    });
    expect(JSON.stringify(events("task_run_completed"))).not.toContain("private draft");
    analytics.captureTaskRetry(source, "pending", "draft");
    analytics.syncAnalyticsPreference(false);
    analytics.captureTaskTurnEvent("task_run_completed", { turn_id: "pending", time_to_own_text_ms: 0 });
    expect(events("task_run_completed").at(-1)).not.toHaveProperty("recovery_outcome");
  });
});
