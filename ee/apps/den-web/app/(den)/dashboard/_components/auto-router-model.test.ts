import assert from "node:assert/strict";
import { test } from "node:test";
import { autoRouterWriteSchema } from "@openwork/types/den/auto-router";
import { draftToWrite, nextPriority, renumberPriorities, routerToDraft, type RouterDraft } from "./auto-router-model";

const draft: RouterDraft = {
  name: "Writing",
  models: [
    { key: "a", model: { providerId: "one", modelId: "pro" }, priority: "1000", tasks: ["Writing"], pending: "" },
    { key: "b", model: { providerId: "two", modelId: "pro" }, priority: "2000", tasks: ["Editing"], pending: "" },
    { key: "c", model: { providerId: "one", modelId: "flash" }, priority: "1001", tasks: ["Writing"], pending: "Summaries" },
  ],
};

test("an inserted priority keeps exact values, providers and unfinished tasks through save", () => {
  assert.deepEqual(draftToWrite(draft)?.models, [
    { providerId: "one", modelId: "pro", priority: 1000, tasks: ["Writing"] },
    { providerId: "one", modelId: "flash", priority: 1001, tasks: ["Writing", "Summaries"] },
    { providerId: "two", modelId: "pro", priority: 2000, tasks: ["Editing"] },
  ]);
  assert.deepEqual(draft.models.map((row) => row.key), ["a", "b", "c"]);
});

test("defaults and renumbering leave gaps without changing priority order", () => {
  assert.equal(routerToDraft(null, () => "a").models[0].priority, "10");
  assert.equal(nextPriority(draft.models), "2010");
  const spaced = renumberPriorities(draft);
  assert.deepEqual(spaced.models.map((row) => [row.key, row.priority]), [["a", "10"], ["c", "20"], ["b", "30"]]);
  assert.equal(spaced.models[1].pending, "Summaries");
  assert.equal(nextPriority(spaced.models), "40");
});

test("invalid or duplicate priorities cannot be saved", () => {
  for (const priority of ["", "0", "-1", "1.5", "1e2", "100000", "02000"]) {
    const models = draft.models.map((row) => row.key === "c" ? { ...row, priority } : row);
    assert.equal(draftToWrite({ ...draft, models }), null, priority);
  }
});

test("the API accepts legacy order or a complete set of unique priorities", () => {
  const models = draft.models.map((row) => ({ ...row.model, tasks: row.tasks }));
  const valid = (priorities: (number | undefined)[]) => autoRouterWriteSchema.safeParse({
    name: draft.name, models: models.map((row, index) => ({ ...row, priority: priorities[index] })),
  }).success;
  assert.equal(valid([]), true);
  assert.equal(valid([1000, 2000, 1001]), true);
  for (const priorities of [[1, 2], [1, 2, 1], [0, 2, 3], [1.1, 2, 3], [100000, 2, 3]]) assert.equal(valid(priorities), false);
});

test("an editor without priority controls can still send the legacy list format", () => {
  const legacy = renumberPriorities(draft);
  const saved = draftToWrite(legacy, [], false);
  assert.deepEqual(saved?.models.map((row) => row.modelId), ["pro", "flash", "pro"]);
  assert.equal(saved?.models.some((row) => "priority" in row), false);
});

test("an append never silently takes precedence at the upper limit", () => {
  const last = { ...draft.models[0], priority: "99998" };
  assert.equal(nextPriority([last]), "99999");
  assert.equal(nextPriority([{ ...last, priority: "99999" }]), "");
});
