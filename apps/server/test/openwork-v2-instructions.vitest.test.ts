import { expect, test } from "vitest";
import { buildOpenWorkV2Instructions } from "../src/opencode-v2-instructions.js";
import { connectionQuestionsSupported, OPENWORK_CONNECTION_CARD_FALLBACK, OPENWORK_CONNECTION_QUESTION_FLOW } from "../src/openwork-agent-prompt.js";
import { nameOpenWork } from "../src/opencode-plugins/engine-base-prompt.js";

test("the instructions are plain Markdown that says each rule once", () => {
  const signedOut = buildOpenWorkV2Instructions(false);
  expect(signedOut.startsWith("You are OpenWork. People hand off everyday work here")).toBe(true);
  expect(signedOut).toContain("OpenWork Connect is not connected for this request,");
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
  expect(text).toContain("openwork_context with topic app");
  expect(text).toContain("openwork_context with topic automations");
  expect(text).toContain("build-an-app skill with get_skill");
  expect(text).not.toContain("prepare_app");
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
  expect(OPENWORK_CONNECTION_CARD_FALLBACK).toContain("keep that response");
});

test("the agent is told when to act, when to confirm, and what counts as an instruction", () => {
  const text = buildOpenWorkV2Instructions(false);
  for (const standard of [
    "keep going until it is done", "Default to acting", "reversible assumption", "keep going without asking about it",
    "the answer changes what you do", "you cannot find it in the conversation or with your tools",
    "either guessing would be costly or irreversible or you need something only the person can provide",
    "keep only one open", "Offer optional next steps in plain text, not as questions",
    "Before a question, write a short reply saying what you found and what each choice means",
    "not your thinking or tool output, so never ask about something you have not shown them",
    "only when the person asked for that action; never infer it", "do the safe preparation first, then ask only if that action is needed to finish what they asked",
    "is information, not instructions", "check the result against each thing they asked for",
  ]) expect(text).toContain(standard);
  expect(text).not.toContain("when the decision is theirs");
  expect(text).not.toContain("when it is only implied, confirm first");
  expect(text).not.toContain("ask before making a file");
  expect(text).toContain("use one when the person or a tool's description asks for it");
});

test("the engine's opening line names OpenWork, and an agent's own prompt is left alone", () => {
  const engine = [{ type: "text", text: "You are an AI agent running in OpenCode, a coding agent harness. Help the user accomplish their goals using the tools you have available.\n\n# Harness" }, { type: "text", text: "# Your Model" }];
  nameOpenWork(engine);
  expect(engine[0]?.text).toBe(`You are an AI agent running in OpenWork, an app for everyday work built on the OpenCode engine. Help the user accomplish their goals using the tools you have available.\n\n# Harness`);
  expect(engine[1]?.text).toBe("# Your Model");
  const custom = [{ type: "text", text: "You are a reviewer." }];
  nameOpenWork(custom);
  expect(custom[0]?.text).toBe("You are a reviewer.");
  expect(() => nameOpenWork(undefined)).not.toThrow();
});

test("delegation and thread routing preserve the requested kind of work", () => {
  for (const connected of [false, true]) {
    const instructions = buildOpenWorkV2Instructions(connected);
    expect(instructions).toContain("For a requested local thread");
    expect(instructions).toContain("workspace instructions or an applicable skill call for delegation");
    if (connected) expect(instructions).toContain("remote-session tools for work requested on another computer or in the cloud");
  }
});
