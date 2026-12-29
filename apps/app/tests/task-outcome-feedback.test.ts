import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as analytics from "@/app/lib/analytics";

const isAnalyticsEnabled = spyOn(analytics, "isAnalyticsEnabled").mockReturnValue(true);
const captureAnalyticsEvent = spyOn(analytics, "captureAnalyticsEvent").mockImplementation(() => {});
afterAll(() => {
  isAnalyticsEnabled.mockRestore();
  captureAnalyticsEvent.mockRestore();
});

const { noteTaskOutcomeOffered, readTaskOutcome, rememberCompletedTurn, reportTaskOutcome } = await import(
  "../src/react-app/domains/session/sync/task-outcome-feedback"
);

beforeEach(() => {
  isAnalyticsEnabled.mockReturnValue(true);
  captureAnalyticsEvent.mockClear();
});

test("feedback is available only for registered assistant messages in the same scope", () => {
  const scope = "eligibility-scope";
  const assistantId = "eligibility-assistant";
  expect(readTaskOutcome(scope, assistantId)).toBeUndefined();
  expect(reportTaskOutcome(scope, assistantId, "yes")).toBe(false);

  rememberCompletedTurn(scope, [assistantId], "eligibility-turn");

  expect(readTaskOutcome(scope, assistantId)).toBeNull();
  expect(readTaskOutcome("unknown-scope", assistantId)).toBeUndefined();
  expect(reportTaskOutcome("unknown-scope", assistantId, "yes")).toBe(false);
  expect(readTaskOutcome(scope, "unregistered-assistant")).toBeUndefined();
  expect(reportTaskOutcome(scope, "unregistered-assistant", "no")).toBe(false);
  expect(captureAnalyticsEvent).not.toHaveBeenCalled();
});

test("a vote emits only the turn ID and outcome, and aliases share one vote per turn", () => {
  const scope = "raw-vote-scope";
  const first = "raw-assistant-first";
  const last = "raw-assistant-last";
  const turnId = "11111111-1111-4111-8111-111111111111";
  rememberCompletedTurn(scope, [first, last], turnId);

  expect(readTaskOutcome(scope, first)).toBeNull();
  expect(readTaskOutcome(scope, last)).toBeNull();
  expect(reportTaskOutcome(scope, first, "yes")).toBe(true);
  expect(readTaskOutcome(scope, first)).toBe("yes");
  expect(readTaskOutcome(scope, last)).toBe("yes");
  rememberCompletedTurn(scope, [first, last], turnId);
  expect(reportTaskOutcome(scope, first, "yes")).toBe(false);
  expect(reportTaskOutcome(scope, last, "yes")).toBe(false);
  expect(captureAnalyticsEvent.mock.calls).toEqual([
    ["task_outcome_feedback", { turn_id: turnId, outcome: "yes" }],
  ]);

  expect(reportTaskOutcome(scope, last, "no")).toBe(true);
  expect(readTaskOutcome(scope, first)).toBe("no");
  expect(readTaskOutcome(scope, last)).toBe("no");
  expect(reportTaskOutcome(scope, last, "no")).toBe(false);
  expect(captureAnalyticsEvent.mock.calls).toEqual([
    ["task_outcome_feedback", { turn_id: turnId, outcome: "yes" }],
    ["task_outcome_feedback", { turn_id: turnId, outcome: "no" }],
  ]);
});

test("mounting an eligible action more than once counts one offer and no vote", () => {
  rememberCompletedTurn("scope", ["first", "last"], "offered-turn");
  noteTaskOutcomeOffered("other", "last");
  noteTaskOutcomeOffered("scope", "first");
  noteTaskOutcomeOffered("scope", "last");
  expect(captureAnalyticsEvent.mock.calls).toEqual([["task_outcome_offered", { turn_id: "offered-turn" }]]);
});

test("revoking analytics consent blocks capture without consuming the vote", () => {
  const scope = "consent-scope";
  const assistantId = "consent-assistant";
  const turnId = "22222222-2222-4222-8222-222222222222";
  rememberCompletedTurn(scope, [assistantId], turnId);

  isAnalyticsEnabled.mockReturnValue(false);
  rememberCompletedTurn(scope, ["completed-without-consent"], "33333333-3333-4333-8333-333333333333");
  expect(readTaskOutcome(scope, assistantId)).toBeUndefined();
  expect(reportTaskOutcome(scope, assistantId, "no")).toBe(false);
  expect(captureAnalyticsEvent).not.toHaveBeenCalled();

  isAnalyticsEnabled.mockReturnValue(true);
  expect(readTaskOutcome(scope, "completed-without-consent")).toBeUndefined();
  expect(readTaskOutcome(scope, assistantId)).toBeNull();
  expect(reportTaskOutcome(scope, assistantId, "no")).toBe(true);
  expect(readTaskOutcome(scope, assistantId)).toBe("no");
  expect(captureAnalyticsEvent.mock.calls).toEqual([
    ["task_outcome_feedback", { turn_id: turnId, outcome: "no" }],
  ]);
});
