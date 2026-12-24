/** @jsxImportSource react */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import type { NativeContextMenuRequest } from "../src/app/lib/desktop-types";
import { createDenClient } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const timestamp = "2026-12-01T12:00:00.000Z";
const detail = (id: string, name: string, role: PersonalAgentRole) => personalAgentDetailSchema.parse({
  agent: { id, organizationId: "org", ownerMemberId: "member", name, state: "active", currentRevisionId: `${id}-revision`, createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
  revision: { id: `${id}-revision`, agentId: id, version: 1, brief: "Triage", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
  routineCount: 0, routines: [], role,
});

test("saved order puts known rows first and keeps new rows after them", async () => {
  const { orderAgentRows, moveAgentRow } = await import("../src/react-app/domains/agents/agent-sidebar-section");
  const rows = ["a", "b", "c", "d"].map((key) => ({ key }));
  expect(orderAgentRows(rows, ["c", "gone", "a"]).map((row) => row.key)).toEqual(["c", "a", "b", "d"]);
  expect(moveAgentRow(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
  expect(moveAgentRow(["a", "b", "c"], "a", "c", true)).toEqual(["b", "c", "a"]);
  expect(moveAgentRow(["a", "b", "c"], "a", "missing", true)).toEqual(["a", "b", "c"]);
});

test("agents in the sidebar can be dragged into a new order and deleted by their owner", async () => {
  const { AgentSidebarSection } = await import("../src/react-app/domains/agents/agent-sidebar-section");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentOrderKey, useAgentChatStore } = await import("../src/react-app/domains/agents/agent-chat-store");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");

  const archived: string[] = [];
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: null,
    client: {
      ...createDenClient({ baseUrl }),
      archivePersonalAgent: async (_organizationId, agentId) => {
        archived.push(agentId);
        return detail(agentId, "Weekly report", "owner");
      },
      listPersonalAgents: async () => ({ items: [detail("inbox", "Inbox helper", "owner"), detail("standup", "Standup notes", "collaborator")], nextCursor: null }),
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [
    detail("inbox", "Inbox helper", "owner"),
    detail("weekly", "Weekly report", "owner"),
    detail("standup", "Standup notes", "collaborator"),
  ]);
  const platform = {
    ...createDefaultPlatform(),
    showContextMenu: async (_request: NativeContextMenuRequest) => "delete-agent",
  };

  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  await act(async () => root.render(
    <PlatformProvider value={platform}>
      <QueryClientProvider client={cache}>
        <PersonalAgentsProvider value={runtime}>
          <SidebarProvider>
            <AgentSidebarSection />
          </SidebarProvider>
        </PersonalAgentsProvider>
      </QueryClientProvider>
    </PlatformProvider>,
  ));
  const element = (selector: string) => {
    const found = document.querySelector(selector);
    if (!(found instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
    return found;
  };
  const order = () => [...document.querySelectorAll("[data-agent-row]")].map((row) => row.getAttribute("data-agent-row"));
  expect(order()).toEqual(["inbox", "weekly", "standup"]);

  const transfer = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...transfer.keys()]; },
    setData: (type: string, value: string) => { transfer.set(type, value); },
    getData: (type: string) => transfer.get(type) ?? "",
    effectAllowed: "none",
    dropEffect: "none",
  };
  const drag = (selector: string, type: string, clientY = 1) => act(async () => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer, clientY });
    element(selector).dispatchEvent(event);
  });
  await drag('[data-agent-drag-row="standup"]', "dragstart");
  await drag('[data-agent-drag-row="inbox"]', "dragover");
  expect(element('[data-agent-drag-row="inbox"]').getAttribute("data-agent-drop-position")).toBe("after");
  await drag('[data-agent-drag-row="inbox"]', "drop", -1);
  await drag('[data-agent-drag-row="standup"]', "dragend");

  expect(order()).toEqual(["standup", "inbox", "weekly"]);
  expect(useAgentChatStore.getState().order[agentOrderKey(runtime)]).toEqual(["standup", "inbox", "weekly"]);

  await act(async () => {
    element('[data-agent-row="weekly"]').dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    await Bun.sleep(20);
  });
  expect(element("[data-agent-delete-dialog]").textContent).toContain("Delete Weekly report?");
  await act(async () => {
    element("[data-agent-delete-confirm]").click();
    await Bun.sleep(20);
  });

  expect(archived).toEqual(["weekly"]);
  expect(order()).toEqual(["standup", "inbox"]);
  await act(async () => root.unmount());
});
