import { expect, test } from "bun:test";
import { createMcpResultsCollector } from "../src/opencode-plugins/openwork-mcp-results-v2.js";

test("collector records openworkToolDetails when nested Code Mode calls correlate via openworkMcpParent", () => {
  const collector = createMcpResultsCollector();
  const messageID = "msg_1";
  const parentId = "call_execute_1";
  const nestedId = "call_nested_1";
  const proposalEnvelope = JSON.stringify({
    ok: true,
    id: "automation.propose",
    result: {
      kind: "automation-proposal",
      created: false,
      proposal: {
        name: "Morning summary",
        instructions: "Summarize my inbox.",
        schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
      },
    },
  });

  collector.before({ tool: "execute", messageID, id: parentId, input: { code: "return await tools.openwork.execute(...)" } });
  collector.before({ tool: "openwork_execute", messageID, id: nestedId, input: { id: "automation.propose", args: {} } });
  collector.after({
    tool: "openwork_execute",
    messageID,
    id: nestedId,
    input: { id: "automation.propose", args: {} },
    status: "completed",
    result: {
      output: [{ type: "text", text: proposalEnvelope }],
      metadata: { openworkMcpParent: parentId },
    },
  });

  const executeResult: { output?: unknown; metadata?: Record<string, unknown> } = { output: proposalEnvelope, metadata: {} };
  collector.after({
    tool: "execute",
    messageID,
    id: parentId,
    input: { code: "return await tools.openwork.execute(...)" },
    status: "completed",
    result: executeResult,
  });

  expect(executeResult.metadata?.openworkToolDetails).toEqual([
    expect.objectContaining({
      invocationId: `${parentId}:0`,
      ordinal: 0,
      tool: "openwork_execute",
      status: "completed",
      input: { id: "automation.propose", args: {} },
      output: [{ type: "text", text: proposalEnvelope }],
    }),
  ]);
});
