import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentChatTurn, type PersonalAgentDetail } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import { createDenClient } from "../src/app/lib/den";
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
let root: Root | null = null;
let agentActivity: typeof import("../src/react-app/domains/agents/agent-activity")["agentActivity"];
let agentHistory: typeof import("../src/react-app/domains/agents/agent-activity")["agentHistory"];
let useAgentChatStore: typeof import("../src/react-app/domains/agents/agent-chat-store")["useAgentChatStore"];
let AgentHeaderTitle: typeof import("../src/react-app/domains/agents/agent-header")["AgentHeaderTitle"];
let AgentPanel: typeof import("../src/react-app/domains/agents/agent-panel")["AgentPanel"];
let agentToolsKey: typeof import("../src/react-app/domains/agents/use-agent-permissions")["agentToolsKey"];
let agentListKey: typeof import("../src/react-app/domains/agents/use-agents")["agentListKey"];
let standingThreadKey: typeof import("../src/react-app/domains/agents/use-agents")["standingThreadKey"];
beforeAll(async () => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  ({ agentActivity, agentHistory } = await import("../src/react-app/domains/agents/agent-activity"));
  useAgentChatStore = (await import("../src/react-app/domains/agents/agent-chat-store")).useAgentChatStore;
  AgentHeaderTitle = (await import("../src/react-app/domains/agents/agent-header")).AgentHeaderTitle;
  AgentPanel = (await import("../src/react-app/domains/agents/agent-panel")).AgentPanel;
  agentToolsKey = (await import("../src/react-app/domains/agents/use-agent-permissions")).agentToolsKey;
  ({ agentListKey, standingThreadKey } = await import("../src/react-app/domains/agents/use-agents"));
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  useAgentChatStore.setState({ chats: {}, panel: null, sides: {} });
});

const NOW = Date.parse("2026-11-26T12:00:00.000Z");
const iso = (at: number) => new Date(at).toISOString();
const identities = [{ id: "mcp:slack", name: "Slack", connectionId: "slack", iconUrl: null, serviceUrl: null, toolNamespace: null }];

type Routine = PersonalAgentDetail["routines"][number];

function detail(overrides: { routines?: Array<Partial<Routine>>; openRequestCount?: number; pausedAt?: string | null } = {}) {
  const routines = overrides.routines ?? [{}];
  return personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Inbox helper", state: "active", currentRevisionId: "revision",
      createdAt: iso(NOW), updatedAt: iso(NOW), archivedAt: null, pausedAt: overrides.pausedAt ?? null },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage messages", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: iso(NOW) },
    routineCount: routines.length,
    routines: routines.map((routine, index) => ({
      id: `routine-${index}`, name: "Check messages", state: "active", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
      nextDueAt: iso(NOW + 60 * 60 * 1_000), latestRun: null, ...routine,
    })),
    openRequestCount: overrides.openRequestCount ?? 0,
  });
}

const search = (status: string) => ({
  type: "tool" as const, id: "search", name: "openwork-cloud_execute_capability", status,
  input: JSON.stringify({ name: "mcp:slack:slack_search_public", arguments: { query: "launch" } }),
  output: status === "completed" ? "{}" : null, error: null, truncated: false,
});

function turn(overrides: Partial<PersonalAgentChatTurn> = {}): PersonalAgentChatTurn {
  return { id: "turn", clientMessageId: "message", message: "Find the launch updates", status: "running", reply: null, error: null,
    createdAt: iso(NOW - 40_000), finishedAt: null, ...overrides };
}

test("a reply in progress reads like the chat: the running step now, finished steps in the past tense", () => {
  const running = agentActivity({ agent: detail(), turns: [turn({ parts: [search("running")] })], identities, now: NOW });
  expect(running).toMatchObject({ state: "working", label: "Searching Slack for “launch”", icon: "app", connectionId: "slack", request: "Find the launch updates", since: NOW - 40_000 });
  expect(running.steps).toEqual([{ key: "search", label: "Searching Slack for “launch”", done: false, connectionId: "slack", connectionName: "Slack" }]);

  const writing = agentActivity({ agent: detail(), turns: [turn({ parts: [search("completed"), { type: "text", text: "Two updates" }] })], identities, now: NOW });
  expect(writing).toMatchObject({ state: "working", label: "Writing", icon: "thinking" });
  expect(writing.steps.map((step) => [step.label, step.done])).toEqual([["Searched Slack for “launch”", true]]);

  expect(agentActivity({ agent: detail(), turns: [turn()], identities, now: NOW })).toMatchObject({ state: "working", label: "Thinking", steps: [] });
});

test("work in its browser can be watched, and is the step in progress", () => {
  const activity = agentActivity({
    agent: detail(),
    turns: [turn({ parts: [search("completed")], desktop: { views: ["browser"], status: "working", summary: "Checking the launch page" } })],
    identities, now: NOW,
  });
  expect(activity).toMatchObject({ state: "working", label: "Checking the launch page", icon: "browser", watch: "browser" });
  expect(activity.steps.map((step) => [step.label, step.done])).toEqual([["Searched Slack for “launch”", true], ["Checking the launch page", false]]);
  expect(agentActivity({ agent: detail(), turns: [turn({ desktop: { views: ["computer"], status: "working" } })], identities, now: NOW }))
    .toMatchObject({ label: "Using its computer", watch: "computer" });
  expect(agentActivity({ agent: detail(), turns: [turn({ status: "succeeded", desktop: { views: ["browser"], status: "completed" } })], identities, now: NOW }).watch).toBeNull();
});

test("with nothing in progress the status is the schedule, an approval, or a pause", () => {
  const idle = (agent: PersonalAgentDetail) => agentActivity({ agent, turns: [turn({ status: "succeeded" })], identities, now: NOW });
  expect(idle(detail())).toMatchObject({ state: "on", steps: [], watch: null });
  expect(idle(detail()).label.startsWith("On · next run today at ")).toBe(true);
  expect(idle(detail({ routines: [{ nextDueAt: null }] }))).toMatchObject({ state: "on", label: "On" });
  expect(idle(detail({ routines: [{ state: "inactive" }] }))).toMatchObject({ state: "off", label: "Routines paused" });
  expect(idle(detail({ routines: [] }))).toMatchObject({ state: "ready", label: "Ready" });
  expect(idle(detail({ openRequestCount: 1 }))).toMatchObject({ state: "waiting", label: "Waiting for your OK" });
  expect(idle(detail({ pausedAt: iso(NOW) }))).toMatchObject({ state: "paused", label: "Paused by an admin" });
  const run = { id: "run", status: "running" as const, createdAt: iso(NOW - 5_000), finishedAt: null };
  expect(idle(detail({ routines: [{ latestRun: run }], openRequestCount: 1 }))).toMatchObject({ state: "working", label: "Running Check messages", icon: "routine", since: NOW - 5_000 });
  expect(agentActivity({ agent: detail({ pausedAt: iso(NOW) }), turns: [turn()], identities, now: NOW }).state).toBe("paused");
});

test("history lists requests and routine runs newest first, without the approval follow-ups", () => {
  const history = agentHistory({
    agent: detail({ routines: [{ latestRun: { id: "run", status: "failed", createdAt: iso(NOW - 7_200_000), finishedAt: iso(NOW - 7_100_000) } }] }),
    turns: [
      turn({ id: "old", clientMessageId: "old", message: "Draft the reply", status: "succeeded", parts: [search("completed")], createdAt: iso(NOW - 86_400_000), finishedAt: iso(NOW - 86_300_000) }),
      turn({ id: "continue", clientMessageId: "approval_continue_request", message: "Approved — continue with the previous request.", status: "succeeded", finishedAt: iso(NOW - 50_000) }),
      turn({ id: "failed", clientMessageId: "failed", message: "Pull the numbers", status: "failed", finishedAt: iso(NOW - 3_600_000) }),
      turn(),
    ],
    identities,
  });
  expect(history.map((entry) => [entry.key, entry.kind, entry.status, entry.steps.length])).toEqual([
    ["chat:turn", "chat", "working", 0],
    ["chat:failed", "chat", "failed", 0],
    ["run:run", "routine", "failed", 0],
    ["chat:old", "chat", "done", 1],
  ]);
  expect(history[3]?.steps[0]).toMatchObject({ label: "Searched Slack for “launch”", done: true });
});

test("the panel keeps one two-line activity row, and a click opens the full view with the history", async () => {
  const baseUrl = "https://den.example.test";
  const tools = { connections: [{ connectionId: "slack", name: "Slack", available: true, blocked: false, onlyChosenTools: false, lockedByOrganization: false, sharedLogin: null, canShareLogin: false, tools: [] }], skills: [] };
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: "agent-chat",
    client: { ...createDenClient({ baseUrl }), getPersonalAgentTools: async () => tools,
      getPersonalAgentMemory: async () => ({ notes: "", version: 0, updatedAt: null, updatedBy: null, canEdit: true, routines: [] }) },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const agent = detail();
  const earlier = turn({ id: "earlier", clientMessageId: "earlier", message: "Draft the reply", status: "succeeded", parts: [search("completed")],
    createdAt: iso(Date.now() - 3_600_000), finishedAt: iso(Date.now() - 3_500_000) });
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [agent]);
  cache.setQueryData(agentToolsKey(runtime, "agent"), tools);
  cache.setQueryData(standingThreadKey(runtime, "agent"), { turns: [earlier] });
  const container = document.createElement("div");
  document.body.append(container);
  root = (await import("react-dom/client")).createRoot(container);
  useAgentChatStore.getState().open({ ...runtime, sessionId: "agent-chat", agentId: "agent" });
  await act(async () => root?.render(
    <QueryClientProvider client={cache}>
      <PersonalAgentsProvider value={runtime}>
        <AgentHeaderTitle sessionId="agent-chat">Regular chat</AgentHeaderTitle>
        <AgentPanel sessionId="agent-chat" />
      </PersonalAgentsProvider>
    </QueryClientProvider>,
  ));
  const element = (selector: string) => {
    const found = container.querySelector(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  const click = async (selector: string) => { await act(async () => element(selector).click()); };
  const rowLines = () => Array.from(element("[data-agent-activity-open]").querySelectorAll("[data-agent-activity-line]")).map((line) => line.textContent);

  await click('[data-agent-header="agent"]');
  expect(element("[data-agent-identity] [data-agent-status]").getAttribute("data-agent-status")).toBe("on");
  expect(container.querySelector("[data-agent-header-status]")).toBeNull();
  expect(element("[data-agent-activity-open]").getAttribute("data-agent-activity-state")).toBe("recent");
  expect(rowLines()[0]).toBe("Draft the reply");
  expect(rowLines()[1]?.startsWith("Done · ")).toBe(true);
  expect(rowLines()).toHaveLength(2);
  expect(container.querySelector("[data-agent-working-on]")).toBeNull();

  const live = turn({ parts: [search("running")], createdAt: iso(Date.now() - 40_000) });
  await act(async () => { cache.setQueryData(standingThreadKey(runtime, "agent"), { turns: [earlier, live] }); });
  expect(element("[data-agent-identity] [data-agent-status]").textContent).toMatch(/^Searching Slack for “launch”· 4[01]s$/);
  expect(element("[data-agent-header-status]").textContent).toContain("Searching Slack for “launch”");
  expect(element("[data-agent-activity-open]").getAttribute("data-agent-activity-state")).toBe("working");
  expect(rowLines()[0]).toBe("Find the launch updates");
  expect(rowLines()[1]).toMatch(/^Step 1 · Searching Slack for “launch”· 4[01]s$/);
  expect(rowLines()).toHaveLength(2);
  expect(container.querySelector("[data-agent-working-on]")).toBeNull();
  expect(container.querySelector("[data-agent-can-use-section]")).not.toBeNull();

  await click("[data-agent-activity-open]");
  expect(useAgentChatStore.getState().panel?.view).toBe("activity");
  expect(container.querySelector("[data-agent-can-use-section]")).toBeNull();
  expect(element("[data-agent-working-on]").textContent).toContain("Find the launch updates");
  expect(element("[data-agent-working-on]").textContent).toContain("Searching Slack for “launch”");
  expect(container.querySelector("[data-agent-watch]")).toBeNull();
  expect(Array.from(container.querySelectorAll("[data-agent-history-entry]")).map((entry) => entry.getAttribute("data-agent-history-entry"))).toEqual(["chat:earlier"]);
  expect(container.querySelector("[data-agent-history-entry] ol")).toBeNull();
  await click("[data-agent-history-entry] button");
  expect(element("[data-agent-history-entry] ol").textContent).toBe("Searched Slack for “launch”");

  await act(async () => {
    cache.setQueryData(standingThreadKey(runtime, "agent"), { turns: [earlier, { ...live, desktop: { views: ["browser"], status: "working" } }] });
  });
  await click("[data-agent-watch='browser']");
  expect(Object.values(useAgentChatStore.getState().sides)[0]?.opened).toEqual({ kind: "desktop", view: "browser" });

  await click("[data-agent-activity-back]");
  expect(useAgentChatStore.getState().panel?.view).toBe("overview");
  expect(rowLines()).toHaveLength(2);
});
