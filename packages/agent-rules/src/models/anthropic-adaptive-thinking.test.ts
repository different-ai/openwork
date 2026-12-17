import assert from "node:assert/strict";
import test from "node:test";
import { resolveLegacyThinkingRewrite } from "./anthropic-adaptive-thinking.ts";

test("rewrites legacy thinking only for family-first Claude 5 and newer", () => {
  const thinking = { type: "enabled", budgetTokens: 16001 };
  for (const id of ["claude-opus-5", "claude-sonnet-5.5", "global.anthropic.CLAUDE-HAIKU-5-5", "claude-fable-6@preview"]) {
    assert.deepEqual(resolveLegacyThinkingRewrite(id, thinking), {
      thinking: { type: "adaptive" },
      defaultEffort: "max",
    }, id);
  }
  for (const id of ["claude-3-7-sonnet", "claude-haiku-4-5", "claude-opus-4-6", "claude-5-sonnet", "claude-opus-5x", "gpt-5"]) {
    assert.equal(resolveLegacyThinkingRewrite(id, thinking), undefined, id);
  }
  assert.deepEqual(thinking, { type: "enabled", budgetTokens: 16001 });
});

test("defaults to high for budgets at or below 16000 or with no numeric budget", () => {
  for (const budgetTokens of [15999, 16000, undefined, "16001"]) {
    assert.deepEqual(resolveLegacyThinkingRewrite("claude-opus-5", { type: "enabled", budgetTokens }), {
      thinking: { type: "adaptive" },
      defaultEffort: "high",
    });
  }
});

test("leaves existing adaptive, disabled, and malformed thinking alone", () => {
  for (const thinking of [undefined, null, [], "enabled", {}, { type: "adaptive" }, { type: "disabled" }]) {
    assert.equal(resolveLegacyThinkingRewrite("claude-opus-5", thinking), undefined);
  }
});
