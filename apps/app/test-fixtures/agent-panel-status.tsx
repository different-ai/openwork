import { useEffect, useState, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import {
  personalAgentDetailSchema,
  personalAgentMemorySchema,
  personalAgentStandingChatSchema,
  personalAgentToolCatalogSchema,
  type PersonalAgentChatTurn,
} from "@openwork/types/den/personal-agents"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createDenClient } from "../src/app/lib/den"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { agentChatKey, useAgentChatStore, type AgentPanelView } from "../src/react-app/domains/agents/agent-chat-store"
import { AgentHeaderTitle } from "../src/react-app/domains/agents/agent-header"
import { AgentPanel } from "../src/react-app/domains/agents/agent-panel"
import { PersonalAgentsProvider, type AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime"
import { agentToolsKey } from "../src/react-app/domains/agents/use-agent-permissions"
import { agentListKey, agentMemoryKey, standingThreadKey } from "../src/react-app/domains/agents/use-agents"
import "../src/app/index.css"

const params = new URLSearchParams(location.search)
const fixed = params.get("state")
const view: AgentPanelView = params.get("view") === "activity" ? "activity" : "overview"
const play = params.get("play") === "1"
const AGENT = "inbox"
const SESSION = "session"
const NAME = "Launch helper"
const REQUEST = "Check yesterday's Slack for launch updates and add anything new to the tracker"

type Scene = { id: string; turn?: Partial<PersonalAgentChatTurn>; routineRunning?: boolean; requests?: number; off?: boolean; paused?: boolean; fresh?: boolean }

const call = (id: string, capability: string, status: string, query?: string) => ({
  type: "tool" as const, id, name: "openwork-cloud_execute_capability", status,
  input: JSON.stringify({ name: capability, arguments: query ? { query } : {} }),
  output: status === "completed" ? "{}" : null, error: null, truncated: false,
})
const slack = (status: string) => call("slack", "mcp:slack:slack_search_public", status, "launch")
const notion = (status: string) => call("notion", "mcp:notion:notion_update_page", status)

const SCENES: Scene[] = [
  { id: "idle" },
  { id: "thinking", turn: { parts: [] } },
  { id: "slack", turn: { parts: [slack("running")] } },
  { id: "notion", turn: { parts: [slack("completed"), notion("running")] } },
  { id: "browser", turn: { parts: [slack("completed"), notion("completed")], desktop: { views: ["browser"], status: "working", summary: "Checking the launch page" } } },
  { id: "writing", turn: { parts: [slack("completed"), notion("completed"), { type: "text", text: "Here is what changed" }] } },
  { id: "waiting", requests: 1 },
  { id: "routine", routineRunning: true },
  { id: "off", off: true },
  { id: "paused", paused: true },
  { id: "empty", fresh: true },
]

const baseUrl = "https://den.example.test"
const now = Date.now()
const iso = (at: number) => new Date(at).toISOString()
const tomorrowNine = (() => { const day = new Date(now + 24 * 60 * 60 * 1_000); day.setHours(9, 0, 0, 0); return day.getTime() })()

const tools = (allow: number, ask: number) => [
  ...Array.from({ length: allow }, (_, index) => ({ name: `read_${index}`, title: `Read ${index}`, write: false, access: "allow" as const, chosen: null, lockedByOrganization: false })),
  ...Array.from({ length: ask }, (_, index) => ({ name: `write_${index}`, title: `Write ${index}`, write: true, access: "ask" as const, chosen: null, lockedByOrganization: false })),
]
const connection = (connectionId: string, name: string, allow: number, ask: number, extra: Record<string, unknown> = {}) => ({
  connectionId, name, available: true, blocked: false, lockedByOrganization: false, tools: tools(allow, ask), ...extra,
})
const catalog = personalAgentToolCatalogSchema.parse({
  connections: [
    connection("computer", "Computer", 1, 0),
    connection("slack", "Slack", 12, 7),
    connection("notion", "Notion", 41, 36),
    connection("linear", "Linear", 0, 0, { blocked: true }),
  ],
  skills: [{ id: "skill", capability: "skill:plan-my-day", name: "plan-my-day", title: "Plan my day", description: "A prioritized, time-blocked plan for today.", granted: true }],
})

function detail(scene: Scene) {
  const running = scene.routineRunning === true
  return personalAgentDetailSchema.parse({
    agent: { id: AGENT, organizationId: "org", ownerMemberId: "member", name: NAME, state: "active", currentRevisionId: "revision", createdAt: iso(now), updatedAt: iso(now), archivedAt: null, pausedAt: scene.paused ? iso(now) : null },
    revision: { id: "revision", agentId: AGENT, version: 1, brief: "Track the launch", toolPolicy: { tools: {}, connections: {} }, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: iso(now) },
    routineCount: scene.fresh ? 0 : 1,
    routines: scene.fresh ? [] : [{
      id: "routine", name: "Daily launch brief", state: scene.off ? "inactive" : "active",
      schedule: { kind: "daily", timezone: "America/Los_Angeles", hour: 9, minute: 0 },
      nextDueAt: scene.off ? null : iso(tomorrowNine),
      latestRun: { id: "run", status: running ? "running" : "succeeded", createdAt: iso(running ? Date.now() - 42_000 : now - 12 * 60 * 60 * 1_000), finishedAt: running ? null : iso(now - 12 * 60 * 60 * 1_000 + 60_000) },
    }],
    role: "owner", owner: { memberId: "member", name: "Sam Rivera" }, openRequestCount: scene.requests ?? 0,
  })
}

function thread(scene: Scene, startedAt: number) {
  const past = (id: string, message: string, agoMs: number, parts: PersonalAgentChatTurn["parts"], status: PersonalAgentChatTurn["status"] = "succeeded"): PersonalAgentChatTurn => ({
    id, clientMessageId: id, message, status, reply: status === "succeeded" ? "Done." : null, error: status === "failed" ? "failed" : null,
    parts, createdAt: iso(now - agoMs), finishedAt: iso(now - agoMs + 48_000),
  })
  const done = scene.fresh ? [] : [
    past("turn-a", "Draft a reply about the launch date", 26 * 3_600_000, [slack("completed"), notion("completed")]),
    past("turn-b", "Pull the signup numbers for the launch post", 5 * 3_600_000, [notion("completed")], "failed"),
    past("turn-c", "What is left on the launch checklist?", 3_600_000, [notion("completed"), slack("completed")]),
  ]
  const live: PersonalAgentChatTurn | null = scene.turn ? {
    id: "turn-live", clientMessageId: "live", message: REQUEST, status: "running", reply: null, error: null,
    createdAt: iso(startedAt), finishedAt: null, ...scene.turn,
  } : null
  return personalAgentStandingChatSchema.parse({ turns: live ? [...done, live] : done })
}

const memory = personalAgentMemorySchema.parse({
  notes: "The launch is on the 14th.", version: 1, updatedAt: iso(now - 86_400_000), updatedBy: null, canEdit: true,
  routines: [{ routineId: "routine", name: "Daily launch brief", state: "No new messages.", updatedAt: iso(now - 43_200_000) }],
})

const runtime: AgentsRuntime = {
  denBaseUrl: baseUrl, organizationId: "org", principal: "member", workspaceId: "workspace", selectedSessionId: SESSION,
  client: {
    ...createDenClient({ baseUrl }),
    getPersonalAgentMemory: async () => memory,
    getPersonalAgentTools: async () => catalog,
    listPersonalAgentRequests: async () => ({ items: [] }),
  },
  createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {},
}

const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } } })
cache.setQueryData(agentToolsKey(runtime, AGENT), catalog)
cache.setQueryData(agentMemoryKey(runtime, AGENT), memory)

let turnStartedAt = Date.now()
function show(scene: Scene, previous: Scene | null) {
  if (scene.turn && !previous?.turn) turnStartedAt = Date.now() - (play ? 0 : 34_000)
  cache.setQueryData(agentListKey(runtime), [detail(scene)])
  cache.setQueryData(standingThreadKey(runtime, AGENT), thread(scene, turnStartedAt))
}

useAgentChatStore.getState().open({ ...runtime, workspaceId: "workspace", sessionId: SESSION, agentId: AGENT, agentName: NAME, routineId: "routine" })
useAgentChatStore.getState().setPanel(agentChatKey(runtime, SESSION), view)

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-screen flex-col bg-dls-app-bg text-foreground">
      <div className="flex h-11 shrink-0 items-center justify-center"><AgentHeaderTitle sessionId={SESSION}>{null}</AgentHeaderTitle></div>
      <div className="flex min-h-0 flex-1 justify-end p-2 pt-0">{children}</div>
    </div>
  )
}

function Board() {
  const [, setIndex] = useState(() => Math.max(0, SCENES.findIndex((scene) => scene.id === fixed)))
  useEffect(() => {
    if (!play) return
    const timer = setInterval(() => setIndex((current) => {
      const next = (current + 1) % 9
      const nextScene = SCENES[next]
      const currentScene = SCENES[current]
      if (nextScene && currentScene) show(nextScene, currentScene)
      if (nextScene?.id === "notion") setTimeout(() => document.querySelector<HTMLElement>("[data-agent-activity-open]")?.click(), 1_600)
      if (nextScene?.id === "waiting") setTimeout(() => document.querySelector<HTMLElement>("[data-agent-activity-back]")?.click(), 1_600)
      return next
    }), 3_200)
    return () => clearInterval(timer)
  }, [])
  return <Frame><AgentPanel sessionId={SESSION} framed titlebar /></Frame>
}

const first = SCENES.find((scene) => scene.id === fixed) ?? SCENES[0]
if (first) show(first, null)

const root = document.getElementById("root")
if (!root) throw new Error("Fixture root missing")
createRoot(root).render(
  <QueryClientProvider client={cache}>
    <PersonalAgentsProvider value={runtime}>
      <TooltipProvider>
        <Board />
      </TooltipProvider>
    </PersonalAgentsProvider>
  </QueryClientProvider>,
)
