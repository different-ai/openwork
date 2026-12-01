import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentConnectionTools, type PersonalAgentSkill, type PersonalAgentTool } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import { createDenClient } from "../src/app/lib/den";
import { searchAgentCatalog } from "../src/react-app/domains/agents/agent-catalog-search";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

function tool(name: string, title: string, write = false): PersonalAgentTool {
  return { name, title, write, access: write ? "ask" : "allow", chosen: null, lockedByOrganization: false, organizationRule: null };
}

function connection(connectionId: string, name: string, tools: PersonalAgentTool[], overrides: Partial<PersonalAgentConnectionTools> = {}): PersonalAgentConnectionTools {
  return {
    connectionId,
    name,
    available: true,
    blocked: false,
    onlyChosenTools: false,
    lockedByOrganization: false,
    sharedLogin: null,
    canShareLogin: false,
    tools,
    ...overrides,
  };
}

function skill(id: string, name: string, title: string, description: string, granted = false): PersonalAgentSkill {
  return { id, capability: `plugin:p:${id}`, name, title, description, granted };
}

const sampleConnections: PersonalAgentConnectionTools[] = [
  connection("openwork", "OpenWork", [
    tool("createSkill", "Create Skill", true),
    tool("listSkills", "List Skills", false),
  ], { blocked: true, onlyChosenTools: true }),
  connection("gws", "Google Workspace - Personal", [
    tool("gmail_list_messages", "List emails", false),
    tool("calendar_create_event", "Create calendar event", true),
  ]),
  connection("m365", "Microsoft 365", [
    tool("outlook_send_mail", "Send Outlook email", true),
  ], { blocked: true }),
  connection("slack", "Slack", [
    tool("slack_list_channels", "List channels", false),
    tool("slack_send_message", "Send message", true),
    tool("slack_send_as_bot", "Send as bot", true),
  ]),
  connection("notion", "Notion", [
    tool("notion_search", "Search pages", false),
    tool("notion_create_page", "Create page", true),
  ]),
  connection("linear", "Linear", [
    tool("linear_createIssue", "Create issue", true),
    tool("linear_list_issues", "List issues", false),
  ]),
];

const sampleSkills: PersonalAgentSkill[] = [
  skill("s1", "crm-pipeline-sync", "CRM pipeline sync", "Sync customer deals from Gmail and Slack into Notion", true),
  skill("s2", "triage-playbook", "Triage playbook", "Classify incoming bug reports and file issues", false),
  skill("s3", "log-crm-outreach", "Log CRM outreach", "Record outbound emails and LinkedIn notes", false),
  skill("s4", "release-notes", "Release notes", "Draft weekly changelog announcements for customers", false),
];

describe("agent catalog fuzzy search", () => {
  test("empty query returns everything in original order without auto-expanding", () => {
    const result = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "   ");
    expect(result.searching).toBe(false);
    expect(result.connections.map((entry) => entry.connection.connectionId)).toEqual(sampleConnections.map((c) => c.connectionId));
    expect(result.connections.every((entry) => !entry.autoExpand && entry.matchedTools === null)).toBe(true);
    expect(result.skills.map((entry) => entry.skill.id)).toEqual(sampleSkills.map((s) => s.id));
  });

  test("forgives typos in connector names and skills", () => {
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "slak").connections[0]?.connection.connectionId).toBe("slack");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "notoin").connections[0]?.connection.connectionId).toBe("notion");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "trige").skills[0]?.skill.name).toBe("triage-playbook");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "relase").skills[0]?.skill.name).toBe("release-notes");
  });

  test("supports aliases and multi-word acronyms", () => {
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "ow").connections[0]?.connection.connectionId).toBe("openwork");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "gws").connections[0]?.connection.connectionId).toBe("gws");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "m365").connections[0]?.connection.connectionId).toBe("m365");
    expect(searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "cps").skills[0]?.skill.name).toBe("crm-pipeline-sync");
  });

  test("matches specific tools inside connectors and auto-expands only those tools", () => {
    const slackSend = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "slack send");
    expect(slackSend.connections).toHaveLength(1);
    expect(slackSend.connections[0]?.connection.connectionId).toBe("slack");
    expect(slackSend.connections[0]?.autoExpand).toBe(true);
    expect(slackSend.connections[0]?.matchedTools?.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["slack_send_message", "slack_send_as_bot"]),
    );
    expect(slackSend.connections[0]?.matchedTools?.map((entry) => entry.name)).not.toContain("slack_list_channels");

    const createIssue = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "create isue");
    expect(createIssue.connections[0]?.connection.connectionId).toBe("linear");
    expect(createIssue.connections[0]?.autoExpand).toBe(true);
    expect(createIssue.connections[0]?.matchedTools?.map((entry) => entry.name)).toEqual(["linear_createIssue"]);
  });

  test("matches skill descriptions and ranks title matches ahead of description matches", () => {
    const result = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "linkedin");
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]?.skill.name).toBe("log-crm-outreach");
    expect(result.skills[0]?.matchedInDescription).toBe(true);

    const crm = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "crm");
    expect(crm.skills.map((entry) => entry.skill.name)).toEqual(["crm-pipeline-sync", "log-crm-outreach"]);
    expect(crm.skills[0]?.matchedInDescription).toBe(false);
  });

  test("returns no matches when terms do not match", () => {
    const result = searchAgentCatalog({ connections: sampleConnections, skills: sampleSkills }, "zzzznonexistent");
    expect(result.searching).toBe(true);
    expect(result.connections).toEqual([]);
    expect(result.skills).toEqual([]);
  });
});

let ownsDom = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AgentSettings search and scope UI", () => {
  test("searches connectors, tools, and skills, auto-expands tool matches, and recovers across tabs", async () => {
    const { AgentSettings } = await import("../src/react-app/domains/agents/agent-settings");
    const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
    const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
    const { createRoot } = await import("react-dom/client");

    const timestamp = "2026-11-30T12:00:00.000Z";
    const agent = personalAgentDetailSchema.parse({
      agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Sales Coach", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
      revision: { id: "revision", agentId: "agent", version: 1, brief: "Help with sales", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
      routineCount: 0,
      routines: [],
    });
    const baseUrl = "https://den.example.test";
    const runtime: AgentsRuntime = {
      denBaseUrl: baseUrl,
      organizationId: "org",
      principal: "member",
      workspaceId: "workspace",
      selectedSessionId: "agent-chat",
      client: {
        ...createDenClient({ baseUrl }),
        getPersonalAgentTools: () => new Promise(() => {}),
      },
      createSession: async () => null,
      openSession: () => {},
      sessionState: async () => "open",
      renameSession: () => {},
    };
    const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    cache.setQueryData(agentListKey(runtime), [agent]);
    cache.setQueryData(agentToolsKey(runtime, "agent"), { connections: sampleConnections, skills: sampleSkills });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(
      <QueryClientProvider client={cache}>
        <AgentSettings runtime={runtime} agent={agent} titlebar onBack={() => {}} onClose={() => {}} />
      </QueryClientProvider>,
    ));

    const query = <T extends HTMLElement = HTMLElement>(selector: string) => container?.querySelector<T>(selector) ?? null;
    const searchInput = query<HTMLInputElement>("[data-agent-settings-search]");
    expect(searchInput).not.toBeNull();
    expect(query("[data-panel-titlebar]")).not.toBeNull();
    expect(container.querySelectorAll("[data-agent-connection]").length).toBe(sampleConnections.length);
    expect(container.querySelectorAll("[data-agent-skill]").length).toBe(sampleSkills.length);

    // Search for a specific tool with a typo -> auto-expands Slack and filters to Send tools
    await act(async () => setInputValue(searchInput!, "slak send"));
    expect(container.querySelectorAll("[data-agent-connection]").length).toBe(1);
    expect(query('[data-agent-connection="Slack"]')).not.toBeNull();
    expect(query('[data-agent-tool="slack_send_message"]')).not.toBeNull();
    expect(query('[data-agent-tool="slack_list_channels"]')).toBeNull();

    // Clicking "Show all N tools" reveals the rest of Slack's tools
    await act(async () => query("[data-agent-connection-show-all-tools]")?.click());
    expect(query('[data-agent-tool="slack_list_channels"]')).not.toBeNull();

    // Switch to Skills tab while searching "slak send" -> empty state offers jumping to Connectors
    await act(async () => query('[data-agent-settings-scope-item="skills"]')?.click());
    expect(query("[data-agent-settings-search-empty]")).not.toBeNull();
    expect(query("[data-agent-settings-search-switch-scope]")?.textContent).toContain("Show 1 match in Connectors");
    await act(async () => query("[data-agent-settings-search-switch-scope]")?.click());
    expect(query('[data-agent-connection="Slack"]')).not.toBeNull();

    // Clear search restores full catalog + Spend/Budget
    await act(async () => query("[data-agent-settings-search-clear]")?.click());
    expect(searchInput!.value).toBe("");
    await act(async () => query('[data-agent-settings-scope-item="all"]')?.click());
    expect(container.querySelectorAll("[data-agent-connection]").length).toBe(sampleConnections.length);
    expect(container.querySelectorAll("[data-agent-skill]").length).toBe(sampleSkills.length);
  });
});
