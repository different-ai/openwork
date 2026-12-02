import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, personalAgentRequestSchema, type PersonalAgentConnectionTools, type PersonalAgentTool, type UpdatePersonalAgent } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { createDenClient } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("the switch and tool buttons answer at once while the tool list is still reloading", async () => {
  const { AgentSettings } = await import("../src/react-app/domains/agents/agent-settings");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const timestamp = "2026-11-26T12:00:00.000Z";
  const detail = (toolPolicy: UpdatePersonalAgent["toolPolicy"]) => personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage", toolPolicy, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [],
  });
  const agent = detail({ tools: {}, connections: { openwork: "block" } });
  const tools: PersonalAgentTool[] = ["read", "write"].map((name) => ({ name, title: name, write: name === "write", access: "block", chosen: null, lockedByOrganization: false, organizationRule: null }));
  const connection: PersonalAgentConnectionTools = { connectionId: "openwork", name: "OpenWork", available: true, blocked: true, onlyChosenTools: false, lockedByOrganization: false, sharedLogin: null, canShareLogin: false, tools };
  const saved: UpdatePersonalAgent[] = [];
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: {
      ...createDenClient({ baseUrl }),
      getPersonalAgentTools: () => new Promise(() => {}),
      updatePersonalAgent: async (_organizationId, _agentId, change) => {
        saved.push(change);
        return detail(change.toolPolicy);
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent"), { connections: [connection] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={cache}><AgentSettings runtime={runtime} agent={agent} onBack={() => {}} /></QueryClientProvider>));
  expect(container.querySelector("[data-agent-settings] h3")?.textContent).toBe("What it can use");
  expect(container.textContent).not.toContain("Organization restrictions still apply");
  const element = (selector: string) => {
    const found = container.querySelector(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  const settle = () => act(async () => { await Bun.sleep(20); });

  await act(async () => element("[data-agent-connection-switch]").click());
  expect(element("[data-agent-connection-switch]").getAttribute("aria-checked")).toBe("true");
  await settle();
  expect(saved).toEqual([{ toolPolicy: { tools: {}, connections: { openwork: "allow" } } }]);
  expect(cache.isFetching({ queryKey: agentToolsKey(runtime, "agent") })).toBe(1);

  await act(async () => element("[data-agent-connection-toggle]").click());
  expect(element('[data-agent-tool="read"] [data-agent-tool-access="allow"]').getAttribute("aria-pressed")).toBe("true");
  expect(element('[data-agent-tool="write"] [data-agent-tool-access="ask"]').getAttribute("aria-pressed")).toBe("true");
  await act(async () => element('[data-agent-tool="write"] [data-agent-tool-access="block"]').click());
  await settle();
  expect(element('[data-agent-tool="write"] [data-agent-tool-access="block"]').getAttribute("aria-pressed")).toBe("true");
  expect(saved[1]).toEqual({ toolPolicy: { tools: { openwork: { write: "block" } }, connections: { openwork: "allow" } } });

  await act(async () => element("[data-agent-connection-switch]").click());
  await settle();
  expect(element("[data-agent-connection-switch]").getAttribute("aria-checked")).toBe("false");
  await act(async () => element('[data-agent-tool="read"] [data-agent-tool-access="allow"]').click());
  await settle();
  expect(saved[2]).toEqual({ toolPolicy: { tools: { openwork: { write: "block" } }, connections: { openwork: "block" } } });
  expect(saved[3]).toEqual({ toolPolicy: { tools: { openwork: { write: "block", read: "allow" } }, connections: { openwork: "ask" } } });
  expect(element("[data-agent-connection-status]").textContent).toContain("1");
  await act(async () => root.unmount());
});

test("a request for a whole app offers choosing tools instead of only turning everything on", async () => {
  const { AgentToolDecision } = await import("../src/react-app/domains/agents/agent-tool-request");
  const timestamp = "2026-11-26T12:00:00.000Z";
  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [],
  });
  const request = personalAgentRequestSchema.parse({
    id: "request", agentId: "agent", kind: "tool", status: "pending", requestedBy: { memberId: "member", name: "Ada Example" }, requestedByCaller: true,
    runId: null, connectionId: "openwork", connectionName: "OpenWork", toolName: null, toolTitle: null, summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: timestamp, connectorAccess: true, canDecide: ["deny", "turn_on"],
  });
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: { ...createDenClient({ baseUrl }), getPersonalAgentTools: async () => ({ connections: [], skills: [] }) },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  let chose = 0;
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
    <AgentToolDecision runtime={runtime} agent={agent} request={request} onChooseTools={() => { chose += 1; }} />
  </QueryClientProvider>));
  const choose = container.querySelector("[data-agent-ask-choose-tools]");
  if (!(choose instanceof HTMLElement)) throw new Error("Missing choose tools");
  expect(container.textContent).toContain("every tool");
  await act(async () => choose.click());
  expect(chose).toBe(1);
  await act(async () => root.unmount());
});

test("a request for Computer turns it on from the card, and a request for a connector that is already on is not shown", async () => {
  const { AgentToolDecision, isVisibleAgentRequest } = await import("../src/react-app/domains/agents/agent-tool-request");
  const timestamp = "2026-11-26T12:00:00.000Z";
  const detail = (connections: Record<string, "allow" | "ask" | "block">) => personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage", toolPolicy: { tools: {}, connections }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [],
  });
  const request = personalAgentRequestSchema.parse({
    id: "request", agentId: "agent", kind: "tool", status: "pending", requestedBy: { memberId: "member", name: "Ada Example" }, requestedByCaller: true,
    runId: null, connectionId: "computer", connectionName: "Computer", toolName: null, toolTitle: null, summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: timestamp, connectorAccess: true, canDecide: ["deny", "turn_on"],
  });
  expect(isVisibleAgentRequest(detail({}), request)).toBe(true);
  expect(isVisibleAgentRequest(detail({ computer: "allow" }), request)).toBe(false);

  const decisions: string[] = [];
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: {
      ...createDenClient({ baseUrl }),
      getPersonalAgentTools: async () => ({ connections: [], skills: [] }),
      decidePersonalAgentRequest: async (_orgId, _agentId, _requestId, decision) => {
        decisions.push(decision);
        return { ...request, status: "always_allowed", canDecide: [] };
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
    <AgentToolDecision runtime={runtime} agent={detail({})} request={request} onChooseTools={() => {}} />
  </QueryClientProvider>));
  expect(container.querySelector("[data-agent-ask-choose-tools]")).toBeNull();
  const turnOn = container.querySelector('[data-agent-ask-decision="turn_on"]');
  if (!(turnOn instanceof HTMLElement)) throw new Error("Missing turn on");
  expect(turnOn.textContent).toBe("Turn on");
  await act(async () => { turnOn.click(); await Bun.sleep(20); });
  expect(decisions).toEqual(["turn_on"]);
  await act(async () => root.unmount());
});

test("skills in settings toggle immediately and skill approval cards show the Skill tag", async () => {
  const { AgentSettings } = await import("../src/react-app/domains/agents/agent-settings");
  const { AgentToolDecision } = await import("../src/react-app/domains/agents/agent-tool-request");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const timestamp = "2026-11-26T12:00:00.000Z";
  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", memberId: "om_agent", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [],
  });
  const skillCalls: Array<{ skillId: string; granted: boolean }> = [];
  const baseUrl = "https://den.example.test";
  const skill = { id: "cobj_1", capability: "plugin:plg_1:cobj_1", name: "triage-playbook", title: "Triage playbook", description: "How to triage", granted: false };
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: {
      ...createDenClient({ baseUrl }),
      getPersonalAgentTools: () => new Promise(() => {}),
      setPersonalAgentSkill: async (_orgId, _agentId, skillId, granted) => {
        skillCalls.push({ skillId, granted });
        return { connections: [], skills: [{ ...skill, granted }] };
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent"), { connections: [], skills: [skill] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  const askRequest = personalAgentRequestSchema.parse({
    id: "req_skill", agentId: "agent", kind: "tool", status: "pending", requestedBy: { memberId: "member", name: "Ada Example" }, requestedByCaller: true,
    runId: null, connectionId: "skills", connectionName: "Skills", toolName: "plugin:plg_1:cobj_1", toolTitle: "Triage playbook", summary: null, change: null,
    decidedBy: null, decidedAt: null, createdAt: timestamp, connectorAccess: true, canDecide: ["deny", "allow_once", "always_allow"],
  });
  await act(async () => root.render(
    <QueryClientProvider client={cache}>
      <AgentSettings runtime={runtime} agent={agent} onBack={() => {}} />
      <AgentToolDecision runtime={runtime} agent={agent} request={askRequest} />
    </QueryClientProvider>,
  ));
  expect(container.textContent).toContain("A skill from your library. Your other skills stay private.");
  const element = (selector: string) => {
    const found = container.querySelector(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  expect(element('[data-agent-skill-switch="triage-playbook"]').getAttribute("aria-checked")).toBe("false");
  await act(async () => {
    element('[data-agent-skill-switch="triage-playbook"]').click();
    await Bun.sleep(5);
  });
  expect(element('[data-agent-skill-switch="triage-playbook"]').getAttribute("aria-checked")).toBe("true");
  expect(skillCalls).toEqual([{ skillId: "cobj_1", granted: true }]);
  await act(async () => root.unmount());
});
