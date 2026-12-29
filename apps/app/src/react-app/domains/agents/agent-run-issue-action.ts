import type { AutomationRunIssue } from "@openwork/types/automation-run-card"
import type { PersonalAgentDetail, PersonalAgentRequest } from "@openwork/types/den/personal-agents"

import { denYourConnectionUrl } from "@/app/lib/den-dashboard-links"

import { canDecideAgentToolRequest, isVisibleAgentRequest } from "./agent-tool-request"

export type AgentRunIssueFix =
  | { kind: "review_request"; requestId: string }
  | { kind: "connect"; url: string; connectionName: string; needsConnection: boolean }

export function agentRunIssueFix({ issue, agent, requests, denBaseUrl }: {
  issue: AutomationRunIssue
  agent: PersonalAgentDetail
  requests: readonly PersonalAgentRequest[]
  denBaseUrl: string
}): AgentRunIssueFix | null {
  if (issue.kind === "connection") {
    if (!issue.connectionId || !issue.connectionName) return null
    const url = denYourConnectionUrl(denBaseUrl, issue.connectionId)
    return url ? { kind: "connect", url, connectionName: issue.connectionName, needsConnection: issue.needsConnection } : null
  }
  if (issue.kind !== "approval") return null

  const qualified = issue.tool?.match(/^(?:mcp|native):([^:]+):(.+)$/)
  const tool = qualified?.[2] ?? issue.tool
  const connectionId = issue.connectionId
  if (connectionId && qualified && qualified[1] !== connectionId) return null

  const decidable = requests.filter(request => request.agentId === agent.agent.id
    && (!connectionId || request.connectionId === connectionId)
    && canDecideAgentToolRequest(request) && isVisibleAgentRequest(agent, request))
  const matchingTools = tool ? decidable.filter(request => request.toolName === tool) : []

  if (!connectionId) {
    const [request] = matchingTools
    if (!request || matchingTools.length !== 1 || (qualified && qualified[1] !== request.connectionId)) return null
    return { kind: "review_request", requestId: request.id }
  }

  const candidates = matchingTools.length ? matchingTools : decidable.filter(request => request.connectorAccess && request.toolName === null)
  const [request] = candidates.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  return request ? { kind: "review_request", requestId: request.id } : null
}
