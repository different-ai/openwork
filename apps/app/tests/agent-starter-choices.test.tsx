import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentConnectionTools } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

mock.module("../src/react-app/design-system/readonly-transcript-view", () => ({
  RemoteTranscriptView: () => <div data-test-transcript />,
}));

import { createDenClient } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { TextComposerSlot } from "../src/react-app/kernel/text-composer-slot";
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

test.each([
  ["else", ""],
  ["watch", "Watch #bugs in Slack. For each new bug, check Linear and file it if it's missing."],
  ["morning", "Every weekday morning, read my Slack mentions and my open Linear issues and tell me what needs me today."],
  ["follow", "Every hour during the workday, check "],
])("choosing %s dismisses starters and focuses the composer with the expected value", async (choice, prompt) => {
  const { TextComposer } = await import("../src/react-app/domains/session/surface/composer/text-composer");
  const { AgentStandingChat } = await import("../src/react-app/domains/agents/agent-standing-chat");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_1", organizationId: "org_1", ownerMemberId: "mem_1", name: "New agent", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_1", version: 1, brief: "Help with ops", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 0,
  });
  const computer: PersonalAgentConnectionTools = { connectionId: "computer", name: "Computer", available: true, blocked: false, onlyChosenTools: false, lockedByOrganization: false, sharedLogin: null, canShareLogin: false, tools: [] };
  const catalog = { connections: [computer], skills: [] };
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_agent",
    client: {
      ...createDenClient({ baseUrl }),
      getOrgFeatures: async () => ({ personalAgents: true }),
      getPersonalAgentThread: async () => ({ turns: [] }),
      getPersonalAgentTools: async () => catalog,
      listPersonalAgentRuns: async () => ({ items: [] }),
      listPersonalAgentRequests: async () => ({ items: [] }),
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  useAgentChatStore.setState({
    chats: { [agentChatKey(runtime, "ses_agent")]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_agent", workspaceId: "ws_1", agentId: "agent_1", agentName: "New agent", proposalId: null, routineId: null, routineName: null, firstRunId: null, asked: true, createdAt: 1 } },
    panel: null,
    sides: {},
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent_1"), catalog);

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
                <TextComposerSlot.Provider value={TextComposer}>
                  <AgentStandingChat sessionId="ses_agent" locked={false} />
                </TextComposerSlot.Provider>
              </PersonalAgentsProvider>
            </LocalProvider>
          </PlatformProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => { await Bun.sleep(30); });
    const button = container.querySelector<HTMLButtonElement>(`[data-agent-choice="${choice}"]`)!;
    expect(button).not.toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => { button.click(); });
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))); });
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"][aria-label="Message New agent"]')!;
    expect(editor).not.toBeNull();
    expect(container.querySelector("[data-agent-choices]") === null).toBe(true);
    expect(editor.textContent?.trimEnd()).toBe(prompt.trimEnd());
    expect(document.activeElement === editor).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
    useAgentChatStore.setState({ chats: {}, sides: {} });
  }
});
