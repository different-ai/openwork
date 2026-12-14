import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentChatTurn } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

mock.module("../src/react-app/design-system/readonly-transcript-view", () => ({
  RemoteTranscriptView: ({ messages }: { messages: unknown }) => <div data-test-transcript>{JSON.stringify(messages)}</div>,
}));

import { createDenClient } from "../src/app/lib/den";
import { setMcpAppDocumentBackend, type McpAppDocumentBackend } from "../src/app/lib/mcp-app-document-store";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { TextComposerSlot, type TextComposerProps } from "../src/react-app/kernel/text-composer-slot";
import { LocalProvider } from "../src/react-app/kernel/local-provider";
import { PlatformProvider } from "../src/react-app/kernel/platform";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const timestamp = "2026-11-30T12:00:00.000Z";
const baseUrl = "https://den.example.test";

function SimpleComposer({ draft, onDraftChange, onSend }: TextComposerProps) {
  return (
    <div>
      <textarea data-test-composer value={draft} onChange={(event) => onDraftChange(event.target.value)} />
      <button type="button" data-test-send onClick={() => void onSend()}>Send</button>
    </div>
  );
}

test("with OpenWork Cloud unreachable, the chat shows the conversation saved on this computer and does not take new messages", async () => {
  const { AgentStandingChat } = await import("../src/react-app/domains/agents/agent-standing-chat");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey, standingThreadKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { saveAgentData } = await import("../src/react-app/domains/agents/agent-saved-data");

  const documents = new Map<string, string>();
  const memory: McpAppDocumentBackend = {
    read: async (key) => documents.get(key) ?? null,
    save: async (html, size) => { documents.set(size.key, html); },
    sizes: async () => [],
    remove: async (keys) => { for (const key of keys) documents.delete(key); },
    clear: async () => { documents.clear(); },
  };
  setMcpAppDocumentBackend(memory);

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_1", organizationId: "org_1", ownerMemberId: "mem_1", name: "Ops helper", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_1", version: 1, brief: "Help with ops", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 0,
  });
  const saved: PersonalAgentChatTurn = {
    id: "turn_1", clientMessageId: "c1", message: "Summarize the outage", status: "succeeded",
    reply: "Saved summary of the outage", error: null, createdAt: timestamp, finishedAt: timestamp,
  };
  let threadCalls = 0;
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_agent",
    client: {
      ...createDenClient({ baseUrl }),
      getOrgFeatures: offline,
      getPersonalAgentThread: () => { threadCalls++; return offline(); },
      getPersonalAgentTools: offline,
      listPersonalAgentRuns: offline,
      listPersonalAgentRequests: offline,
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  saveAgentData(standingThreadKey(runtime, "agent_1"), { turns: [saved] });
  await Bun.sleep(10);
  useAgentChatStore.setState({
    chats: { [agentChatKey(runtime, "ses_agent")]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_agent", workspaceId: "ws_1", agentId: "agent_1", agentName: "Ops helper", proposalId: null, routineId: null, routineName: null, firstRunId: null, asked: true, createdAt: 1 } },
    panel: null,
    sides: {},
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent_1"), { connections: [], skills: [] });

  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <PlatformProvider value={{ platform: "web" }}>
            <LocalProvider>
              <PersonalAgentsProvider value={runtime}>
                <TextComposerSlot.Provider value={SimpleComposer}>
                  <AgentStandingChat sessionId="ses_agent" locked={false} />
                </TextComposerSlot.Provider>
              </PersonalAgentsProvider>
            </LocalProvider>
          </PlatformProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => { await Bun.sleep(80); });

    expect(threadCalls).toBeGreaterThanOrEqual(1);
    expect(container.querySelector("[data-test-transcript]")?.textContent).toContain("Saved summary of the outage");
    expect(container.querySelector("[data-agent-chat-saved]")?.textContent).toContain("saved on this computer");
    expect(container.textContent).not.toContain("Couldn’t load your conversation.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
