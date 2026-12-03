import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, personalAgentRequestSchema } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

mock.module("../src/react-app/design-system/readonly-transcript-view", () => ({
  RemoteTranscriptView: () => <div data-test-transcript />,
}));

import { createDenClient } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { TextComposerSlot, type TextComposerProps } from "../src/react-app/kernel/text-composer-slot";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const timestamp = "2026-11-30T12:00:00.000Z";
const baseUrl = "https://den.example.test";

function SimpleComposer({ topAccessory }: TextComposerProps) {
  return <div>{topAccessory}</div>;
}

test.each([
  { name: "a skill request opens Skills", button: "[data-agent-ask-details]", scope: "skills",
    request: { connectionId: "skills", connectionName: "Skills", toolName: "release-notes", toolTitle: "Release notes", canDecide: ["deny", "allow_once"] } },
  { name: "a connector request opens Connectors", button: "[data-agent-ask-choose-tools]", scope: "connectors",
    request: { connectionId: "openwork", connectionName: "OpenWork", toolName: null, toolTitle: null, canDecide: ["deny", "turn_on"] } },
])("$name", async ({ button, scope, request: fields }) => {
  const { AgentChatDock } = await import("../src/react-app/domains/agents/agent-chat-dock");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey, agentRequestsKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_1", organizationId: "org_1", ownerMemberId: "mem_1", name: "Ops helper", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_1", version: 1, brief: "Help", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 1,
  });
  const request = personalAgentRequestSchema.parse({
    id: "req_1", agentId: "agent_1", kind: "tool", status: "pending",
    requestedBy: { memberId: "mem_1", name: "Alex" }, requestedByCaller: true,
    runId: null, summary: null, change: null, connectorAccess: true,
    decidedBy: null, decidedAt: null, createdAt: timestamp, ...fields,
  });
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_1",
    client: {
      ...createDenClient({ baseUrl }),
      getPersonalAgentTools: async () => ({ connections: [], skills: [] }),
      listPersonalAgentRuns: async () => ({ items: [] }),
      listPersonalAgentRequests: async () => ({ items: [request] }),
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const chatKey = agentChatKey(runtime, "ses_1");
  useAgentChatStore.setState({
    chats: { [chatKey]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_1", workspaceId: "ws_1", agentId: "agent_1", agentName: "Ops helper", proposalId: null, routineId: null, routineName: null, firstRunId: null, asked: true, createdAt: 0 } },
    panel: null,
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentRequestsKey(runtime, "agent_1"), [request]);
  cache.setQueryData(agentToolsKey(runtime, "agent_1"), { connections: [], skills: [] });

  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={cache}>
        <PersonalAgentsProvider value={runtime}>
          <TextComposerSlot.Provider value={SimpleComposer}>
            <AgentChatDock sessionId="ses_1" name="Ops helper" draft="" onDraftChange={() => {}} onSend={() => {}} disabled={false} sending={false} />
          </TextComposerSlot.Provider>
        </PersonalAgentsProvider>
      </QueryClientProvider>,
    ));
    await act(async () => { await Bun.sleep(20); });
    const target = container.querySelector(button);
    if (!(target instanceof HTMLElement)) throw new Error(`Missing ${button}`);
    await act(async () => target.click());
    expect(useAgentChatStore.getState().panel).toEqual({ chatKey, view: "settings", scope });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useAgentChatStore.setState({ chats: {}, panel: null });
  }
});
