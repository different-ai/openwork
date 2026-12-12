import { expect, test } from "bun:test";
import type { DynamicToolUIPart, UIMessage } from "ai";
import { appCreationRuns } from "../src/react-app/domains/apps/app-creation-progress";

const SEARCH = "script:app:openwork-cloud_search_capabilities:0";
const CREATE = "script:app:openwork-cloud_create_app:0";

function script(code = 'const found = await tools["openwork-cloud"].search_capabilities({ query: "revenue" });\nreturn await tools["openwork-cloud"].create_app({ title: "Revenue pulse", reactSource: "" });', toolCallId = "script"): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "execute",
    toolCallId,
    state: "input-streaming",
    input: { code },
    callProviderMetadata: { openwork: { codeMode: { calls: [] } } },
  };
}
function inner(toolCallId: string, toolName: string, input: Record<string, unknown>): DynamicToolUIPart {
  return { type: "dynamic-tool", toolName, toolCallId, state: "input-available", input };
}
const search = inner(SEARCH, "openwork-cloud_search_capabilities", { query: "revenue" });
const create = inner(CREATE, "openwork-cloud_create_app", { title: "Revenue pulse", reactSource: "" });

function turn(...parts: DynamicToolUIPart[]): UIMessage[] {
  return [{ id: "reply", role: "assistant", parts }];
}

test("one script that searches then builds keeps a single artifact row with one identity while it runs", () => {
  const phases = [
    turn(script()),
    turn(script(), search),
    turn(script(), search, create),
  ];
  const rows = phases.map((messages) => appCreationRuns(messages, true).map((run) => run.id));
  expect(rows).toEqual([["script"], ["script"], ["script"]]);
  for (const messages of phases) {
    const steps = appCreationRuns(messages, true)[0]?.executions?.map((part) => part.toolCallId);
    expect(steps).toEqual(["script"]);
  }
});

test("a search in its own script and the build that follows stay one artifact row with one identity", () => {
  const lookup = script('return await tools["openwork-cloud"].search_capabilities({ query: "revenue" });', "lookup");
  const found = inner("lookup:app:openwork-cloud_search_capabilities:0", "openwork-cloud_search_capabilities", { query: "revenue" });
  const phases = [
    turn(lookup, found, script()),
    turn(lookup, found, script(), create),
  ];
  const rows = phases.map((messages) => appCreationRuns(messages, true).map((run) => run.id));
  expect(rows[0]).toHaveLength(1);
  expect(rows[1]).toEqual(rows[0]);
});

test("a finished script that only searched leaves no artifact row behind", () => {
  const finished: DynamicToolUIPart = { ...script(), state: "output-available", output: "[]" };
  const found: DynamicToolUIPart = { ...search, state: "output-available", output: "[]" };
  expect(appCreationRuns(turn(finished, found), false)).toEqual([]);
});
