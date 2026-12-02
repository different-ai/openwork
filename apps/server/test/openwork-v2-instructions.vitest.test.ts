import { expect, test } from "vitest";
import { buildOpenWorkV2Instructions } from "../src/opencode-v2-instructions.js";
import { connectionQuestionsSupported, OPENWORK_CONNECTION_QUESTION_FLOW } from "../src/openwork-agent-prompt.js";

test("the instructions are plain Markdown that says each rule once", () => {
  const signedOut = buildOpenWorkV2Instructions(false);
  expect(signedOut.startsWith("You are OpenWork.")).toBe(true);
  expect(signedOut).toContain("OpenWork Connect is not connected for this request.");
  expect(signedOut).not.toContain("Use the Code Mode catalog");
  const connected = buildOpenWorkV2Instructions(true);
  expect(connected).toContain("Use the Code Mode catalog and search()");
  expect(connected).not.toContain("is not connected");
  expect(connected).not.toContain("openwork-cloud_");
  expect(connected.length).toBeLessThan(4_500);
});

test("situational guidance comes from the tools that need it", () => {
  const text = buildOpenWorkV2Instructions(true);
  for (const moved of ["header exactly", "calendar schedule", "everyHours", "browser_tabs", "fill_from", "Behavior memory"]) expect(text).not.toContain(moved);
  expect(text).toContain("call openwork_context and follow its connection instructions");
  expect(text).toContain("openwork_execute automation.propose");
});

test("organization instructions still come last", () => {
  expect(buildOpenWorkV2Instructions(false, "Answer in French.").endsWith("## Organization instructions\n\nAnswer in French.")).toBe(true);
});

test("openwork_context carries the connection question flow only where the app supports it", () => {
  expect(OPENWORK_CONNECTION_QUESTION_FLOW).toContain('header exactly "Connection"');
  expect(OPENWORK_CONNECTION_QUESTION_FLOW).toContain('"Connect <connectionName> to continue?"');
  expect(connectionQuestionsSupported({ context: { features: { connectionQuestions: true } } })).toBe(true);
  expect(connectionQuestionsSupported({ context: { features: {} } })).toBe(false);
  expect(connectionQuestionsSupported({ context: null })).toBe(false);
});
