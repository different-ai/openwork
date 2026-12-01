import type { PersonalAgentExecution } from "../mcp/workbot-turn-limits.js"

export const REMOTE_SESSION_AGENT_TOOLS = [
  { name: "remote-session:read", title: "Read a conversation on another device", annotations: { readOnlyHint: true } },
  { name: "remote-session:status", title: "Check status of a conversation on another device", annotations: { readOnlyHint: true } },
  { name: "remote-session:attach", title: "Connect to a conversation on another device", annotations: { readOnlyHint: true } },
  { name: "remote-session:list", title: "List conversations on your devices", annotations: { readOnlyHint: true } },
  { name: "remote-session:targets", title: "List your connected devices", annotations: { readOnlyHint: true } },
] as const

export type RemoteSessionAgentTool = (typeof REMOTE_SESSION_AGENT_TOOLS)[number]

export function remoteSessionAgentTool(action: string): RemoteSessionAgentTool | null {
  return REMOTE_SESSION_AGENT_TOOLS.find((tool) => tool.name === `remote-session:${action}`) ?? null
}

export function personalAgentRemoteSessionToolForExecution(input: {
  action: string
  execution: PersonalAgentExecution | undefined
  conversationMentionsEnabled: boolean
}): RemoteSessionAgentTool | null {
  if (!input.conversationMentionsEnabled) return null
  const tool = remoteSessionAgentTool(input.action)
  if (!tool) return null
  if (input.action === "attach" && input.execution?.kind !== "chat") return null
  return tool
}
