import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { RemoteDesktopScreenChrome } from "@openwork/remote-desktop";
import { personalAgentDetailSchema, type PersonalAgentToolCatalog } from "@openwork/types/den/personal-agents";
import { compose, createPartHost, PublicParts, type ClientApp, type Decisions, type PartPlan, type UI } from "@openwork/ui/modules";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";

import { createDenClient } from "../src/app/lib/den";
import { t } from "../src/i18n";
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

type Agents = NonNullable<UI["agents"]>;
const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let root: Root | undefined;
let container: HTMLDivElement;
let cache: QueryClient;

beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  cache?.clear();
  const { useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  useAgentChatStore.setState({ chats: {}, panel: null, sides: {} });
});

function plan(agents: Agents, changes?: Partial<Decisions>, competing?: Agents) {
  const app: ClientApp = {
    id: "test", version: "1", name: "Test",
    sources: [agents, ...(competing ? [competing] : [])].map((branch, index) => ({
      id: index ? "extra" : "team", version: "1", name: "Test", digest: "test", files: [], permissions: [],
      entry: "client.tsx", features: {}, exports: { agents: branch },
    })),
  };
  return compose(app, { app, workspaceId: "workspace", recording: false }, changes);
}

async function mount(view: ReactNode, seed?: (client: QueryClient) => void) {
  const { createRoot } = await import("react-dom/client");
  cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, gcTime: Infinity } } });
  seed?.(cache);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const host = createPartHost();
  await act(async () => root?.render(
    <QueryClientProvider client={cache}>
      <PublicParts environment={{ host }}>{view}</PublicParts>
    </QueryClientProvider>,
  ));
  return {
    host,
    commit: async (next: PartPlan = new Map()) => { await act(async () => host.commit(next)); },
  };
}

function get(selector: string) {
  const result = container.querySelector(selector);
  if (!(result instanceof HTMLElement)) throw new Error("Missing " + selector);
  return result;
}

async function click(selector: string) {
  await act(async () => get(selector).click());
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("a starter label conflict, a sibling renderer and a removable addition leave the host prompt and selection intact", async () => {
  const { AgentStarterChoices } = await import("../src/react-app/domains/agents/agent-greeting");
  const select = mock((_value: string) => {});
  const { commit } = await mount(<AgentStarterChoices onSelect={select} />);
  const watch = '[data-agent-choice="watch"]';
  const button = get(watch);
  const native = container.innerHTML;
  const changes: Agents = { chat: { starters: {
    watch: {
      label: "Track a channel",
      action: ({ invoke }) => { invoke(); invoke(); },
      after: [{ id: "example", render: () => <small>Example</small> }],
    },
    morning: { render: ({ invoke }) => <button type="button" data-custom-morning onClick={invoke}>Morning review</button> },
  } } };
  const competing: Agents = { chat: { starters: { watch: { label: "Monitor" } } } };
  const conflict = plan(changes, {}, competing);
  const target = "agents.chat.starters.watch.label";
  expect(conflict.report.choices.find(item => item.target === target)?.conflict).toBe(true);
  await commit(conflict.parts);
  expect(button.textContent).toContain(t("agents.starter_watch"));
  const choose = { [target]: "team/main" };
  const resolved = plan(changes, { choose }, competing);
  await commit(resolved.parts);
  expect(get(watch)).toBe(button);
  expect(button.textContent).toContain("Track a channel");
  expect(button.nextElementSibling?.textContent).toBe("Example");
  expect(JSON.stringify(resolved.report)).not.toContain(t("agents.starter_watch_prompt"));
  const item = resolved.report.items.find(item => item.target === "agents.chat.starters.watch");
  if (!item) throw new Error("Missing addition");
  await commit(plan(changes, { choose, disabled: [item.id] }, competing).parts);
  expect(container.querySelector("small")).toBeNull();
  expect(button.textContent).toContain("Track a channel");
  await click(watch);
  await click("[data-custom-morning]");
  expect(select.mock.calls).toEqual([[t("agents.starter_watch_prompt")], [t("agents.starter_morning_prompt")]]);
  await commit();
  expect(container.innerHTML).toBe(native);
});

test("composed panel links still reach scoped Settings, keep disabled controls and preserve live search on restore", async () => {
  const { AgentHeaderTitle } = await import("../src/react-app/domains/agents/agent-header");
  const { AgentPanel } = await import("../src/react-app/domains/agents/agent-panel");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { agentToolsKey } = await import("../src/react-app/domains/agents/use-agent-permissions");
  const { useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const timestamp = "2026-11-26T12:00:00.000Z";
  const agent = personalAgentDetailSchema.parse({
    agent: { id: "agent", organizationId: "org", ownerMemberId: "member", name: "Private agent", state: "active",
      currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null, pausedAt: timestamp },
    revision: { id: "revision", agentId: "agent", version: 1, brief: "Private prompt", toolPolicy: { tools: {}, connections: {} },
      defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
    routineCount: 0, routines: [],
  });
  const catalog: PersonalAgentToolCatalog = {
    connections: [{ connectionId: "locked", name: "Private connector", available: true, blocked: false, onlyChosenTools: false,
      lockedByOrganization: true, sharedLogin: null, canShareLogin: false, tools: [] }], skills: [],
  };
  const scope = { denBaseUrl: "https://den.example.invalid", organizationId: "org", principal: "member", workspaceId: "workspace" };
  const update = mock(async () => agent);
  const runtime: AgentsRuntime = {
    ...scope, selectedSessionId: "session",
    client: { ...createDenClient({ baseUrl: scope.denBaseUrl }),
      updatePersonalAgent: update,
      getPersonalAgentTools: async () => catalog,
      getPersonalAgentMemory: async () => ({ notes: "Private memory", version: 1, updatedAt: null, updatedBy: null, canEdit: true, routines: [] }) },
    createSession: async () => null, openSession() {}, sessionState: async () => "open", renameSession() {},
  };
  useAgentChatStore.getState().open({ ...scope, sessionId: "session", agentId: "agent" });
  const { host, commit } = await mount(
    <PersonalAgentsProvider value={runtime}>
      <AgentHeaderTitle sessionId="session">Regular chat</AgentHeaderTitle>
      <AgentPanel sessionId="session" />
    </PersonalAgentsProvider>,
    client => {
      client.setQueryData(agentListKey(runtime), [agent]);
      client.setQueryData(agentToolsKey(runtime, "agent"), catalog);
    },
  );
  const seen: object[] = [];
  const observe = (value: object) => { seen.push(value); return null; };
  const reviewed = plan({
    status: { after: [{ id: "state", render: observe }] },
    panel: {
      identity: { after: [{ id: "identity", render: observe }] },
      run: { icon: () => <i data-run-mark />, after: [{ id: "run", render: observe }] },
      navigation: {
        render: ({ slots }) => <section data-links>{slots.settings}{slots.memory}</section>,
        settings: { label: "Access controls", action: ({ invoke }) => invoke() },
      },
    },
    settings: {
      search: { placeholder: "Look up a service", after: [{ id: "field", render: observe }] },
      connectors: { row: { after: [{ id: "lock", render: observe }] } },
    },
  });
  await commit(reviewed.parts);
  await click('[data-agent-header="agent"]');
  expect(get("[data-agent-run-now]").hasAttribute("disabled")).toBe(true);
  expect(get("[data-agent-run-now] [data-run-mark]")).toBeDefined();
  expect(get("[data-links]").firstElementChild).toBe(get("[data-agent-settings-open]"));
  expect(get("[data-agent-settings-open]").textContent).toBe("Access controls");
  expect(host.errors("agents.panel.navigation")).toBe(0);
  await click("[data-agent-settings-open]");
  expect(useAgentChatStore.getState().panel?.view).toBe("settings");
  expect(get("[data-agent-connection-switch]").getAttribute("aria-disabled")).toBe("true");
  await click("[data-agent-connection-switch]");
  expect(update).not.toHaveBeenCalled();
  const input = get("[data-agent-settings-search]");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing search field");
  expect(input.placeholder).toBe("Look up a service");
  await type(input, "Private search");
  expect(seen).toContainEqual({ state: "paused", announce: true });
  expect(seen).toContainEqual({ expanded: false, disabled: true, enabled: false });
  expect(JSON.stringify([seen, reviewed.report])).not.toContain("Private");
  await commit();
  expect(get("[data-agent-settings-search]")).toBe(input);
  expect(input.placeholder).toBe(t("agents.permissions_search_connectors_placeholder"));
  expect(input.value).toBe("Private search");
  expect(document.activeElement).toBe(input);
  await click("[data-agent-settings-back]");
  expect(get("[data-agent-settings-open]").textContent).toBe(t("agents.panel_settings_button"));
  expect(container.querySelector("[data-run-mark]")).toBeNull();
});

test("remote chrome retains native address state, stop and takeover safeguards when a composition changes", async () => {
  const { AgentDesktopChrome } = await import("../src/react-app/domains/agents/agent-desktop-chrome");
  const navigate = mock((_value: string) => true);
  const stop = mock(() => {});
  const history = mock(() => {});
  const chrome: RemoteDesktopScreenChrome = {
    view: "browser", views: ["browser", "computer"], control: true, paused: false, denied: false, livePage: null, stream: null,
    takeControl() {}, runAction: async () => false, setView() {}, viewSwitchDisabled: false, title: "Private title",
    state: "control", connected: true, agentPaused: true, stopping: false, stop,
    browser: {
      tabs: [], canSwitchTabs: false, canCloseTabs: false, url: "https://private.example.invalid/secret",
      address: "private.example.invalid", secure: true, loading: false, canGoBack: false, canGoForward: true,
      activateTab() {}, closeTab() {}, newTab() {}, navigate, history,
    },
  };
  const { commit } = await mount(<AgentDesktopChrome chrome={chrome} agentName="Private agent" running tabsHost={null} titlebar={false} onClose={() => {}} />);
  const field = get("[data-agent-desktop-toolbar] input");
  if (!(field instanceof HTMLInputElement)) throw new Error("Missing address");
  await type(field, "private draft");
  const seen: object[] = [];
  const observe = (value: object) => { seen.push(value); return null; };
  const change = plan({ desktop: {
    address: { placeholder: "Go to site", after: [{ id: "address", render: observe }] },
    back: { label: "Go back", icon: () => <i data-back-mark /> },
    status: { after: [{ id: "status", render: observe }] },
    stop: { after: [{ id: "stop", render: observe }] },
  } });
  await commit(change.parts);
  expect(get("[data-agent-desktop-toolbar] input")).toBe(field);
  expect(field.value).toBe("private draft");
  expect(field.placeholder).toBe("Go to site");
  expect(get('[aria-label="Go back"] [data-back-mark]')).toBeDefined();
  await click('[aria-label="Go back"]');
  expect(history).not.toHaveBeenCalled();
  expect(get('[data-agent-desktop-status="control"]').textContent).toContain("Private agent");
  expect(seen).toContainEqual({ state: "control" });
  expect(seen).toContainEqual({ disabled: false });
  expect(JSON.stringify([seen, change.report]).toLowerCase()).not.toContain("private");
  expect(navigate).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
  await commit();
  expect(field.placeholder).toBe(t("agents.desktop_address_placeholder"));
  expect(field.value).toBe("private draft");
  expect(document.activeElement).toBe(field);
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(navigate.mock.calls).toEqual([["private draft"]]);
  await click("[data-agent-desktop-stop]");
  expect(stop).toHaveBeenCalledTimes(1);
});

test("untyped contributions cannot own consent, sensitive inputs or remote actions", () => {
  const forged = { render: () => null, action: () => {} };
  for (const change of [
    { chat: { approval: forged } }, { chat: { change: forged } }, { chat: { composer: forged } },
    { desktop: { address: forged } }, { desktop: { stop: forged } }, { desktop: { newTab: forged } },
    { settings: { connectors: { row: { tools: forged } } } }, { settings: { budget: forged } },
    { panel: { run: forged } }, { memory: { save: forged } },
  ]) {
    const source: Agents = {};
    Object.assign(source, change);
    const result = plan(source);
    expect(result.report.features[0].error).toBeDefined();
    expect(result.parts.size).toBe(0);
  }
});
