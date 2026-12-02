import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentChatTurn, type SendPersonalAgentChatMessage } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

mock.module("../src/react-app/design-system/readonly-transcript-view", () => ({
  RemoteTranscriptView: () => <div data-test-transcript />,
}));

import { createDenClient } from "../src/app/lib/den";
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

test("the next message after taking control hands the browser back once", async () => {
  const { AgentStandingChat } = await import("../src/react-app/domains/agents/agent-standing-chat");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_1", organizationId: "org_1", ownerMemberId: "mem_1", name: "Ops helper", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_1", version: 1, brief: "Help with ops", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 0,
  });
  const sent: SendPersonalAgentChatMessage[] = [];
  let turns: PersonalAgentChatTurn[] = [];
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_agent",
    client: {
      ...createDenClient({ baseUrl }),
      getOrgFeatures: async () => ({}),
      getPersonalAgentThread: async () => ({ turns }),
      getPersonalAgentTools: async () => ({ connections: [], skills: [] }),
      listPersonalAgentRuns: async () => ({ items: [] }),
      listPersonalAgentRequests: async () => ({ items: [] }),
      sendPersonalAgentThreadMessage: async (_org, _agent, input) => {
        sent.push(input);
        const turn: PersonalAgentChatTurn = {
          id: `turn_${sent.length}`, clientMessageId: input.clientMessageId, message: input.message,
          status: "succeeded", reply: "Done.", error: null, createdAt: timestamp, finishedAt: timestamp,
        };
        turns = [...turns, turn];
        return { turn };
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const sideKey = agentChatKey(runtime, "agent_1");
  useAgentChatStore.setState({
    chats: { [agentChatKey(runtime, "ses_agent")]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_agent", workspaceId: "ws_1", agentId: "agent_1", agentName: "Ops helper", proposalId: null, routineId: null, routineName: null, firstRunId: null, asked: true, createdAt: 1 } },
    panel: null,
    sides: { [sideKey]: { opened: null, expanded: false, control: true, held: true } },
  });

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent_1"), { connections: [], skills: [] });

  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  const type = async (text: string) => {
    const composer = container.querySelector<HTMLTextAreaElement>("[data-test-composer]");
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setValue?.call(composer, text);
      composer?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { container.querySelector<HTMLButtonElement>("[data-test-send]")?.click(); });
    await act(async () => { await Bun.sleep(40); });
  };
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
    await act(async () => { await Bun.sleep(30); });

    await type("Thanks, I logged in. Carry on.");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.handBack).toBe(true);
    expect(useAgentChatStore.getState().sides[sideKey]).toMatchObject({ control: false, held: false });

    await type("And check the pricing page too.");
    expect(sent).toHaveLength(2);
    expect(sent[1]?.handBack).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
