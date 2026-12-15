// The pinned OpenCode SDK registers exactly this non-Code Mode tool. Leave its
// executor intact: it checks the question policy and opens a session-owned form.
export function isNativeQuestionTool(tool) {
  return tool.id === "question" && tool.name === "question" && tool.options?.codemode === false
}
