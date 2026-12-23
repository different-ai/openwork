import { QUESTION, questionDescription } from "@openwork/agent-rules/instructions/agent-questions"

// The pinned OpenCode SDK registers exactly this non-Code Mode tool. Leave its
// executor intact: it checks the question policy and opens a session-owned form.
export function isNativeQuestionTool(tool) {
  return tool.id === QUESTION && tool.name === QUESTION && tool.options?.codemode === false
}

export function describeNativeQuestionTool(tool) {
  tool.description = questionDescription
}
