import assert from "node:assert/strict";
import { test } from "node:test";
import { draftToWrite, moveRouterModel, type RouterDraft } from "./auto-router-model";

const draft: RouterDraft = {
  name: "Writing",
  models: [
    { key: "a", model: { providerId: "one", modelId: "pro" }, tasks: ["Writing"], pending: "" },
    { key: "b", model: { providerId: "two", modelId: "pro" }, tasks: ["Editing"], pending: "" },
    { key: "c", model: { providerId: "one", modelId: "flash" }, tasks: ["Writing"], pending: "Summaries" },
  ],
};

test("moving a model to first place keeps its provider, tasks and unfinished task together through save", () => {
  const moved = moveRouterModel(draft, "c", 0);
  assert.deepEqual(draftToWrite(moved)?.models, [
    { providerId: "one", modelId: "flash", tasks: ["Writing", "Summaries"] },
    { providerId: "one", modelId: "pro", tasks: ["Writing"] },
    { providerId: "two", modelId: "pro", tasks: ["Editing"] },
  ]);
  assert.equal(moved.models[0], draft.models[2]);
  assert.deepEqual(moveRouterModel(moved, "c", 2), draft);
  assert.deepEqual(draft.models.map((row) => row.key), ["a", "b", "c"]);
});

test("a stale row, unchanged position or out-of-range position leaves the draft untouched", () => {
  assert.equal(moveRouterModel(draft, "removed", 1), draft);
  for (const position of [-1, 0, 1.5, 3, NaN]) assert.equal(moveRouterModel(draft, "a", position), draft);
});
