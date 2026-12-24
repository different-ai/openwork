import { decideToolCall } from "@openwork/agent-rules/approvals/decide"

export const matrixOrigins = ["model", "code", "child"]
export const matrixAgents = ["build", "plan"]
export const matrixModes = ["auto", "ask"]

export const matrixTools = {
  read: { effect: "read", target: "computer" },
  glob: { effect: "read", target: "computer" },
  grep: { effect: "read", target: "computer" },
  write: { effect: "write", target: "computer", permission: "edit" },
  edit: { effect: "write", target: "computer" },
  shell: { effect: "write", target: "computer", permission: "shell" },
  cautiousShell: { effect: "write", target: "computer", permission: "shell" },
  cloud_connector_search: { effect: "read", target: "connector" },
  cloud_connector_read: { effect: "read", target: "connector" },
  cloud_connector_act: { effect: "external", target: "connector", origins: ["code"] },
  subagent: { effect: "delegation", target: "none", origins: [] },
  execute: { effect: "script", target: "none", origins: [] },
}

const labels = { run: "R", ask: "A", refuse: "F" }

export const permissionMatrix = Object.fromEntries(Object.entries(matrixTools).map(([name, tool]) => [
  name,
  matrixOrigins.map(origin => matrixAgents.flatMap(agentMode => matrixModes.map(approvalMode => labels[decideToolCall({
    agentMode,
    approvalMode,
    effect: name === "cloud_connector_search" ? "discovery" : tool.effect,
    origin,
    originAllowed: origin === "model" || (tool.origins ?? matrixOrigins).includes(origin),
    remembered: false,
    requireApproval: name === "cautiousShell",
  })])).join("")),
]))
