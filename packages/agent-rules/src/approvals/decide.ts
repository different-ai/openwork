export type AgentMode = "build" | "plan"
export type ApprovalMode = "ask" | "auto"
export type ToolOrigin = "model" | "code" | "child"
export type ToolDecision = "run" | "ask" | "refuse"

type MatrixRow = Readonly<Record<AgentMode, Readonly<Record<ApprovalMode, ToolDecision>>>>

function row(buildAuto: ToolDecision, buildAsk: ToolDecision, planAuto: ToolDecision, planAsk: ToolDecision): MatrixRow {
  return Object.freeze({
    build: Object.freeze({ auto: buildAuto, ask: buildAsk }),
    plan: Object.freeze({ auto: planAuto, ask: planAsk }),
  })
}

export const approvalMatrix = Object.freeze({
  read: row("run", "ask", "run", "ask"),
  write: row("run", "ask", "refuse", "refuse"),
  external: row("ask", "ask", "refuse", "refuse"),
  discovery: row("run", "run", "run", "run"),
  question: row("run", "run", "run", "run"),
  script: row("run", "ask", "refuse", "refuse"),
  delegation: row("run", "ask", "run", "ask"),
})

export type ToolEffect = keyof typeof approvalMatrix
export type DecideToolCallInput = Readonly<{
  agentMode: AgentMode
  approvalMode: ApprovalMode
  effect: ToolEffect
  origin: ToolOrigin
  originAllowed: boolean
  remembered: boolean
  requireApproval?: boolean
}>

export function decideToolCall(input: DecideToolCallInput): ToolDecision {
  const { agentMode, approvalMode, effect, origin, originAllowed, remembered, requireApproval } = input
  if (originAllowed !== true || (origin !== "model" && origin !== "code" && origin !== "child") ||
      (agentMode !== "build" && agentMode !== "plan") || (approvalMode !== "auto" && approvalMode !== "ask") ||
      !Object.hasOwn(approvalMatrix, effect)) return "refuse"

  const decision = approvalMatrix[effect][agentMode][approvalMode]
  if (decision === "refuse") return decision
  if (requireApproval === true) return "ask"
  if (remembered === true && (effect === "read" || effect === "write")) return "run"
  return decision
}
