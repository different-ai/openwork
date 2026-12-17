import { expect, test } from "bun:test";
import { askDescription, askFormDescription, questionToolDefinition, questionWritingGuidance } from "../src/opencode-plugins/openwork-agent-questions";
import { OpenWorkCapabilitiesKnowledge } from "../src/opencode-plugins/openwork-capabilities-knowledge";
import nativeContext from "../src/opencode-plugins/openwork-context-v2";

const upstreamDescription = "Use this tool to gather user preferences or requirements and get decisions on implementation choices.";

test("legacy and v2 replace the native question description without replacing the tool", async () => {
  const hooks = await OpenWorkCapabilitiesKnowledge();
  const question = { description: upstreamDescription };
  await hooks["tool.definition"]({ toolID: "question" }, question);
  expect(question.description).toStartWith("Collect a necessary answer, not an action.");
  expect(question.description).toContain(questionWritingGuidance);
  expect(question.description).not.toContain(upstreamDescription);
  for (const note of ['"Type your own answer"', "multiple: true", '"(Recommended)"', "When the Connection flow applies, follow it exactly"]) {
    expect(question.description).toContain(note);
  }

  const execute = () => {};
  const nativeQuestion = { description: upstreamDescription, execute };
  const stop = await nativeContext.setup({
    options: { url: "http://127.0.0.1", token: "test" },
    tool: {
      async hook() { return { async dispose() {} }; },
      async transform(callback) {
        callback({ add: tool => expect(tool.name).not.toBe("question"), update(id, edit) {
          expect(id).toBe("question");
          edit(nativeQuestion);
        } });
        return { async dispose() {} };
      },
    },
  });
  await stop();
  expect(nativeQuestion.description).toBe(question.description);
  expect(nativeQuestion.execute).toBe(execute);

  const other = { description: "Read" };
  questionToolDefinition({ toolID: "read" }, other);
  expect(other.description).toBe("Read");
});

test("question tools share the act-first policy and only ask about real blockers", () => {
  for (const rule of [
    "Default to acting", "reversible assumption", "keep going without asking about it",
    "the answer changes what you do", "you cannot find it in the conversation or with your tools",
    "either a wrong guess would be costly or irreversible or you need", "only the person can provide",
    "offer optional next steps in plain text", "one question card open at a time", "Batch related decisions",
    "with the recommended one first", "not tool output or your thinking",
    "Explain before you ask", "In the same reply, before the question", "what you found, what each choice means and which you recommend",
    "Never ask about something you have not shown them", "never name an option, term or plan your reply has not explained",
    "Keep the question and each option short", "the explanation belongs in the reply, not in option descriptions",
    "you can check the result", "verify the result yourself", "Don't request a reply",
    "Never collect passwords, keys or other private values in a question",
  ]) expect(questionWritingGuidance).toContain(rule);
  expect(questionWritingGuidance).not.toContain("a secret");
  expect(askDescription).toStartWith("Collect a necessary answer, not an action.");
  expect(askDescription).toContain(questionWritingGuidance);
  expect(askFormDescription).toContain(questionWritingGuidance);
  expect(askDescription).toContain("Keep working on independent parts; use question if nothing useful can continue");
  expect(askDescription).not.toContain("never end your turn on a question");
});
