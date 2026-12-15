import { expect, test } from "bun:test";
import { automationAttentionHint } from "../src/react-app/domains/automations/automation-format";

const blocked = { automation: { state: "needs_attention", name: "Update deals", needsAttentionReason: { message: "Connect your CRM." } } };
const active = { automation: { ...blocked.automation, state: "active" } };

test("clear the indicator as soon as the task is active again", () => {
  expect(automationAttentionHint([])).toBeUndefined();
  expect(automationAttentionHint([active])).toBeUndefined();
});

test("explain a single blocked task or count multiple blocked tasks", () => {
  expect(automationAttentionHint([active, blocked])).toBe("Update deals: Connect your CRM.");
  expect(automationAttentionHint([{ automation: { ...blocked.automation, needsAttentionReason: null } }])).toBe("Update deals: Needs attention");
  expect(automationAttentionHint([blocked, active, blocked])).toBe("2 automations need attention");
});
