import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentConnectionTools } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import { createDenClient, DenApiError } from "../src/app/lib/den";
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

function connection(name: string, overrides: Partial<PersonalAgentConnectionTools> = {}): PersonalAgentConnectionTools {
  return { connectionId: name, name, available: true, blocked: false, lockedByOrganization: false,
    sharedLogin: null, canShareLogin: false,
    tools: [{ name: "read", title: "Read", write: false, access: "ask", chosen: null, lockedByOrganization: false, organizationRule: null }],
    ...overrides };
}

const unavailable = [connection("Not connected", { available: false }), connection("Turned off", { blocked: true }),
  connection("Admin blocked", { lockedByOrganization: true }), connection("No tools", { tools: [] }),
  connection("Restricted", { tools: connection("Restricted").tools.map((tool) => ({ ...tool, access: "block" })) })];

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let root: Root | null = null;
let agentConnectorsSummary: typeof import("../src/react-app/domains/agents/agent-can-use")["agentConnectorsSummary"];
let agentSkillsSummary: typeof import("../src/react-app/domains/agents/agent-can-use")["agentSkillsSummary"];
let useAgentChatStore: typeof import("../src/react-app/domains/agents/agent-chat-store")["useAgentChatStore"];
let AgentHeaderTitle: typeof import("../src/react-app/domains/agents/agent-header")["AgentHeaderTitle"];
let AgentPanel: typeof import("../src/react-app/domains/agents/agent-panel")["AgentPanel"];
let agentToolsKey: typeof import("../src/react-app/domains/agents/use-agent-permissions")["agentToolsKey"];
let agentListKey: typeof import("../src/react-app/domains/agents/use-agents")["agentListKey"];
beforeAll(async () => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  ({ agentConnectorsSummary, agentSkillsSummary } = await import("../src/react-app/domains/agents/agent-can-use"));
  useAgentChatStore = (await import("../src/react-app/domains/agents/agent-chat-store")).useAgentChatStore;
  AgentHeaderTitle = (await import("../src/react-app/domains/agents/agent-header")).AgentHeaderTitle;
  AgentPanel = (await import("../src/react-app/domains/agents/agent-panel")).AgentPanel;
  agentToolsKey = (await import("../src/react-app/domains/agents/use-agent-permissions")).agentToolsKey;
  agentListKey = (await import("../src/react-app/domains/agents/use-agents")).agentListKey;
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  useAgentChatStore.setState({ chats: {}, panel: null });
});

const skills = [
  { id: "s1", capability: "plugin:p:s1", name: "release-notes", title: "Release notes", description: "Draft notes", granted: true },
  { id: "s2", capability: "plugin:p:s2", name: "other", title: "Other", description: "Off", granted: false },
];

test("names connectors that are usable, including those that ask first, and keeps the list short", () => {
  const summary = agentConnectorsSummary({ connections: [...unavailable, connection("Slack"), connection("Linear"), connection("Calendar")] });
  expect(summary).toBe("Slack, Linear +1");
});

test("names a connector that is off apart from the tools its owner picked", () => {
  expect(agentConnectorsSummary({ connections: [connection("Turned off", { blocked: true }), connection("Notion", { blocked: true, onlyChosenTools: true })] })).toBe("Notion");
});

test("keeps granted skills out of the connectors summary and names them on their own", () => {
  const catalog = { connections: [connection("Turned off", { blocked: true })], skills };
  expect(agentConnectorsSummary(catalog)).toBe("No connectors yet. It’ll ask when it needs one.");
  expect(agentSkillsSummary(catalog)).toBe("Release notes");
  expect(agentSkillsSummary({ connections: [connection("Slack")], skills: [skills[1]] })).toBe("No skills yet.");
});

test("does not confuse an empty catalog with loading or an unavailable catalog", () => {
  expect(agentConnectorsSummary({ connections: unavailable })).toBe("No connectors yet. It’ll ask when it needs one.");
  expect(agentConnectorsSummary(undefined)).toBeNull();
  expect(agentConnectorsSummary(undefined, true)).toBe("Couldn’t check connectors");
  expect(agentSkillsSummary(undefined)).toBeNull();
  expect(agentSkillsSummary(undefined, true)).toBe("Couldn’t check skills");
});

test.each([false, true])("only the panel says what the agent can use, and Manage opens Connectors (compact: %s)", async (compact) => {
  const timestamp = "2026-11-26T12:00:00.000Z";
  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage messages", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 1,
    routines: [{ id: "routine", name: "Check messages", state: "active", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, nextDueAt: null, latestRun: null }],
  });
  const runCalls: Array<{ organizationId: string; agentId: string; routineId: string | undefined }> = [];
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: { ...createDenClient({ baseUrl }), getPersonalAgentTools: async () => ({ connections: [] }),
      getPersonalAgentMemory: async () => ({ notes: "", version: 0, updatedAt: null, updatedBy: null, canEdit: true, routines: [] }),
      runPersonalAgentNow: async (organizationId, agentId, input) => {
        runCalls.push({ organizationId, agentId, routineId: input.routineId });
        throw new DenApiError(409, "personal_agent_run_queue_full", "Queue full");
      } },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, agent.agent.id), { connections: [] });
  const container = document.createElement("div");
  document.body.append(container);
  root = (await import("react-dom/client")).createRoot(container);
  useAgentChatStore.getState().open({ ...runtime, sessionId: "agent-chat", agentId: agent.agent.id });
  await act(async () => root?.render(
    <QueryClientProvider client={cache}>
      <PersonalAgentsProvider value={runtime}>
        <AgentHeaderTitle sessionId="agent-chat">Regular chat</AgentHeaderTitle>
        <AgentPanel sessionId="agent-chat" compact={compact} />
      </PersonalAgentsProvider>
    </QueryClientProvider>,
  ));
  const element = (selector: string) => {
    const found = container.querySelector(selector) ?? document.body.querySelector(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  const click = async (selector: string) => { await act(async () => element(selector).click()); };
  const panelSummary = '[data-agent-can-use="connectors"]';
  expect(container.querySelector("[data-agent-can-use]")).toBeNull();
  expect(container.querySelector("[data-agent-panel]")).toBeNull();
  await click('[data-agent-header="agent"]');
  expect(element("[data-agent-panel]").getAttribute("role")).toBe(compact ? "dialog" : null);
  expect(element("[data-agent-can-use-empty='connectors']").textContent).toBe("No connectors yet. It’ll ask when it needs one.");
  expect(element(panelSummary).getAttribute("aria-label")).toBe("Manage connectors: No connectors yet. It’ll ask when it needs one.");
  expect(container.querySelector("[data-agent-can-use='skills']") ?? document.body.querySelector("[data-agent-can-use='skills']")).toBeNull();
  await click("[data-agent-run-now]");
  await act(async () => { await Bun.sleep(20); });
  expect(runCalls).toEqual([{ organizationId: "org", agentId: "agent", routineId: "routine" }]);
  expect(element("[data-agent-panel] [data-agent-run-queue]").textContent).toContain("several runs waiting");
  await click(panelSummary);
  expect(element("[data-agent-settings] h3").textContent).toBe("What it can use");
  expect(useAgentChatStore.getState().panel?.scope).toBe("connectors");
});

async function renderPanel(getTools: AgentsRuntime["client"]["getPersonalAgentTools"], cached?: { connections: PersonalAgentConnectionTools[]; skills?: typeof skills }) {
  const timestamp = "2026-11-26T12:00:00.000Z";
  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage messages", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0,
    routines: [],
  });
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: { ...createDenClient({ baseUrl }), getPersonalAgentTools: getTools,
      getPersonalAgentMemory: async () => ({ notes: "", version: 0, updatedAt: null, updatedBy: null, canEdit: true, routines: [] }) },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  if (cached) cache.setQueryData(agentToolsKey(runtime, agent.agent.id), cached);
  const container = document.createElement("div");
  document.body.append(container);
  root = (await import("react-dom/client")).createRoot(container);
  useAgentChatStore.getState().open({ ...runtime, sessionId: "agent-chat", agentId: agent.agent.id });
  await act(async () => root?.render(
    <QueryClientProvider client={cache}>
      <PersonalAgentsProvider value={runtime}>
        <AgentHeaderTitle sessionId="agent-chat">Regular chat</AgentHeaderTitle>
        <AgentPanel sessionId="agent-chat" />
      </PersonalAgentsProvider>
    </QueryClientProvider>,
  ));
  const find = (selector: string) => container.querySelector(selector);
  const element = (selector: string) => {
    const found = find(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  const click = async (selector: string) => { await act(async () => element(selector).click()); };
  await click('[data-agent-header="agent"]');
  await act(async () => { await Bun.sleep(20); });
  return { container, find, element, click };
}

test("connectors and skills are two sections, each with its own Manage that opens Settings on that list", async () => {
  const catalog = {
    connections: [connection("Slack"), connection("Linear", { blocked: true }), connection("computer", { name: "Computer", blocked: true })],
    skills: [...skills, { id: "s3", capability: "plugin:p:s3", name: "long-guide", title: "Long guide", description: "A".repeat(120), granted: true }],
  };
  const { container, find, element, click } = await renderPanel(async () => catalog, catalog);

  const connectors = element("[data-agent-can-use-section='connectors']");
  const skillList = element("[data-agent-can-use-section='skills']");
  expect(Array.from(connectors.querySelectorAll("[data-agent-can-use-row]"), (row) => row.getAttribute("data-agent-can-use-row"))).toEqual(["Slack"]);
  expect(connectors.querySelector("[data-agent-can-use-skill]")).toBeNull();
  expect(connectors.querySelector("[data-agent-computer-access]")?.textContent).toContain("Computer");
  expect(connectors.textContent).toContain("1 more is off. It’ll ask when it needs it.");
  expect(Array.from(skillList.querySelectorAll("[data-agent-can-use-skill]"), (row) => row.getAttribute("data-agent-can-use-skill"))).toEqual(["release-notes", "long-guide"]);
  expect(skillList.querySelector("[data-agent-can-use-row]")).toBeNull();
  expect(skillList.querySelector("[data-agent-can-use-skill='release-notes'] [data-agent-can-use-skill-description]")?.textContent).toBe("Draft notes");
  expect(Array.from(skillList.querySelectorAll("li span"), (span) => span.textContent)).not.toContain("Skill");
  expect(element("[data-agent-can-use='connectors']").getAttribute("aria-label")).toBe("Manage connectors: Slack");
  expect(element("[data-agent-can-use='skills']").getAttribute("aria-label")).toBe("Manage skills: Release notes, Long guide");
  expect(skillList.querySelector("[data-agent-can-use-skill='long-guide'] [data-agent-can-use-skill-description]")).toBeNull();

  await click("[data-agent-can-use='skills']");
  expect(element("[data-agent-settings-scope-item='skills']").getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-agent-skills]")).not.toBeNull();
  expect(find("[data-agent-connectors]")).toBeNull();

  await click("[data-agent-settings-back]");
  await click("[data-agent-can-use='connectors']");
  expect(element("[data-agent-settings-scope-item='connectors']").getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-agent-connectors]")).not.toBeNull();
  expect(find("[data-agent-skills]")).toBeNull();

  await click("[data-agent-settings-back]");
  await click("[data-agent-settings-open]");
  expect(element("[data-agent-settings-scope-item='all']").getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-agent-connectors]")).not.toBeNull();
  expect(find("[data-agent-skills]")).not.toBeNull();
  expect(container.textContent).not.toContain("Choose which apps");
});

test("each section says when it has nothing yet", async () => {
  const catalog = { connections: [connection("Linear", { blocked: true })], skills: [skills[1]] };
  const { element } = await renderPanel(async () => catalog, catalog);
  expect(element("[data-agent-can-use-empty='connectors']").textContent).toBe("No connectors yet. It’ll ask when it needs one.");
  expect(element("[data-agent-can-use-empty='skills']").textContent).toBe("No skills yet.");
  expect(element("[data-agent-can-use-section='connectors']").textContent).not.toContain("more is off");
});

test("both sections hold their place while loading", async () => {
  const { find } = await renderPanel(() => new Promise(() => {}));
  expect(find("[data-agent-can-use-section='connectors'] [data-slot='skeleton']")).not.toBeNull();
  expect(find("[data-agent-can-use-section='skills'] [data-slot='skeleton']")).not.toBeNull();
});

test("each section says it couldn't check, and Retry fills both in", async () => {
  let fail = true;
  const { find, element, click } = await renderPanel(async () => {
    if (fail) throw new Error("offline");
    return { connections: [connection("Slack")], skills };
  });
  expect(element("[data-agent-can-use-failed='connectors']").textContent).toBe("Couldn’t check connectors");
  expect(element("[data-agent-can-use-failed='skills']").textContent).toBe("Couldn’t check skills");
  fail = false;
  await click("[data-agent-can-use-section='connectors'] [data-agent-can-use-retry]");
  await act(async () => { await Bun.sleep(20); });
  expect(find("[data-agent-can-use-failed]")).toBeNull();
  expect(find("[data-agent-can-use-row='Slack']")).not.toBeNull();
  expect(find("[data-agent-can-use-skill='release-notes']")).not.toBeNull();
});
