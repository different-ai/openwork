import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { feedbackAnalytics, productAnalytics } from "../worlds/product-analytics.ts";

const test = spec.world(productAnalytics, {
  resources: { surfaces: ["appWeb"], services: ["mock"] }, timeout: 300_000,
});

function isRecord(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === "object" && !Array.isArray(data);
}

function properties(data: unknown): Record<string, unknown> {
  return isRecord(data) ? data : {};
}

test("a new person's first conversation records coarse launch and run quality without message content", async ({ world, user, probe, step, evidence }) => {
  await step("the new person opens an editable composer with anonymous launch context", async () => {
    await user.see("composer", { editable: true });
    const events = await world.events();
    const opened = properties(events.find(event => event.name === "analytics.app_opened")?.data);
    expect(opened).toMatchObject({ official_build: false, signed_in: false, install_age_days: 0 });
    expect(opened.run_number).toBeGreaterThanOrEqual(1);
    expect(opened.$session_id).toEqual(expect.any(String));
    expect(opened.os).toEqual(expect.any(String));
    expect(opened.arch).toEqual(expect.any(String));
    expect(properties(events.find(event => event.name === "analytics.onboarding_composer_shown")?.data))
      .toMatchObject({ editable: true, model_state: expect.stringMatching(/^(ready|pending|unavailable)$/), starter_variant: expect.any(String) });
    evidence.recordAssertionEvidence("Launch context reaches the local inspector", "Unofficial build; signed out; install age 0; launch counter, OS, architecture and session identifier present", opened.official_build === false && opened.signed_in === false && typeof opened.$session_id === "string");
    await user.screenshot();
  });

  await step("the person changes the model once and one coarse feature event appears", async () => {
    await user.click({ label: "Change model" });
    await user.type({ label: "Search all models" }, "Second fixture model");
    await user.click({ text: /^Second fixture model$/ });
    const events = await world.events();
    const changes = events.filter(event => event.name === "analytics.model_changed");
    expect(changes).toHaveLength(1);
    expect(properties(changes[0]?.data)).toMatchObject({ to_provider_id: "analytics-fixture", to_model_id: "second", mid_session: false });
    evidence.recordAssertionEvidence("One model selection produces one feature event", "1 model_changed event; only provider/model identifiers and a mid-session boolean", changes.length === 1);
    await user.screenshot();
  });

  await step("after: the first message finishes with run quality but no message content in telemetry", async () => {
    await user.type("composer", "Say hello");
    await user.click("Run task");
    await user.see({ text: /^Say hello$/ });
    const events = await probe.eventually(() => world.events(), {
      within: 120_000, label: "the first run completes with analytics",
      until: events => events.some(event => event.name === "analytics.task_run_completed"),
    });
    const lifecycle = events.filter(event => ["analytics.task_message_sent", "analytics.task_message_accepted", "analytics.task_run_completed"].includes(event.name));
    expect(lifecycle.map(event => event.name)).toEqual(["analytics.task_message_sent", "analytics.task_message_accepted", "analytics.task_run_completed"]);
    const submitted = properties(lifecycle[0]?.data);
    expect(submitted).toMatchObject({ turn_id: expect.any(String), origin: "composer" });
    expect(properties(lifecycle[1]?.data)).toMatchObject({ turn_id: submitted.turn_id, origin: "composer" });
    for (const name of ["onboarding_composer_submitted", "onboarding_reply_received", "onboarding_first_text_received"]) {
      const matches = events.filter(event => event.name === `analytics.${name}`);
      expect(matches).toHaveLength(1);
      expect(properties(matches[0]?.data)).toMatchObject({ turn_id: submitted.turn_id, attempt_id: submitted.attempt_id });
    }
    expect(events.some(event => event.name === "analytics.onboarding_model_resolved")).toBe(true);
    await user.notSee({ role: "button", label: "Task accomplished" });
    const completed = properties(events.find(event => event.name === "analytics.task_run_completed")?.data);
    expect(completed).toMatchObject({ turn_id: submitted.turn_id, origin: "composer", is_first_run_on_install: true,
      tool_call_count: 0, permission_prompt_count: 0, signed_in: false });
    expect(completed.duration_ms).toBeGreaterThanOrEqual(0);
    expect(completed.time_to_first_output_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(events)).not.toContain("Say hello");
    evidence.recordAssertionEvidence("First-run quality is recorded without private content", `1 submitted, 1 accepted and 1 completed event with the same turn ID; duration ${completed.duration_ms} ms; first output ${completed.time_to_first_output_ms} ms; tools 0; prompts 0; first run true; message content absent`, completed.is_first_run_on_install === true && !JSON.stringify(events).includes("Say hello"));
    await user.screenshot();
  });
});

test("a new person’s blocked first send stays correlated through Settings and retry", async ({ world, user, probe, step, evidence }) => {
  let attemptId: unknown;
  let blockedAt = 0;
  await step("before: drafting does not count as an attempt to send", async () => {
    await user.see("composer", { editable: true });
    await user.type("composer", "Say hello");
    const events = await world.events();
    const starts = events.filter(({ name }) => name === "analytics.first_task_started");
    expect(starts).toHaveLength(1);
    expect(properties(starts[0]?.data)).toMatchObject({ attempt_id: expect.any(String), source: "typed", restored_draft: false });
    attemptId = properties(starts[0]?.data).attempt_id;
    expect(events.some(({ name }) => name === "analytics.first_submit_attempted")).toBe(false);
    evidence.recordAssertionEvidence("Drafting is distinguishable from submitting", "One typed draft; zero attempts", starts.length === 1);
  });

  await step("when the first send is blocked, the draft stays available", async () => {
    await world.failNextConversation();
    await user.click("Run task");
    await user.see({ role: "button", label: "Retry sending" });
    await user.see({ text: /^Say hello$/ });
    const events = (await world.events()).filter(({ name }) => /^analytics\.first_submit_(attempted|blocked)$/.test(name));
    expect(events.map(({ name }) => name)).toEqual(["analytics.first_submit_attempted", "analytics.first_submit_blocked"]);
    expect(properties(events[1]?.data)).toMatchObject({ reason: "runtime" });
    expect(events.map(({ data }) => properties(data).attempt_id)).toEqual([attemptId, attemptId]);
    expect(JSON.stringify(events)).not.toMatch(/Say hello|private synthetic refusal/);
    blockedAt = events[1]?.at ?? 0;
    evidence.recordAssertionEvidence("The attempt precedes the blocker", "One attempted send, followed by one runtime blocker; draft still visible", events.length === 2);
    await user.screenshot();
  });

  await step("after: Settings and retry keep the accepted send on the same attempt", async () => {
    await user.click({ testId: "account-status-menu" });
    await user.click({ role: "menuitem", label: "Settings" });
    await user.click({ role: "button", label: "Back to app" });
    await user.click({ role: "button", label: "Say hello, Not sent" });
    await user.click({ role: "button", label: "Retry sending" });
    const events = await probe.eventually(world.events, {
      within: 120_000, label: "the accepted retry produces visible text",
      until: events => events.some(({ name }) => name === "analytics.first_submit_reply_recovered"),
    });
    const funnel = events.filter(({ at, name }) => at > blockedAt && /^analytics\.(first_task_started|first_submit_(attempted|blocked|recovery)|task_message_sent)$/.test(name));
    expect(funnel.map(({ name }) => name)).toEqual([
      "analytics.first_submit_attempted", "analytics.task_message_sent", "analytics.first_submit_recovery",
    ]);
    const ids = new Set(funnel.map(({ data }) => properties(data).attempt_id));
    expect([...ids]).toEqual([attemptId]);
    const recovered = events.filter(({ name }) => name === "analytics.first_submit_reply_recovered");
    expect(recovered).toHaveLength(1);
    expect(properties(recovered[0]?.data)).toMatchObject({ attempt_id: attemptId, turn_id: properties(funnel[1]?.data).turn_id });
    expect(JSON.stringify(events)).not.toMatch(/Say hello|private synthetic refusal/);
    evidence.recordAssertionEvidence("One anonymous attempt follows the draft into the accepted send", "One draft, two attempts, one block, one send, one accepted recovery; no prompt or raw refusal", ids.size === 1);
    await user.screenshot();
  });
});

const feedback = spec.world(feedbackAnalytics, {
  resources: { surfaces: ["appWeb"], services: ["mock"] }, timeout: 300_000,
});

feedback("a completed reply stays unrated until the person reports whether it accomplished the task", async ({ world, user, probe, step, evidence }) => {
  let turnId: unknown;
  await step("before: completing a reply does not record a successful task", async () => {
    await user.see("composer", { editable: true });
    await user.type("composer", "Say hello");
    await user.click("Run task");
    await user.see({ text: "Hello from the fixture." });
    const events = await probe.eventually(world.events, {
      within: 120_000, label: "a completed text reply",
      until: events => events.some(event => event.name === "analytics.task_run_completed"),
    });
    turnId = properties(events.find(event => event.name === "analytics.task_run_completed")?.data).turn_id;
    expect(turnId).toEqual(expect.any(String));
    expect(events.some(event => event.name === "analytics.task_outcome_feedback")).toBe(false);
    await user.hover({ text: "Hello from the fixture." });
    await user.see({ role: "button", label: "Task accomplished" });
    await user.see({ role: "button", label: "Task not accomplished" });
    const offers = (await world.events()).filter(event => event.name === "analytics.task_outcome_offered");
    expect(offers.map(event => properties(event.data).turn_id)).toEqual([turnId]);
    await user.screenshot();
  });
  await step("after: a repeated rating is ignored and a correction refers to the same reply", async () => {
    await user.click({ role: "button", label: "Task accomplished" });
    await user.click({ role: "button", label: "Task accomplished" });
    await user.click({ role: "button", label: "Task not accomplished" });
    const ratings = (await world.events()).filter(event => event.name === "analytics.task_outcome_feedback").map(event => properties(event.data));
    expect(ratings.map(rating => [rating.turn_id, rating.outcome])).toEqual([[turnId, "yes"], [turnId, "no"]]);
    expect(JSON.stringify(ratings)).not.toMatch(/Say hello|Hello from the fixture/);
    evidence.recordAssertionEvidence("The person corrected one rating", "One Yes and one No on the completed turn; no prompt or reply content", ratings.length === 2);
    await user.screenshot();
  });
});

test("a new person creates a workspace without sending its folder path to analytics", async ({ world, user, agent, probe, step, evidence }) => {
  await step("before: the new person has not created another workspace", async () => {
    await user.see("composer", { editable: true });
    const events = await world.events();
    const count = events.filter(event => event.name === "analytics.onboarding_workspace_started").length;
    expect(count).toBe(0);
    evidence.recordAssertionEvidence("No workspace action is invented at startup", `${count} workspace-started events before creation`, count === 0);
  });
  await step("the person creates a workspace through the app's control action", async () => {
    await agent.run("workspace.create", { path: world.additionalWorkspacePath });
    await user.see("composer", { editable: true });
    const events = await probe.eventually(() => world.events(), {
      within: 30_000, label: "workspace creation is recorded",
      until: events => events.some(event => event.name === "analytics.workspace_created"),
    });
    const started = events.filter(event => event.name === "analytics.onboarding_workspace_started");
    expect(started).toHaveLength(1);
    expect(properties(started[0]?.data)).toMatchObject({ choice: "folder" });
    evidence.recordAssertionEvidence("One workspace creation records one onboarding action", `${started.length} workspace-started event and a workspace-created event`, started.length === 1);
    await user.screenshot();
  });
  await step("after: the new workspace is usable and its folder stays out of telemetry", async () => {
    await user.see("composer", { editable: true });
    const events = await world.events();
    const safe = !JSON.stringify(events).includes(world.additionalWorkspacePath);
    expect(safe).toBe(true);
    evidence.recordAssertionEvidence("The folder path stays on the device", `Workspace composer editable; folder path present in analytics: ${!safe}`, safe);
  });
});
