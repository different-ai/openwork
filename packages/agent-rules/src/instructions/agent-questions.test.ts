import assert from "node:assert/strict";
import test from "node:test";
import { QUESTION, questionDescription, questionToolDefinition } from "./agent-questions.ts";

test("the shared native question metadata matches the Desktop override", () => {
  assert.equal(QUESTION, "question");
  const tool = { description: "Upstream question description" };
  questionToolDefinition({ toolID: QUESTION }, tool);
  assert.equal(tool.description, questionDescription);
});
