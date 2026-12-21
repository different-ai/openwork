import { expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QuestionTool } from "../src/components/tools/question"
import type { QuestionToolPart } from "../src/lib/build-in-tools"

const stopped = {
  type: "tool-question",
  toolCallId: "call_question",
  state: "output-error",
  errorText: "The user dismissed this question",
  input: { questions: [{ header: "Format", question: "How should we share the release plan?", options: [{ label: "Video", description: "Video" }] }] },
} as QuestionToolPart

test("a question that was skipped or stopped reads as not answered, never as a failure", () => {
  const html = renderToStaticMarkup(createElement(QuestionTool, { part: stopped }))
  expect(html).toContain("data-unanswered-question")
  expect(html).toContain("Not answered · How should we share the release plan?")
  expect(html).not.toContain("failed")
  expect(html).not.toContain("couldn")
})
