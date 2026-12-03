import assert from "node:assert/strict"
import test from "node:test"
import { connectorExceptionFailure, connectorFields, connectorToolResultFailure } from "./connector-outcome.js"

test("connector outcome distinguishes reauthorization, policy, upstream, timeout and tool failures", () => {
  const results = [
    { ok: false, error: "provider_error", connectionStatus: { state: "reauth_required" } },
    { ok: false, error: "insufficient_mcp_scope" },
    { ok: false, error: "provider_error" },
    { ok: false, diagnosticCode: "MCP_LIFECYCLE_DEADLINE" },
    { structuredContent: { ok: false, error: { message: "untrusted provider text" } } },
    { isError: true, content: [{ type: "text", text: "untrusted provider text" }] },
    { isError: false, structuredContent: { ok: true } },
  ]
  assert.deepEqual(results.map(connectorToolResultFailure), [
    "needs_reauthorization", "policy_block", "provider_error", "timeout", "tool_error", "tool_error", null,
  ])
  assert.equal(connectorExceptionFailure({ diagnostic: { code: "MCP_REQUEST_TIMEOUT" } }), "timeout")
  assert.equal(connectorExceptionFailure(new Error("untrusted provider text")), "unknown")
  assert.deepEqual(connectorFields("needs_reauthorization"), {
    final_outcome: "error", reason: "needs_reauthorization", responsible: "user_account",
  })
})
