import { createRoot } from "react-dom/client"
import { personalAgentDetailSchema, type PersonalAgentRole } from "@openwork/types/den/personal-agents"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createDenClient } from "../src/app/lib/den"
import { SidebarProvider } from "../src/components/ui/sidebar"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { AgentSidebarSection } from "../src/react-app/domains/agents/agent-sidebar-section"
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime"
import { agentListKey } from "../src/react-app/domains/agents/use-agents"
import { PlatformProvider, createDefaultPlatform } from "../src/react-app/kernel/platform"
import "../src/app/index.css"

const state = new URLSearchParams(location.search).get("state") ?? "menu"
const timestamp = "2026-12-01T12:00:00.000Z"
const detail = (id: string, name: string, role: PersonalAgentRole, ownerName: string) => personalAgentDetailSchema.parse({
  agent: { id, organizationId: "org", ownerMemberId: "member", name, state: "active", currentRevisionId: `${id}-revision`, createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
  revision: { id: `${id}-revision`, agentId: id, version: 1, brief: "Triage", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
  routineCount: 0, routines: [], role, owner: { memberId: `${id}-owner`, name: ownerName },
})

const baseUrl = "https://den.example.test"
const runtime: AgentsRuntime = {
  denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: null,
  client: { ...createDenClient({ baseUrl }), updatePersonalAgent: async (_organizationId, agentId, change) => detail(agentId, change.name ?? "", "owner", "Sam Rivera") },
  createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
}
const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } })
cache.setQueryData(agentListKey(runtime), [
  detail("inbox", "Inbox helper", "owner", "Sam Rivera"),
  detail("weekly", "Weekly report", "manager", "Ada Lovelace"),
  detail("standup", "Standup notes", "collaborator", "Priya Shah"),
])

const target = state === "locked" ? "standup" : "inbox"

const root = document.getElementById("root")
if (!root) throw new Error("Fixture root missing")
createRoot(root).render(
  <PlatformProvider value={{ ...createDefaultPlatform(), showContextMenu: undefined }}>
    <QueryClientProvider client={cache}>
      <PersonalAgentsProvider value={runtime}>
        <TooltipProvider>
          <SidebarProvider>
            <div className="flex h-screen w-64 flex-col bg-sidebar text-sidebar-foreground">
              <AgentSidebarSection />
            </div>
          </SidebarProvider>
        </TooltipProvider>
      </PersonalAgentsProvider>
    </QueryClientProvider>
  </PlatformProvider>,
)

const waitFor = async <T,>(find: () => T | null): Promise<T> => {
  for (;;) {
    const found = find()
    if (found) return found
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

void (async () => {
  const row = await waitFor(() => document.querySelector<HTMLElement>(`[data-agent-row="${target}"]`))
  const rect = row.getBoundingClientRect()
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + rect.height / 2 }))
  if (state !== "dialog") return
  const item = await waitFor(() => document.querySelector<HTMLElement>("[data-agent-rename]"))
  item.click()
  const input = await waitFor(() => document.querySelector<HTMLInputElement>("#rename-agent-name"))
  input.select()
})()
