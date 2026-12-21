import { getMcpResourceContext, verifyMcpRequest } from "../mcp/auth.js"
import { headlessRunTokenId } from "../mcp/headless-run-token.js"
import { isLimitedAgentRun } from "../mcp/workbot-turn-limits.js"

export async function slackUploadCallerIsInteractive(request: Request): Promise<boolean> {
  const principal = await verifyMcpRequest(request.headers, getMcpResourceContext(request, "agent"))
  if (principal instanceof Response) return false
  return headlessRunTokenId(principal.payload) === null && !isLimitedAgentRun(principal.scopes)
}
