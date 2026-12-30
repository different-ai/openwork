import { expect, test } from "bun:test";
import { createMcpResultsCollector } from "../src/opencode-plugins/openwork-mcp-results-v2.js";

test("parallel app calls attach results and errors to the original chat steps in call order", () => {
  const collector = createMcpResultsCollector();
  const outer = { tool: "execute", messageID: "message", id: "script" };
  const first = { tool: "openwork-cloud_create_app", messageID: outer.messageID, id: "first", input: { title: "Board" } };
  const second = { ...first, id: "second", input: { title: "Calendar" } };
  collector.before(outer);
  collector.before(first, outer.id);
  collector.before(second, outer.id);
  collector.after({ ...second, status: "completed", result: { output: { title: "Calendar" } } }, outer.id);
  collector.after({ ...first, status: "error", error: "Board unavailable" }, outer.id);
  const result = { metadata: {} };
  collector.after({ ...outer, input: {}, status: "completed", result });
  expect(result.metadata).toMatchObject({
    openworkMcpResults: [
      { input: first.input, status: "error", error: "Board unavailable" },
      { input: second.input, status: "completed", output: { title: "Calendar" } },
    ],
    openworkToolDetails: [
      { invocationId: "script:0", ordinal: 0, input: first.input, status: "error", error: "Board unavailable" },
      { invocationId: "script:1", ordinal: 1, input: second.input, status: "completed", output: { title: "Calendar" } },
    ],
  });
});

test("a large automation proposal reaches its review card whole while other large results stay clipped", () => {
  const collector = createMcpResultsCollector();
  const outer = { tool: "execute", messageID: "message", id: "script" };
  const proposal = [{ type: "text", text: JSON.stringify({ ok: true, id: "automation.propose",
    result: { proposal: { name: "Weekly digest", instructions: "Summarize the week. ".repeat(2_500) } } }) }];
  const propose = { tool: "openwork.execute", messageID: outer.messageID, id: "propose", input: { id: "automation.propose" } };
  const read = { tool: "openwork.execute", messageID: outer.messageID, id: "read", input: { id: "files.read" } };
  collector.before(outer);
  collector.before(propose, outer.id);
  collector.before(read, outer.id);
  collector.after({ ...propose, status: "completed", result: { content: proposal } }, outer.id);
  collector.after({ ...read, status: "completed", result: { output: "line\n".repeat(10_000) } }, outer.id);
  const result: { metadata: Record<string, unknown> } = { metadata: {} };
  collector.after({ ...outer, input: {}, status: "completed", result });
  expect(JSON.stringify(proposal).length).toBeGreaterThan(48 * 1_024);
  expect(result.metadata.openworkToolDetails).toMatchObject([
    { tool: "openwork_execute", status: "completed", output: proposal },
    { tool: "openwork_execute", status: "completed", truncated: true },
  ]);
});

test("a workspace App can use the remaining script budget without expanding ordinary tool previews", () => {
  const collector = createMcpResultsCollector();
  const outer = { tool: "execute", messageID: "message", id: "script" };
  collector.before(outer);
  for (const size of [80_000, 1_024 * 1_024]) {
    const call = { tool: "board.show_items", messageID: outer.messageID, id: String(size), input: {} };
    const output = { rows: "a".repeat(size) };
    const openworkMcpResult = { content: [], structuredContent: output, _meta: { ui: { resourceUri: "ui://board/items" } } };
    collector.before(call, outer.id);
    collector.after({ ...call, status: "completed", result: { output, metadata: { openworkMcpResult } } }, outer.id);
  }
  const result: { metadata: Record<string, unknown> } = { metadata: {} };
  collector.after({ ...outer, input: {}, status: "completed", result });
  expect(result.metadata.openworkMcpResults).toHaveLength(1);
  expect(result.metadata.openworkMcpResults).toMatchObject([
    { tool: "board_show_items", output: { structuredContent: { rows: "a".repeat(80_000) } } },
  ]);
  expect(result.metadata.openworkToolDetails).toMatchObject([{ truncated: true }, { truncated: true }]);
  expect(JSON.stringify(result.metadata).length).toBeLessThan(1_024 * 1_024);
});
