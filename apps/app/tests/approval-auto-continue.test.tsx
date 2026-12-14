import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, personalAgentRequestSchema, type PersonalAgentChatTurn, type SendPersonalAgentChatMessage } from "@openwork/types/den/personal-agents";
import type { ToolApproval } from "@openwork/types/den/tool-permissions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

mock.module("../src/react-app/design-system/readonly-transcript-view", () => ({
  RemoteTranscriptView: () => <div data-test-transcript />,
}));

import { createDenClient, DenApiError } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { approvalsKey, ChatApprovalDock, useCloudToolApprovalsScope, type ToolApprovalsScope } from "../src/react-app/domains/tool-approvals/tool-approvals-stack";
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

function SimpleComposer({ draft, onDraftChange, topAccessory }: TextComposerProps) {
  return (
    <div>
      {topAccessory}
      <textarea data-test-composer value={draft} onChange={(event) => onDraftChange(event.target.value)} />
    </div>
  );
}

test("AgentStandingChat retries approval continuation after 409 busy without polluting the composer", async () => {
  const { AgentStandingChat } = await import("../src/react-app/domains/agents/agent-standing-chat");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey, agentRequestsKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_1", organizationId: "org_1", ownerMemberId: "mem_1", name: "Ops helper", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_1", version: 1, brief: "Help with ops", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 1,
  });
  const req1 = personalAgentRequestSchema.parse({
    id: "req_1", agentId: "agent_1", kind: "tool", status: "pending",
    requestedBy: { memberId: "mem_1", name: "Alex" }, requestedByCaller: true,
    runId: null, connectionId: "openwork", connectionName: "OpenWork",
    toolName: "listPersonalAgentRoutines", toolTitle: "List routines", summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: timestamp, connectorAccess: true, canDecide: ["deny", "allow_once", "always_allow", "turn_on"],
  });

  let sendAttempts = 0;
  const sentMessages: SendPersonalAgentChatMessage[] = [];
  let reqState = [req1];
  let turns: PersonalAgentChatTurn[] = [{
    id: "turn_1", clientMessageId: "user_1", message: "Check my routines",
    status: "succeeded", reply: "I asked to use OpenWork.", error: null, createdAt: timestamp, finishedAt: timestamp,
  }];

  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_agent",
    client: {
      ...createDenClient({ baseUrl }),
      getOrgFeatures: async () => ({}),
      getPersonalAgentThread: async () => ({ turns }),
      getPersonalAgentTools: async () => ({ connections: [], skills: [] }),
      listPersonalAgentRuns: async () => ({ items: [] }),
      listPersonalAgentRequests: async () => ({ items: reqState }),
      decidePersonalAgentRequest: async () => {
        const updated = { ...req1, status: "allowed_once" as const, canDecide: [] };
        reqState = [updated];
        return updated;
      },
      sendPersonalAgentThreadMessage: async (_org, _agent, input) => {
        sendAttempts += 1;
        sentMessages.push(input);
        if (sendAttempts === 1) {
          throw new DenApiError(409, "personal_agent_chat_busy", "Busy");
        }
        const next: PersonalAgentChatTurn = {
          id: "turn_2", clientMessageId: input.clientMessageId, message: input.message,
          status: "running", reply: null, error: null, createdAt: timestamp, finishedAt: null,
        };
        turns = [...turns, next];
        return { turn: next };
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };

  useAgentChatStore.setState({
    chats: { [agentChatKey(runtime, "ses_agent")]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_agent", workspaceId: "ws_1", agentId: "agent_1", agentName: "Ops helper", asked: true, standing: true } },
    panel: null,
  });

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentRequestsKey(runtime, "agent_1"), [req1]);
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
    await act(async () => { await Bun.sleep(30); });

    const allowOnce = container.querySelector<HTMLButtonElement>("[data-agent-ask-decision='allow_once']");
    expect(allowOnce).not.toBeNull();
    await act(async () => { allowOnce?.click(); });
    await act(async () => { await Bun.sleep(80); });

    const composer = container.querySelector<HTMLTextAreaElement>("[data-test-composer]");
    expect(composer?.value).toBe("");
    expect(sendAttempts).toBeGreaterThanOrEqual(2);
    expect(sentMessages[0]?.clientMessageId).toBe("approval_continue_req_1");
    expect(sentMessages[1]?.clientMessageId).toBe("approval_continue_req_1");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("AgentDockApproval continues when request 1 is allowed and request 2 is denied", async () => {
  const { AgentChatDock } = await import("../src/react-app/domains/agents/agent-chat-dock");
  const { agentChatKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey, agentRequestsKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");

  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent_2", organizationId: "org_1", ownerMemberId: "mem_1", name: "Ops helper", state: "active", currentRevisionId: "rev_1", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "rev_1", agentId: "agent_2", version: 1, brief: "Help", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [], openRequestCount: 2,
  });
  const req1 = personalAgentRequestSchema.parse({
    id: "req_a", agentId: "agent_2", kind: "tool", status: "pending",
    requestedBy: { memberId: "mem_1", name: "Alex" }, requestedByCaller: true,
    runId: null, connectionId: "openwork", connectionName: "OpenWork",
    toolName: "read_a", toolTitle: "Read A", summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: "2026-11-30T12:00:00.000Z", canDecide: ["deny", "allow_once"],
  });
  const req2 = personalAgentRequestSchema.parse({
    id: "req_b", agentId: "agent_2", kind: "tool", status: "pending",
    requestedBy: { memberId: "mem_1", name: "Alex" }, requestedByCaller: true,
    runId: null, connectionId: "openwork", connectionName: "OpenWork",
    toolName: "write_b", toolTitle: "Write B", summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: "2026-11-30T12:00:01.000Z", canDecide: ["deny", "allow_once"],
  });

  let pendingList = [req1, req2];
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", workspaceId: "ws_1", selectedSessionId: "ses_batch",
    client: {
      ...createDenClient({ baseUrl }),
      getPersonalAgentTools: async () => ({ connections: [], skills: [] }),
      listPersonalAgentRuns: async () => ({ items: [] }),
      listPersonalAgentRequests: async () => ({ items: pendingList }),
      decidePersonalAgentRequest: async (_org, _agent, id, decision) => {
        const status = decision === "deny" ? "denied" : "allowed_once";
        pendingList = pendingList.map((item) => item.id === id ? { ...item, status, canDecide: [] } : item);
        return pendingList.find((item) => item.id === id)!;
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };

  useAgentChatStore.setState({
    chats: { [agentChatKey(runtime, "ses_batch")]: { denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1", sessionId: "ses_batch", workspaceId: "ws_1", agentId: "agent_2", agentName: "Ops helper", asked: true, standing: true } },
    panel: null,
  });

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentRequestsKey(runtime, "agent_2"), pendingList);
  cache.setQueryData(agentToolsKey(runtime, "agent_2"), { connections: [], skills: [] });

  const continued: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <PersonalAgentsProvider value={runtime}>
            <TextComposerSlot.Provider value={SimpleComposer}>
              <AgentChatDock
                sessionId="ses_batch"
                name="Ops helper"
                draft=""
                onDraftChange={() => {}}
                onSend={() => {}}
                disabled={false}
                sending={false}
                onApprovalAllowed={(id) => continued.push(id)}
              />
            </TextComposerSlot.Provider>
          </PersonalAgentsProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => { await Bun.sleep(20); });

    const allowFirst = container.querySelector<HTMLButtonElement>("[data-agent-ask-decision='allow_once']");
    expect(allowFirst).not.toBeNull();
    await act(async () => { allowFirst?.click(); });
    await act(async () => { await Bun.sleep(40); });
    expect(continued).toEqual([]);

    const denySecond = container.querySelector<HTMLButtonElement>("[data-agent-ask-decision='deny']");
    expect(denySecond).not.toBeNull();
    await act(async () => { denySecond?.click(); });
    await act(async () => { await Bun.sleep(40); });
    expect(continued).toEqual(["req_a"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("tool approvals are queried only after the organization identifies its deployment as Cloud", async () => {
  function Dock({ candidate }: { candidate: ToolApprovalsScope }) {
    const scope = useCloudToolApprovalsScope(candidate);
    return scope ? <ChatApprovalDock scope={scope} completedAt={0} /> : null;
  }
  for (const deployment of [null, "self_hosted", "cloud"] as const) {
    const readDeployment = mock(async () => deployment);
    const listToolApprovals = mock(async () => ({ items: [] }));
    const scope: ToolApprovalsScope = {
      denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1",
      client: { ...createDenClient({ baseUrl }), getOrgDeployment: readDeployment, listToolApprovals },
    };
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    const root = (await import("react-dom/client")).createRoot(container);
    try {
      await act(async () => { root.render(<QueryClientProvider client={cache}><Dock candidate={scope} /></QueryClientProvider>); });
      await act(async () => { await Bun.sleep(15); });
      expect(readDeployment).toHaveBeenCalledTimes(1);
      expect(listToolApprovals).toHaveBeenCalledTimes(deployment === "cloud" ? 1 : 0);
    } finally {
      await act(async () => root.unmount());
      cache.clear();
    }
  }
});

test("ChatApprovalDock stays hidden when the server does not offer approvals, but reports a forbidden request", async () => {
  for (const [status, code] of [[404, "not_found"], [404, "feature_disabled"], [403, "forbidden"]] as const) {
    const scope: ToolApprovalsScope = {
      denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1",
      client: {
        ...createDenClient({ baseUrl }),
        listToolApprovals: async () => { throw new DenApiError(status, code, code); },
      },
    };
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = (await import("react-dom/client")).createRoot(container);
    try {
      await act(async () => {
        root.render(<QueryClientProvider client={cache}><ChatApprovalDock scope={scope} completedAt={0} /></QueryClientProvider>);
      });
      await act(async () => {
        await cache.refetchQueries({ queryKey: approvalsKey(scope) }, { cancelRefetch: false });
        await Bun.sleep(10);
      });
      expect(cache.getQueryState(approvalsKey(scope))?.status).toBe(status === 404 ? "success" : "error");
      expect(Boolean(container.querySelector("[data-tool-approvals]"))).toBe(status === 403);
    } finally {
      await act(async () => root.unmount());
      cache.clear();
      container.remove();
    }
  }
});

test("ChatApprovalDock auto-continues regular chat after allow_once (including allow #1 then deny #2)", async () => {
  const approvalA: ToolApproval = {
    id: "app_a", status: "pending", context: { kind: "chat", id: null, label: null, runId: null },
    connectionId: "conn_1", connectionName: "Linear", toolName: "create_issue", toolTitle: "Create issue",
    createdAt: timestamp, decidedAt: null,
  };
  const approvalB: ToolApproval = {
    ...approvalA, id: "app_b", toolName: "delete_issue", toolTitle: "Delete issue",
  };
  let items = [approvalA, approvalB];
  const scope: ToolApprovalsScope = {
    denBaseUrl: baseUrl, organizationId: "org_1", principal: "mem_1",
    client: {
      ...createDenClient({ baseUrl }),
      listToolApprovals: async () => ({ items }),
      decideToolApproval: async (_org, id, { decision }) => {
        const target = items.find((item) => item.id === id)!;
        items = items.filter((item) => item.id !== id);
        return { ...target, status: decision === "deny" ? "denied" : "allowed_once" };
      },
    },
  };
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData(approvalsKey(scope), { items });

  let continued = 0;
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <ChatApprovalDock scope={scope} completedAt={0} onAllowed={() => { continued += 1; }} />
        </QueryClientProvider>,
      );
    });
    await act(async () => { await Bun.sleep(20); });

    const allowA = container.querySelector<HTMLButtonElement>("[data-tool-approval='create_issue'] [data-tool-approval-decision='allow_once']");
    await act(async () => { allowA?.click(); });
    await act(async () => { await Bun.sleep(30); });
    expect(continued).toBe(0);

    const denyB = container.querySelector<HTMLButtonElement>("[data-tool-approval='delete_issue'] [data-tool-approval-decision='deny']");
    await act(async () => { denyB?.click(); });
    await act(async () => { await Bun.sleep(30); });
    expect(continued).toBe(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
