import { expect, test } from "bun:test";
import type { ActivationState, ActivationStep } from "@openwork/types/den/activation";
import { activationCardModel } from "../src/react-app/domains/cloud/activation/activation-model";

const focused = { onboardingImprovement: true };

function checklist(...steps: ActivationStep[]): ActivationState {
  return { dismissed: false, steps: [{ id: "first_response", done: true }, ...steps] };
}

function visible(state: ActivationState) {
  const model = activationCardModel(state, focused);
  if (model.presentation === "hidden") throw new Error("Expected a checklist");
  return model;
}

test("waits for the first answer and preserves hidden and dismissed presentation", () => {
  expect(activationCardModel(null, focused)).toEqual({ presentation: "hidden" });
  expect(activationCardModel({ dismissed: false, steps: [{ id: "first_response", done: false }] }, focused)).toEqual({ presentation: "hidden" });
  expect(activationCardModel(checklist(), { ...focused, hidden: true })).toEqual({ presentation: "hidden" });
  expect(activationCardModel({ ...checklist(), dismissed: true }, focused)).toMatchObject({ presentation: "next", next: "Connect an app" });
});

test("does not show or count invite, skill, or gateway administration for members", () => {
  const member = visible(checklist(
    { id: "invite_teammate", done: true, applicable: false },
    { id: "gateway_provider", done: false, lockedReason: "Your workspace owner manages AI Gateway" },
  ));
  expect(member).toMatchObject({ done: 1, total: 3, next: "Connect an app" });
  expect(member.rows.map((row) => row.id)).toEqual(["first_response", "connector", "own_provider"]);
  expect(member.rows[1]?.action).toEqual({ kind: "connect", label: "Connect" });
  expect(visible(checklist({ id: "invite_teammate", done: false })).rows.map((row) => row.id)).not.toContain("invite_teammate");
});

test("retains invitation as an action for permitted users and respects its optional state", () => {
  const invite: ActivationStep = { id: "invite_teammate", done: false, applicable: true };
  expect(visible(checklist(invite))).toMatchObject({ done: 1, total: 4, next: "Invite a teammate" });
  const solo = visible(checklist({ ...invite, optional: true }));
  expect(solo).toMatchObject({ done: 1, total: 3, next: "Connect an app" });
  expect(solo.rows[1]?.action).toEqual({ kind: "invite", label: "Invite" });
});

test("one provider row recognizes personal or team setup, but skips an inapplicable provider", () => {
  const own: ActivationStep = { id: "own_provider", done: true, applicable: true, detail: "Your key, on this device" };
  const gateway: ActivationStep = { id: "gateway_provider", done: true, detail: "A shared provider" };
  expect(visible(checklist(own, gateway)).rows.at(-1)).toMatchObject({ id: "own_provider", state: "done", line: own.detail, action: null });
  expect(visible(checklist(gateway)).rows.at(-1)).toMatchObject({ id: "own_provider", state: "done", line: "Models from your organization", action: null });
  const blocked: ActivationStep = { id: "own_provider", done: true, applicable: false, detail: "Your team manages models" };
  expect(visible(checklist(blocked, gateway)).rows.at(-1)).toMatchObject({ id: "own_provider", state: "done", line: "Models from your organization" });
  expect(visible(checklist(blocked))).toMatchObject({ done: 1, total: 2 });
  expect(activationCardModel(checklist(blocked, { id: "connector", done: true }), focused)).toEqual({ presentation: "hidden" });
});

test("leaves the legacy recipe unchanged when onboarding improvement is off", () => {
  const model = activationCardModel(checklist({ id: "invite_teammate", done: false, applicable: false, lockedReason: "Your workspace owner can invite people" }));
  expect(model).toMatchObject({ presentation: "full", done: 1, total: 6 });
  if (model.presentation === "hidden") throw new Error("Expected a checklist");
  expect(model.rows.map((row) => row.id)).toContain("gateway_provider");
  expect(model.rows[1]).toMatchObject({ id: "invite_teammate", state: "locked" });
});
