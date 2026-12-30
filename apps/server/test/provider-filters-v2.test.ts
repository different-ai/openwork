import assert from "node:assert/strict";
import { test } from "node:test";
import filters from "../src/opencode-plugins/openwork-provider-filters-v2.js";

test("a model without tool support can send a chat without changing another model's tools", async () => {
  const model = { providerID: "local", id: "qwen" };
  type Request = { model: typeof model; tools: Record<string, unknown> };
  const hooks = new Set<(event: Request) => void>();
  const stop = await filters.setup({
    options: { modelsWithoutTools: [model] },
    model: { transform: async () => ({ async dispose() {} }) },
    session: {
      async hook(name, callback) {
        assert.equal(name, "context");
        hooks.add(callback);
        return { async dispose() { hooks.delete(callback); } };
      },
    },
  });

  const send = (selected: typeof model) => {
    const event = { model: selected, tools: { read: {}, write: {} } };
    for (const hook of hooks) hook(event);
    return Object.keys(event.tools);
  };
  assert.deepEqual(send(model), []);
  assert.deepEqual(send({ ...model, providerID: "other" }), ["read", "write"]);
  assert.deepEqual(send({ ...model, id: "qwen-coder" }), ["read", "write"]);
  assert.deepEqual(send(model), []);
  await stop();
  assert.equal(hooks.size, 0);
});
