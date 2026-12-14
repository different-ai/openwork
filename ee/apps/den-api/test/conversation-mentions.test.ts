import assert from "node:assert/strict"
import test from "node:test"
import {
  REMOTE_SESSION_AGENT_TOOLS,
  personalAgentRemoteSessionToolForExecution,
  remoteSessionAgentTool,
} from "../src/personal-agents/remote-session-policy.js"

test("remoteSessionAgentTool exposes only read-only/connect remote-session actions under OpenWork", () => {
  for (const allowed of ["read", "status", "attach", "list", "targets"]) {
    const tool = remoteSessionAgentTool(allowed)
    assert.ok(tool, `${allowed} should be allowed for personal agents`)
    assert.equal(tool.annotations.readOnlyHint, true)
  }
  for (const blocked of ["create", "send", "stop", "answer"]) {
    assert.equal(remoteSessionAgentTool(blocked), null, `${blocked} must remain blocked for personal agents`)
  }
  assert.equal(REMOTE_SESSION_AGENT_TOOLS.length, 5)
})

test("personalAgentRemoteSessionToolForExecution enforces conversationMentions, read-only actions, and chat-only attach", () => {
  const chat = { kind: "chat" as const, id: "turn_1" }
  const run = { kind: "run" as const, id: "run_1" }

  // Flag off: all actions blocked
  for (const action of ["read", "status", "attach", "list", "targets", "create", "send", "stop", "answer"]) {
    assert.equal(
      personalAgentRemoteSessionToolForExecution({ action, execution: chat, conversationMentionsEnabled: false }),
      null,
      `${action} must be blocked while conversationMentions is off`,
    )
  }

  // Flag on in standing chat: read-only + attach allowed, mutating actions blocked
  for (const action of ["read", "status", "attach", "list", "targets"]) {
    assert.ok(personalAgentRemoteSessionToolForExecution({ action, execution: chat, conversationMentionsEnabled: true }))
  }
  for (const action of ["create", "send", "stop", "answer"]) {
    assert.equal(personalAgentRemoteSessionToolForExecution({ action, execution: chat, conversationMentionsEnabled: true }), null)
  }

  // Flag on in unattended routine run: attach is blocked (chat-only), read/status/list/targets remain available
  assert.equal(personalAgentRemoteSessionToolForExecution({ action: "attach", execution: run, conversationMentionsEnabled: true }), null)
  for (const action of ["read", "status", "list", "targets"]) {
    assert.ok(personalAgentRemoteSessionToolForExecution({ action, execution: run, conversationMentionsEnabled: true }))
  }
})
