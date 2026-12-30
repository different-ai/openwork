import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { automationRuntimeKnowledge } from "../src/automation-runtime-knowledge.js";
import extensionsPlugin from "../src/opencode-plugins/openwork-extensions-preview.js";

const resultSchema = z.object({
  ok: z.literal(true),
  result: z.object({ created: z.literal(false), limitation: z.string() }),
});

test("the agent is told where to turn an Automation on without naming a button", async () => {
  const plugin = await extensionsPlugin.server();
  try {
    const output = await plugin.tool.openwork_execute.execute({
      id: "automation.propose",
      args: { name: "Morning digest", instructions: "Summarize unread messages.", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 } },
    }, {});
    const { result: { limitation } } = resultSchema.parse(JSON.parse(output));
    assert.match(limitation, /not on yet/);
    assert.match(limitation, /opens the card/);
    assert.match(limitation, /never name a button/);
    for (const text of [limitation, automationRuntimeKnowledge("local")]) assert.doesNotMatch(text, /review and create/);
  } finally {
    plugin.dispose();
  }
});
