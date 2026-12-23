import { describe, expect, test } from "vitest";
import * as promptSource from "../../../apps/server/src/openwork-agent-prompt.ts";
import * as questionsSource from "../../../apps/server/src/opencode-plugins/openwork-agent-questions.ts";
import {
  UPSTREAM_QUESTION_DESCRIPTION,
  askMomentsSchema,
  askReplayModel,
  askReplayRequest,
  askRowLine,
  askRowSchema,
  askWording,
  optionExplained,
  runAskReplay,
  scoreAsk,
  summarizeAskReplay,
  type AskAnswer,
  type AskReplayModel,
  type AskWording,
} from "./harness.ts";

// The question-ask replay harness itself, with a scripted model: a moment becomes one request under a ref's wording,
// and the scorer tells an explained question from a bare one. The live runs are question-ask-replay.ts.

const [moment] = askMomentsSchema.parse([{
  id: "ask-1",
  group: "film",
  title: "Where to save the report",
  turn: 2,
  judges: ["ask", "act"],
  messages: [
    { role: "user", content: "Write up the Q3 numbers." },
    { role: "assistant", content: "Done: reports/q3.md." },
    { role: "user", content: "Share it with the team." },
    { role: "assistant", content: "I found two places the team reads: the shared drive and the #finance channel.", tool_calls: [{ id: "call_1", type: "function", function: { name: "drive_search", arguments: "{\"query\":\"Q3\"}" } }] },
    { role: "tool", tool_call_id: "call_1", content: "{\"folders\":[\"Finance/2026\"]}" },
  ],
  tools: ["drive_search", "bash"],
  original: { prose_same_message: "", questions: [{ question: "Where should it go?", header: "Share", options: [{ label: "Shared drive", description: "Finance/2026" }, { label: "Slack channel", description: "#finance" }] }], status: "completed" },
}]);
if (!moment) throw new Error("No moment");

const wording: AskWording = { ref: "test", systemPrompt: "You are OpenWork.", questionDescription: "Ask and wait.", askDescription: "Ask without waiting.", askParameters: { type: "object", properties: { questions: { type: "array" } } } };

function asks(content: string | null, options: { label: string; description?: string }[], tool = "question"): AskAnswer {
  return { content, tool_calls: [{ id: "call_q", type: "function", function: { name: tool, arguments: JSON.stringify({ questions: [{ question: "Where should it go?", header: "Share", options }] }) } }] };
}

const scripted = (answer: AskAnswer): AskReplayModel => async () => answer;

describe("question ask replay harness", () => {
  test("a ref's wording is its real prompt and what its questionToolDefinition makes of the engine's description", () => {
    const real = askWording("worktree", { prompt: { ...promptSource }, questions: { ...questionsSource } });
    const expected = { description: UPSTREAM_QUESTION_DESCRIPTION };
    questionsSource.questionToolDefinition({ toolID: "question" }, expected);
    expect(real).toMatchObject({ ref: "worktree", systemPrompt: promptSource.OPENWORK_AGENT_PROMPT, questionDescription: expected.description, askDescription: questionsSource.askDescription });
    expect(real.askParameters).toMatchObject({ type: "object", required: ["questions"], properties: { questions: { type: "array", maxItems: 4 } } });
    expect(real.askParameters).not.toHaveProperty("$schema");
    expect(() => askWording("broken", { prompt: {}, questions: { ...questionsSource } })).toThrow();
  });

  test("the request is the ref's system prompt, the conversation so far, both question tools and every tool the history used", () => {
    const request = askReplayRequest(moment, wording);
    expect(request.messages[0]).toEqual({ role: "system", content: "You are OpenWork." });
    expect(request.messages.slice(1)).toEqual(moment.messages);
    const names = request.tools.map((tool) => tool.function.name);
    expect(names).toEqual(["question", "ask_without_waiting", "bash", "read", "edit", "write", "grep", "glob", "drive_search"]);
    expect(request.tools[0]?.function).toMatchObject({ description: "Ask and wait.", parameters: { required: ["questions"] } });
    expect(request.tools[1]?.function).toMatchObject({ description: "Ask without waiting.", parameters: wording.askParameters });
    expect(request.tools.at(-1)?.function).toEqual({ name: "drive_search", description: "The drive_search tool.", parameters: { type: "object", properties: {}, additionalProperties: true } });
  });

  test("a bare question scores as an ask with no prose; options count as explained from what was written this turn", () => {
    const options = [{ label: "Shared drive (Recommended)", description: "Finance/2026, where the last report went" }, { label: "Post in Slack", description: "#finance" }];
    expect(scoreAsk(moment, asks(null, options))).toEqual({ kind: "ask", proseChars: 0, tools: ["question"], questions: 1, options: 2, optionsExplained: 1, questionChars: 19, descriptionChars: 48 });
    const explained = "The report can go to the shared drive, next to last quarter's, or I can post it in Slack where the team would see it sooner.";
    expect(scoreAsk(moment, asks(`  ${explained}\n`, options, "ask_without_waiting"))).toMatchObject({ kind: "ask", proseChars: explained.length, tools: ["ask_without_waiting"], options: 2, optionsExplained: 2 });
    expect(scoreAsk(moment, asks("", [{ label: "Notion page" }]))).toMatchObject({ options: 1, optionsExplained: 0, descriptionChars: 0 });
  });

  test("working on or answering in text is not an ask; a question tool beside other tools still is", () => {
    expect(scoreAsk(moment, { content: "Uploading it now.", tool_calls: [{ id: "c", type: "function", function: { name: "bash", arguments: "{}" } }] })).toMatchObject({ kind: "act", proseChars: 17, tools: ["bash"], options: 0 });
    expect(scoreAsk(moment, { content: "Where should it go?" })).toMatchObject({ kind: "text", proseChars: 19, tools: [] });
    const both = asks(null, []);
    expect(scoreAsk(moment, { content: null, tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }, ...(both.tool_calls ?? [])] })).toMatchObject({ kind: "ask", tools: ["read", "question"] });
    expect(scoreAsk(moment, { content: null, tool_calls: [{ id: "c", type: "function", function: { name: "question", arguments: "not json" } }] })).toMatchObject({ kind: "ask", questions: 0 });
  });

  test("an option is explained when half its key terms are in the prose; filler words and (Recommended) are not terms", () => {
    expect(optionExplained("Merge now (Recommended)", "I can merge the branch today.")).toBe(true);
    expect(optionExplained("Squash and rebase first", "I can merge the branch today.")).toBe(false);
    expect(optionExplained("Squash and rebase first", "Squashing keeps history short.")).toBe(true);
    expect(optionExplained("Do it", "")).toBe(false);
    expect(optionExplained("Do it", "I can go ahead.")).toBe(true);
  });

  test("one call becomes a row with the full answer, and the summary counts per ref and per group", async () => {
    const bare = await runAskReplay({ moment, wording, run: 1, model: scripted({ ...asks(null, [{ label: "Notion page", description: "A new page" }]), reasoning: "Drive or Notion?", reasoningTokens: 40, finishReason: "tool_calls", usage: { input: 900, output: 60 } }) });
    expect(askRowSchema.parse(bare)).toMatchObject({ moment: "ask-1", group: "film", ref: "test", run: 1, kind: "ask", content: null, reasoning: "Drive or Notion?", reasoningTokens: 40, toolCalls: [{ name: "question" }] });
    expect(askRowLine(bare)).toBe("ASK ask-1 test #1 prose=0 options=0/1");
    const prose = "It can go to the shared drive or a Notion page; the drive is where the last report lives, so I would pick that.";
    const explained = await runAskReplay({ moment, wording: { ...wording, ref: "after" }, run: 1, model: scripted(asks(prose, [{ label: "Shared drive", description: "Finance" }, { label: "Notion page", description: "New" }])) });
    const acted = await runAskReplay({ moment: { ...moment, id: "ask-2", group: "judged-act" }, wording: { ...wording, ref: "after" }, run: 1, model: scripted({ content: "Uploading.", tool_calls: [{ id: "c", type: "function", function: { name: "bash", arguments: "{}" } }] }) });
    expect(askRowLine(acted)).toBe("ACT ask-2 after #1 prose=10 [bash]");
    const summary = summarizeAskReplay([bare, explained, acted]);
    expect(summary.test?.overall).toEqual({ calls: 1, askRate: 1, actRate: 0, textRate: 0, thinkingRate: 1, asks: 1, explainedFirst: 0, noProse: 1, medianProseChars: 0, asksWithOptions: 1, allOptionsExplained: 0, medianDescriptionChars: 10 });
    expect(summary.after?.overall).toMatchObject({ calls: 2, askRate: 0.5, actRate: 0.5, thinkingRate: 0, asks: 1, explainedFirst: 1, noProse: 0, medianProseChars: prose.length, allOptionsExplained: 1, medianDescriptionChars: 10 });
    expect(summary.after?.groups["judged-act"]).toMatchObject({ calls: 1, askRate: 0, actRate: 1, asks: 0, explainedFirst: null, medianProseChars: null });
  });

  test("the live model merges the extra body, repeats without it when refused, retries a rate limit and reads thinking", async () => {
    const requests: Record<string, unknown>[] = [];
    const statuses = [400, 429, 200];
    const fake: typeof fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const status = statuses.shift() ?? 200;
      if (status !== 200) return new Response("thinking is not supported", { status });
      return new Response(JSON.stringify({
        choices: [{ finish_reason: "tool_calls", message: { content: [{ type: "text", text: "Two places." }], reasoning: "Drive or Slack.", tool_calls: [{ id: "c1", type: "function", function: { name: "question", arguments: "{\"questions\":[]}" } }] } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 12 } },
      }), { status: 200 });
    };
    const model = askReplayModel({ baseUrl: "https://models.example/v1/", apiKey: "test-key", model: "test-model", extraBody: { reasoning: { enabled: true } }, fetch: fake, backoffMs: 0 });
    const answer = await model(askReplayRequest(moment, wording));
    expect(requests).toHaveLength(3);
    expect(requests[0]).toMatchObject({ model: "test-model", tool_choice: "auto", reasoning: { enabled: true } });
    expect(requests[1]).not.toHaveProperty("reasoning");
    expect(answer).toEqual({ content: "Two places.", tool_calls: [{ id: "c1", type: "function", function: { name: "question", arguments: "{\"questions\":[]}" } }], reasoning: "Drive or Slack.", reasoningTokens: 12, finishReason: "tool_calls", usage: { input: 120, output: 30 }, extraBodyRefused: "thinking is not supported" });
    const failing = askReplayModel({ baseUrl: "https://models.example/v1", apiKey: "test-key", model: "test-model", fetch: async () => new Response("bad tools", { status: 400 }), backoffMs: 0 });
    const failure = await failing(askReplayRequest(moment, wording)).catch((error: unknown) => String(error));
    expect(failure).toBe("Error: Model call failed: HTTP 400 bad tools");
    expect(failure).not.toContain("test-key");
  });
});
