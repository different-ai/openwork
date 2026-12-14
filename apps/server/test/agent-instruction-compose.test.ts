import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendAgentInstructions,
  composeAgentInstructions,
  createInstructionSection,
} from "../src/opencode-plugins/agent-instruction-compose.js";

test("composition keeps the first nonempty section for each ID in encounter order", () => {
  const section = createInstructionSection;
  assert.deepEqual(composeAgentInstructions(
    null,
    [section("alpha", " \n "), section("zeta", "  First instruction.  ")],
    undefined,
    section("alpha", "Second instruction."),
    [
      section("zeta", "Ignore this replacement."),
      section("middle", "Third instruction."),
      section("middle", "Ignore this duplicate too."),
      section("alpha", "Ignore this later replacement."),
      section("unused", ""),
    ],
  ), ["First instruction.", "Second instruction.", "Third instruction."]);
});

test("append joins the winning bodies onto only the last system message", () => {
  const system = ["Keep this intact.", "Existing instructions."];
  appendAgentInstructions(
    system,
    createInstructionSection("one", "First addition."),
    [createInstructionSection("one", "Ignore this duplicate."), createInstructionSection("two", "Second addition.")],
  );
  assert.deepEqual(system, ["Keep this intact.", "Existing instructions.\n\nFirst addition.\n\nSecond addition."]);
});

test("append adds no leading separator to an empty system message or array", () => {
  const body = createInstructionSection("one", "New instructions.");
  const emptySystem: string[] = [];
  const emptyLast = ["Keep this intact.", ""];

  appendAgentInstructions(emptySystem, body);
  appendAgentInstructions(emptyLast, body);

  assert.deepEqual(emptySystem, ["New instructions."]);
  assert.deepEqual(emptyLast, ["Keep this intact.", "New instructions."]);
});

test("append leaves the system unchanged when no section has a body", () => {
  const system = ["Existing instructions.", ""];
  appendAgentInstructions(system, null, [createInstructionSection("one", " \n ")], undefined);
  assert.deepEqual(system, ["Existing instructions.", ""]);
});
