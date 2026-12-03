import { expect, test } from "bun:test";

import { agentChatKey, EMPTY_AGENT_SIDE, type AgentChat } from "../src/react-app/domains/agents/agent-chat-store";
import { agentSessionsWithSideView } from "../src/react-app/domains/agents/agents-extension";

const scope = { denBaseUrl: "https://den.example.test", organizationId: "org_1", principal: "mem_1" };

function chat(sessionId: string, agentId: string | null): AgentChat {
  return { ...scope, workspaceId: "ws_1", sessionId, agentId, agentName: "Helper", proposalId: null, routineId: null, routineName: null, firstRunId: null, asked: true, createdAt: 1 };
}

const chats = {
  [agentChatKey(scope, "ses_browsing")]: chat("ses_browsing", "agent_browsing"),
  [agentChatKey(scope, "ses_idle")]: chat("ses_idle", "agent_idle"),
  [agentChatKey(scope, "ses_new")]: chat("ses_new", null),
};
const sides = {
  [agentChatKey(scope, "agent_browsing")]: { ...EMPTY_AGENT_SIDE, opened: { kind: "desktop" as const, view: "browser" as const } },
  [agentChatKey(scope, "agent_idle")]: EMPTY_AGENT_SIDE,
};

test("only the chat whose agent has a side view open takes the window's right pane", () => {
  expect(agentSessionsWithSideView(chats, sides, scope, "enabled")).toEqual(["ses_browsing"]);
});

test("no chat takes the right pane while agents are off or unverified, or for another person", () => {
  expect(agentSessionsWithSideView(chats, sides, scope, "disabled")).toEqual([]);
  expect(agentSessionsWithSideView(chats, sides, scope, "unknown")).toEqual([]);
  expect(agentSessionsWithSideView(chats, sides, { ...scope, principal: "mem_2" }, "enabled")).toEqual([]);
});
