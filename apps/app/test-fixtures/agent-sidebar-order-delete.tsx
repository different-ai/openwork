import { createRoot } from "react-dom/client"
import { personalAgentDetailSchema, type PersonalAgentRole } from "@openwork/types/den/personal-agents"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createDenClient } from "../src/app/lib/den"
import { SidebarProvider } from "../src/components/ui/sidebar"
import { Toaster } from "../src/components/ui/sonner"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { agentOrderKey, useAgentChatStore } from "../src/react-app/domains/agents/agent-chat-store"
import { AgentSidebarSection } from "../src/react-app/domains/agents/agent-sidebar-section"
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime"
import { agentListKey } from "../src/react-app/domains/agents/use-agents"
import { PlatformProvider, createDefaultPlatform } from "../src/react-app/kernel/platform"
import "../src/app/index.css"

const state = new URLSearchParams(location.search).get("state") ?? "list"
const timestamp = "2026-12-01T12:00:00.000Z"
const detail = (id: string, name: string, role: PersonalAgentRole, ownerName: string) => personalAgentDetailSchema.parse({
  agent: { id, organizationId: "org", ownerMemberId: "member", name, state: "active", currentRevisionId: `${id}-revision`, createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
  revision: { id: `${id}-revision`, agentId: id, version: 1, brief: "Triage", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
  routineCount: 0, routines: [], role, owner: { memberId: `${id}-owner`, name: ownerName },
})

const baseUrl = "https://den.example.test"
const runtime: AgentsRuntime = {
  denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: null,
  client: {
    ...createDenClient({ baseUrl }),
    archivePersonalAgent: async (_organizationId, agentId) => detail(agentId, "Weekly report", "owner", "Sam Rivera"),
  },
  createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
}
const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } })
cache.setQueryData(agentListKey(runtime), [
  detail("inbox", "Inbox helper", "owner", "Sam Rivera"),
  detail("weekly", "Weekly report", "owner", "Sam Rivera"),
  detail("standup", "Standup notes", "collaborator", "Priya Shah"),
])
useAgentChatStore.setState({ order: state === "reordered" ? { [agentOrderKey(runtime)]: ["standup", "inbox", "weekly"] } : {} })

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
          <Toaster />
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

const row = (key: string) => waitFor(() => document.querySelector<HTMLElement>(`[data-agent-drag-row="${key}"]`))

void (async () => {
  if (state === "drag") {
    const dataTransfer = new DataTransfer()
    const source = await row("standup")
    const target = await row("inbox")
    source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer, clientY: rect.top + 2 }))
    return
  }
  if (state !== "menu" && state !== "locked" && state !== "dialog" && state !== "deleted") return
  const target = await waitFor(() => document.querySelector<HTMLElement>(`[data-agent-row="${state === "locked" ? "standup" : "weekly"}"]`))
  const rect = target.getBoundingClientRect()
  target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + rect.height / 2 }))
  if (state === "menu" || state === "locked") return
  const item = await waitFor(() => document.querySelector<HTMLElement>("[data-agent-delete]"))
  item.click()
  if (state === "dialog") return
  const confirm = await waitFor(() => document.querySelector<HTMLElement>("[data-agent-delete-confirm]"))
  confirm.click()
})()
