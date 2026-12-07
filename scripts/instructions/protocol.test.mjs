import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const protocol = JSON.parse(readFileSync(new URL("../../evals/instructions/protocol.json", import.meta.url), "utf8"));

test("registered design names tasks, independent grading, a prune rule and all 18 trials", () => {
  assert.equal(Object.keys(protocol.conditions).length * protocol.tasks.length * protocol.replicatesPerConditionPerTask, 18);
  assert.equal(protocol.rubric.total, Object.values(protocol.rubric.automated).reduce((a, b) => a + b) + Object.values(protocol.rubric.independentJudge).reduce((a, b) => a + b));
  assert.ok(protocol.tasks.every(task => task.stressCases.length >= 8));
  assert.match(protocol.pruneRule, /at least 2\/10/);
  assert.match(protocol.isolation.join("\n"), /identical non-text tree hashes/);
  assert.equal(protocol.status, "registered-not-run");
  assert.equal(protocol.results, null);
});
