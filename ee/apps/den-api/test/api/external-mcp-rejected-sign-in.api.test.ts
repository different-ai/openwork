import assert from "node:assert/strict"
import { after, test } from "node:test"
import { EnterpriseMcpOAuthContractError } from "@openwork/mcp-enterprise-client"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { ExternalMcpDiagnosticTracker } = await import("../../src/capability-sources/external-mcp-diagnostics.js")
const { externalMcpAuthErrorCode } = await import("../../src/mcp/external-capabilities.js")

test("a rejected sign-in that cannot be renewed asks for a new sign-in, not for support", () => {
  const tracker = new ExternalMcpDiagnosticTracker("reference", { authType: "oauth", credentialMode: "per_member" })
  const error = tracker.error(
    new EnterpriseMcpOAuthContractError("MCP_OAUTH_AUTHORIZATION_ID_REQUIRED", "A signed authorization transaction id is required before starting OAuth."),
    "MCP_TOOL_DISCOVERY",
  )
  assert.equal(externalMcpAuthErrorCode(error), "unauthorized")
})
