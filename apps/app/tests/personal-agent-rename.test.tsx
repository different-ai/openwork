/** @jsxImportSource react */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personalAgentDetailSchema, type PersonalAgentRole, type UpdatePersonalAgent } from "@openwork/types/den/personal-agents";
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

test("right-clicking an agent in the desktop sidebar renames it, and the option is locked for collaborators", async () => {
  const { AgentSidebarSection } = await import("../src/react-app/domains/agents/agent-sidebar-section");
  const { PersonalAgentsProvider } = await import("../src/react-app/domains/agents/agents-runtime");
  const { agentListKey } = await import("../src/react-app/domains/agents/use-agents");
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
  const { SidebarProvider } = await import("../src/components/ui/sidebar");

  const saved: { agentId: string; change: UpdatePersonalAgent }[] = [];
  const menus: NativeContextMenuRequest[] = [];
  const baseUrl = "https://den.example.test";
  const runtime: AgentsRuntime = {
    denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: null,
    client: {
      ...createDenClient({ baseUrl }),
      updatePersonalAgent: async (_organizationId, agentId, change) => {
        saved.push({ agentId, change });
        return detail(agentId, change.name ?? "", "owner");
      },
    },
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
  };
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  cache.setQueryData(agentListKey(runtime), [detail("mine", "Inbox helper", "owner"), detail("theirs", "Standup notes", "collaborator")]);
  const platform = {
    ...createDefaultPlatform(),
    showContextMenu: async (request: NativeContextMenuRequest) => {
      menus.push(request);
      return "rename-agent";
    },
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
  const rightClick = (selector: string) => act(async () => {
    element(selector).dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    await Bun.sleep(20);
  });

  await rightClick('[data-agent-row="theirs"]');
  expect(menus.map((menu) => menu.items)).toEqual([[
    { type: "item", id: "rename-agent", label: "Rename agent (Owner or manager only)", enabled: false },
    { type: "separator" },
    { type: "item", id: "delete-agent", label: "Delete agent (Owner only)", enabled: false },
  ]]);
  expect(document.querySelector("[data-agent-rename-dialog]")).toBeNull();

  await rightClick('[data-agent-row="mine"]');
  expect(menus.map((menu) => menu.items)[1]).toEqual([
    { type: "item", id: "rename-agent", label: "Rename agent", enabled: true },
    { type: "separator" },
    { type: "item", id: "delete-agent", label: "Delete agent", enabled: true },
  ]);
  const input = element("#rename-agent-name");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing name field");
  expect(input.value).toBe("Inbox helper");

  await act(async () => {
    Reflect.get(Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value") ?? {}, "set")?.call(input, "  Mail helper ");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    element("[data-agent-rename-save]").click();
    await Bun.sleep(20);
  });

  expect(saved).toEqual([{ agentId: "mine", change: { name: "Mail helper" } }]);
  expect(element('[data-agent-row="mine"]').getAttribute("data-agent-name")).toBe("Mail helper");
  expect(element('[data-agent-row="theirs"]').getAttribute("data-agent-name")).toBe("Standup notes");
  await act(async () => root.unmount());
});
