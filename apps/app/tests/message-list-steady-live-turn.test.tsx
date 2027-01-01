import { afterAll, afterEach, expect, jest, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, createElement, Fragment, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { UIMessage } from "ai"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

GlobalRegistrator.register({ url: "https://web.example/", settings: { enableIframePageLoading: true } })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  GlobalRegistrator.unregister()
})

const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { AUTOMATION_CHAT_CARDS } = await import("../src/react-app/domains/automations/automation-chat-extension")
const { MessageList, ActivityLayoutContext } = await import("../src/components/chat/message-list")
const { compactActivityLayout } = await import("../src/react-app/domains/session/surface/compact-activity")
const { ComposerSubagentTracker, useComposerSubagentParts } = await import("../src/react-app/domains/session/surface/composer/composer-subagent-tracker")
const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider")
const { DesktopConfigProvider } = await import("../src/react-app/domains/cloud/desktop-config-provider")
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })

let mounted: { root: Root; container: HTMLElement } | null = null

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted
    await act(async () => root.unmount())
    container.remove()
    mounted = null
  }
})

const answer = "I found the thread and will check available times."

/** One OpenCode turn: steps, a short message, then more steps, still running. */
const messages: UIMessage[] = [{
  id: "msg_user",
  role: "user",
  parts: [{ type: "text", text: "Send them a booking link." }],
  metadata: { opencode: { created: 1 } },
}, {
  id: "msg_turn",
  role: "assistant",
  parts: [
    { type: "dynamic-tool", toolName: "bash", toolCallId: "call_before", state: "output-available", input: { command: "ls threads" }, output: "thread.txt" },
    { type: "text", text: answer },
    { type: "dynamic-tool", toolName: "bash", toolCallId: "call_after", state: "input-available", input: { command: "cat calendar" } },
  ],
  metadata: { opencode: { created: 2 } },
}]

const fixtureWorkspace = "workspace_fixture"

type AgentControlsProps = Pick<ComponentProps<typeof MessageList>, "runningJobs"> & {
  onStopSubagentSession?: ComponentProps<typeof MessageListProvider>["onStopSubagentSession"]
  trackLocalAgents?: boolean
}

function AgentControls({ messages, status, runningJobs, trackLocalAgents = false, onStopSubagentSession }: AgentControlsProps & Pick<ComponentProps<typeof MessageList>, "messages" | "status">) {
  const parts = useComposerSubagentParts(messages, fixtureWorkspace, { enabled: trackLocalAgents, keepEarlier: true, jobs: runningJobs })
  const showLocal = parts.length > 0
  return createElement(Fragment, null,
    createElement(MessageList, { messages, status, activityStatus: status === "streaming" ? "responding" : "idle", runningJobs, hideBackgroundAgentsBanner: showLocal }),
    showLocal ? createElement(ComposerSubagentTracker, {
      messages, parts, jobs: runningJobs, workspaceId: fixtureWorkspace, parentActive: false, syncDegraded: false, onStopSubagentSession,
    }) : null,
  )
}

function liveTurnView(status: "streaming" | "ready", content: UIMessage[] = messages, controls?: AgentControlsProps, compact = false, activityStatus: ComponentProps<typeof MessageList>["activityStatus"] = status === "streaming" ? "responding" : "idle") {
  return createElement(QueryClientProvider, { client: queryClient,
    children: createElement(DenAuthProvider, { children: createElement(PlatformProvider, {
      value: createDefaultPlatform(),
      children: createElement(MemoryRouter, null, createElement(DesktopConfigProvider, null, createElement(MessageListProvider, {
        automationCards: AUTOMATION_CHAT_CARDS,
        workspaceId: fixtureWorkspace, sessionId: "session_fixture",
        showThinking: false, developerMode: false, displaySuggestions: false, providerConnectedCount: 0,
        dispatchAction: () => {}, setPrompt: () => {}, onRevertToUserMessage: () => {},
        onForkAtMessage: () => {}, onEditUserMessage: () => {},
        onMcpReconnect: async () => { throw new Error("Unexpected reconnect") },
        onMcpReopenAuthorization: async () => {},
        onStopSubagentSession: controls?.onStopSubagentSession,
        children: controls ? createElement(AgentControls, { messages: content, status, ...controls })
          : createElement(ActivityLayoutContext.Provider, { value: compact ? compactActivityLayout : null },
            createElement(MessageList, { messages: content, status, activityStatus })),
      }))),
    }) }) })
}

async function renderLiveTurn(status: "streaming" | "ready" = "streaming") {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  await act(async () => root.render(liveTurnView(status)))
  return container
}

test("an empty assistant reply can stream its first text without remounting the chat", async () => {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const render = (parts: UIMessage["parts"]) => act(async () => {
    root.render(liveTurnView("streaming", [messages[0]!, { ...messages[1]!, parts }]))
  })

  await render([])
  expect(container.textContent).not.toContain(answer)
  await render([{ type: "text", text: answer }])
  expect(container.textContent).toContain(answer)
})

test("a running turn keeps its parts in arrival order, with no steps area to hold open", async () => {
  const container = await renderLiveTurn()
  // Nothing moves between a steps area and the answer while the turn runs.
  expect(container.querySelector("[data-live-steps]")).toBeNull()
  expect(container.textContent).toContain(answer)
  // The room a shrinking turn gives up is kept at the end of the list, after the Working line.
  const reserve = container.querySelector("[data-live-turn-reserve]")
  const working = container.querySelector('[data-loading-message="working"]')
  expect(reserve).not.toBeNull()
  expect(working).not.toBeNull()
  expect(reserve?.previousElementSibling?.contains(working ?? null) || reserve?.previousElementSibling === working).toBe(true)
})

test("turning compact chat off restores the original live and completed activity for the same turn", async () => {
  const container = await renderLiveTurn()
  const content: UIMessage[] = [{ id: "reply", role: "assistant", metadata: { opencode: { created: 1000, completed: 8000 } }, parts: [
    { type: "dynamic-tool", toolName: "bash", toolCallId: "inspect", input: { command: "cat src/navigation.ts" }, state: "output-available", output: "ok" },
    { type: "dynamic-tool", toolName: "bash", toolCallId: "check", input: { command: "pnpm check" }, state: "output-available", output: "ok" },
    { type: "text", text: answer },
  ] }]
  for (const status of ["streaming", "ready"] as const) {
    await act(async () => mounted?.root.render(liveTurnView(status, content, undefined, true)))
    expect(container.querySelector("[data-activity-label]")?.textContent).toBe("Ran project checks, reviewed navigation")
    await act(async () => mounted?.root.render(liveTurnView(status, content)))
    expect(container.querySelector("[data-activity-label]")).toBeNull()
    expect(container.textContent).toContain(answer)
    if (status === "streaming") expect(container.querySelector("[data-text-group-summary]")?.textContent).toBe("Ran 2 commands")
    else expect(container.querySelector('[data-testid="completed-work-rail"]')?.textContent).toBe("Worked for 7s")
  }
})

test("a streaming desktop command follows finished steps in a single live disclosure", async () => {
  const now = spyOn(Date, "now").mockReturnValue(72_001)
  try {
    const container = await renderLiveTurn()
    const content: UIMessage[] = [messages[0]!, { ...messages[1]!, parts: [
      messages[1]!.parts[0]!,
      { type: "dynamic-tool", toolName: "skill", toolCallId: "review", state: "output-available", input: { id: "review" }, output: "ok" },
      { type: "dynamic-tool", toolName: "bash", toolCallId: "checks", state: "input-streaming", input: { command: "pnpm check" } },
    ] }]
    await act(async () => mounted?.root.render(liveTurnView("streaming", content)))
    const markupHash = () => new Bun.CryptoHasher("sha256").update(container.innerHTML).digest("hex")
    const original = markupHash()
    expect(container.querySelector('[data-tool-aggregate="checks"]')).not.toBeNull()
    expect(container.querySelector("[data-working-fallback]")?.textContent).toBe("Working 1m 12s")
    expect(container.querySelector('[data-compact-live], [data-activity-label], [role="timer"], .ow-dot-matrix-dot, [aria-label*="in progress"], [role="status"].sr-only')).toBeNull()

    await act(async () => mounted?.root.render(liveTurnView("streaming", content, undefined, true)))
    const rail = container.querySelector<HTMLButtonElement>("[data-compact-live]")
    expect(rail?.textContent).toBe("Running project checks1m 12s")
    expect(rail?.getAttribute("aria-label")).toBe("Running project checks, in progress. Show steps")
    expect(rail?.querySelector('[aria-hidden="true"] .ow-dot-matrix-dot')).not.toBeNull()
    expect(rail?.querySelector('[role="timer"][aria-live="off"]')?.textContent).toBe("1m 12s")
    expect(rail?.parentElement?.querySelector('[role="status"].sr-only')?.textContent).toBe("Working")
    expect(container.querySelector('[data-tool-aggregate="checks"]')).toBeNull()
    await act(async () => rail?.click())
    expect(rail?.getAttribute("aria-label")).toBe("Running project checks, in progress. Hide steps")
    expect(container.querySelector("[data-activity-stats]")?.textContent).toBe("3 steps")
    expect(container.querySelector('[data-tool-aggregate="checks"]:last-child [data-text-step-row="running"]')).not.toBeNull()
    await act(async () => mounted?.root.render(liveTurnView("streaming", content)))
    expect(markupHash()).toBe(original)
  } finally { now.mockRestore() }
})

const runningTests = { type: "dynamic-tool", toolName: "bash", toolCallId: "tests", state: "input-streaming", input: { command: "pnpm test" } } as const
const listedFiles = messages[1]!.parts[0]!

async function renderCompact(parts: UIMessage["parts"], options: {
  extra?: UIMessage[]; status?: "streaming" | "ready"; activityStatus?: ComponentProps<typeof MessageList>["activityStatus"]
} = {}) {
  const container = mounted?.container ?? await renderLiveTurn()
  const content = [messages[0]!, { ...messages[1]!, parts }, ...options.extra ?? []]
  await act(async () => mounted?.root.render(liveTurnView(options.status ?? "streaming", content, undefined, true, options.activityStatus)))
  const rail = container.querySelector<HTMLButtonElement>("[data-activity-label]")?.closest("button")
  return { container, rail, label: rail?.querySelector("[data-activity-label]")?.textContent }
}

async function withClock(run: (pass: (ms: number) => Promise<string | null | undefined>) => Promise<void>) {
  jest.useFakeTimers()
  try {
    await run(async (ms) => {
      await act(async () => { jest.advanceTimersByTime(ms) })
      return mounted?.container.querySelector("[data-activity-label]")?.textContent
    })
  } finally { jest.useRealTimers() }
}

test("quick steps in a row keep the row on the action, and the recap waits for a pause", () => withClock(async (pass) => {
  const step = (id: number, done: boolean) => ({ type: "dynamic-tool", toolName: "browser_observe", toolCallId: `page${id}`, input: {},
    ...(done ? { state: "output-available", output: "ok" } : { state: "input-available" }) }) as UIMessage["parts"][number]
  const seen: (string | null | undefined)[] = []
  for (let id = 0; id < 4; id++) {
    const earlier = Array.from({ length: id }, (_, index) => step(index, true))
    seen.push((await renderCompact([...earlier, step(id, false)])).label)
    seen.push(await pass(40))
    seen.push((await renderCompact([...earlier, step(id, true)])).label)
    seen.push(await pass(2_000))
  }
  expect(new Set(seen)).toEqual(new Set(["Using the browser (1 action)"]))
  expect(await pass(1_000)).toBe("Used the browser (4 actions)")
  const answered = await renderCompact([step(0, true), step(1, false)])
  expect(answered.label).toBe("Using the browser (1 action)")
  expect((await renderCompact([step(0, true), step(1, true), { type: "text", text: answer }])).label).toBe("Used the browser (2 actions)")
}))

for (const compact of [true, false]) test(`a quick lookup never gets a row; a slow one keeps its row until the next step (compact: ${compact})`, () => withClock(async (pass) => {
  const lookup = (id: string, done: boolean) => ({ type: "dynamic-tool", toolName: "search_capabilities", toolCallId: id, input: { query: "mail" },
    ...(done ? { state: "output-available", output: "{}" } : { state: "input-available" }) }) as UIMessage["parts"][number]
  const script = (id: string, done: boolean, calls: { tool: string; status: string }[]) => ({ type: "dynamic-tool", toolName: "execute", toolCallId: id, input: {},
    callProviderMetadata: { openwork: { codeMode: { calls } } },
    ...(done ? { state: "output-available", output: "ok" } : { state: "input-available" }) }) as UIMessage["parts"][number]
  const container = await renderLiveTurn()
  const show = (parts: UIMessage["parts"], status: "streaming" | "ready" = "streaming") => act(async () => mounted?.root.render(liveTurnView(status, [messages[0]!, { ...messages[1]!, parts }], undefined, compact)))
  const rows = () => container.querySelectorAll('[data-activity-label], [data-text-step-row], [data-live-steps]').length
  for (const [running, done] of [
    [lookup("quick", false), lookup("quick", true)],
    [script("quick-script", false, [{ tool: "search", status: "running" }]), script("quick-script", true, [{ tool: "search", status: "completed" }])],
    [script("quick-context", false, [{ tool: "openwork_context", status: "running" }]), script("quick-context", true, [{ tool: "openwork_context", status: "completed" }])],
  ] as const) {
    await show([running])
    expect(rows()).toBe(0)
    await pass(200)
    await show([done])
    expect(rows()).toBe(0)
    await pass(2_000)
    expect(rows()).toBe(0)
    expect(container.querySelector("[data-working-fallback]")).not.toBeNull()
  }

  await show([lookup("slow", false)])
  await pass(1_000)
  expect(container.textContent).toContain("Searching your connections")
  await show([lookup("slow", true)])
  expect(rows()).toBeGreaterThan(0)
  await show([lookup("slow", true), runningTests])
  expect(container.textContent).not.toContain("Searched your connections")
  expect(container.textContent).not.toContain("Searching your connections")
  await show([lookup("slow", true)], "ready")
  expect(rows()).toBe(0)

  await show([script("working", false, [{ tool: "slack.search", status: "running" }])])
  expect(rows()).toBeGreaterThan(0)
}))

test("a running script describes only its latest active call, or the script between calls", async () => {
  const script = (calls: { tool: string; status: string }[]): UIMessage["parts"][number] => ({
    type: "dynamic-tool", toolName: "execute", toolCallId: "script", state: "input-streaming", input: {},
    callProviderMetadata: { openwork: { codeMode: { calls } } },
  })
  const finished = { tool: "linear.create_issue", status: "completed" }
  const { rail, label } = await renderCompact([script([finished, { tool: "slack.search", status: "running" }])])
  expect(label).toBe("Searching Slack")
  expect(rail?.getAttribute("aria-label")).not.toContain("Linear")
  expect((await renderCompact([script([finished])])).label).toBe("Running a script")
})

test("the compact action and recap keep native search terms out of the accessible name", async () => {
  const search = { type: "dynamic-tool", toolName: "openwork_query", toolCallId: "query", input: { id: "session.search", args: { query: "private search" } } } as const
  const live = await renderCompact([{ ...search, state: "input-streaming" }])
  expect(live.label).toBe("Searching your chats")
  expect(live.rail?.getAttribute("aria-label")).not.toContain("private search")
  const done = await renderCompact([{ ...search, state: "output-available", output: "ok" }], { status: "ready" })
  expect(done.label).toBe("Searched your chats")
  expect(done.rail?.getAttribute("aria-label")).not.toContain("private search")
})

test("unresolved calls stay outside the fold across messages, stops and new turns", async () => {
  const extra: UIMessage[] = [{ id: "later", role: "assistant", parts: [{ type: "text", text: answer }] }]
  const stale = await renderCompact([runningTests], { extra })
  expect(stale.rail).toBeUndefined()
  expect(stale.container.querySelector('[data-text-step-row="unknown"]')?.textContent).toContain("Status unknown")
  expect(stale.container.querySelector("[data-working-fallback]")?.textContent).toMatch(/^Working /)
  const mixed = await renderCompact([listedFiles, runningTests], { extra })
  expect(mixed.label).toBe("Listed files")
  expect(mixed.container.querySelector('[data-text-step-row="unknown"]')).not.toBeNull()
  for (const options of [{ status: "ready" as const }, { extra: [{ ...messages[0]!, id: "next" }] }]) {
    const { container, rail, label } = await renderCompact([{ ...runningTests, state: "input-available" }], options)
    expect(label).not.toBe("Ran tests")
    if (rail?.getAttribute("aria-expanded") === "false") await act(async () => rail.click())
    expect(container.querySelector('[data-text-step-row="unknown"]')).not.toBeNull()
  }
})

test("only the last snapshot counts and open command details survive its completion", () => withClock(async (pass) => {
  const { rail, container } = await renderCompact([runningTests])
  await act(async () => rail?.click())
  await act(async () => container.querySelector<HTMLButtonElement>("[data-text-step-row] button")?.click())
  const done = { ...runningTests, state: "output-available", output: "Test result" } as const
  expect((await renderCompact([runningTests, done])).label).toBe("Running tests")
  expect(await pass(3_000)).toBe("Ran tests")
  expect(container.querySelector("[data-activity-stats]")?.textContent).toBe("1 step")
  expect(container.querySelectorAll("[data-text-step-row]")).toHaveLength(1)
  expect(container.textContent).toContain("Test result")
  const extra = [{ ...messages[1]!, id: "latest", parts: [done] }]
  await renderCompact([runningTests], { extra })
  expect(container.querySelectorAll("[data-text-step-row]")).toHaveLength(1)
  expect(container.querySelector('[data-text-step-row="unknown"]')).toBeNull()
}))

test("the live disclosure survives a silent lookup, timer ticks and a wait for the person", async () => {
  const lookup = { type: "dynamic-tool", toolName: "search", toolCallId: "lookup", input: { query: "tools" } } as const
  await renderCompact([{ ...lookup, state: "input-streaming" }])
  await act(async () => { await Bun.sleep(1100) })
  const { rail } = await renderCompact([{ ...lookup, state: "input-streaming" }])
  await act(async () => rail?.click())
  const next = await renderCompact([{ ...lookup, state: "output-available", output: "ok" }, runningTests])
  expect(next.rail).toBe(rail)
  const timer = rail?.querySelector('[role="timer"]')
  const time = timer?.textContent
  await act(async () => { await Bun.sleep(1100) })
  expect(timer?.textContent).not.toBe(time)
  expect(rail?.getAttribute("aria-expanded")).toBe("true")
  const waiting = await renderCompact([runningTests], { activityStatus: "waiting" })
  expect(waiting.container.querySelector('[role="timer"], .ow-dot-matrix-dot, [data-working-fallback]')).toBeNull()
  expect(waiting.container.querySelector('[data-text-step-row="waiting"]')).not.toBeNull()
  const resumed = await renderCompact([runningTests])
  expect(resumed.rail?.getAttribute("aria-expanded")).toBe("true")
  expect(resumed.label).toBe("Running tests")
})

test("a standalone running agent owns the working indicator alongside a quiet recap", async () => {
  const { container, label, rail } = await renderCompact([listedFiles, {
    type: "dynamic-tool", toolName: "task", toolCallId: "review", state: "input-streaming", input: { description: "Review results", subagent_type: "general" },
  }])
  expect(container.querySelector('[data-compact-task] [data-subagent-activity="shimmer"] .ow-text-shimmer')?.textContent).toMatch(/^Working /)
  expect(label).toBe("Listed files")
  expect(rail?.querySelector('[role="timer"], .ow-dot-matrix-dot')).toBeNull()
  expect(container.querySelector("[data-working-fallback]")?.parentElement?.className).toContain("[&:has([data-compact-task]_[data-subagent-activity=shimmer])>[data-working-fallback]]:hidden")
})

test("a running artifact keeps live working indicators on both the artifact row and compact activity without duplicating fallback Working", async () => {
  const build = { type: "dynamic-tool", toolName: "create_app", toolCallId: "create", input: { title: "Schedule" } } as const
  const guide = { type: "dynamic-tool", toolName: "get_skill", toolCallId: "guide", state: "output-available", input: { name: "build-an-app" }, output: "ok" } as const
  // Exact regression: artifact started early in the turn, followed by other completed steps while the model is still working between calls.
  const betweenCalls = await renderCompact([guide, listedFiles])
  const builder = betweenCalls.container.querySelector("[data-app-builder-step][data-active-work]")
  expect(builder).not.toBeNull()
  expect(builder?.querySelector(".ow-dot-matrix-dot")).not.toBeNull()
  expect(builder?.querySelector("[data-app-builder-activity]")?.className).toContain("ow-text-shimmer")
  expect(betweenCalls.rail?.hasAttribute("data-compact-live")).toBe(true)
  expect(betweenCalls.rail?.querySelector(".ow-dot-matrix-dot")).not.toBeNull()
  expect(betweenCalls.rail?.querySelector("[data-activity-label]")?.className).toContain("ow-text-shimmer")
  expect(betweenCalls.rail?.querySelector('[role="timer"]')).not.toBeNull()
  expect(betweenCalls.container.querySelector("[data-working-fallback]")).toBeNull()

  // Running artifact with no other folded steps still shows its own live loader, shimmer, and timer.
  const solo = await renderCompact([{ ...build, state: "input-available" }])
  const soloBuilder = solo.container.querySelector("[data-app-builder-step][data-active-work]")
  expect(soloBuilder?.querySelector(".ow-dot-matrix-dot")).not.toBeNull()
  expect(soloBuilder?.querySelector("[data-app-builder-activity]")?.className).toContain("ow-text-shimmer")
  expect(soloBuilder?.querySelector('[data-app-builder-live-timer][role="timer"]')).not.toBeNull()
  expect(solo.container.querySelector("[data-working-fallback]")).toBeNull()

  // Running artifact alongside another running step keeps live progress on the bottom row too.
  const { container, rail } = await renderCompact([{ ...build, state: "input-available" }, runningTests])
  expect(container.querySelector("[data-app-builder-step][data-active-work]")).not.toBeNull()
  expect(rail?.hasAttribute("data-compact-live")).toBe(true)
  expect(rail?.querySelector('[role="timer"]')).not.toBeNull()
  expect(container.querySelector("[data-working-fallback]")).toBeNull()

  const failed: UIMessage["parts"] = [{ ...build, state: "output-error", errorText: "Failed" }, runningTests]
  const next = await renderCompact(failed)
  expect(next.label).toBe("Running tests")
  expect(next.rail?.querySelector('[role="timer"]')).not.toBeNull()
  expect(container.querySelector("[data-app-builder-step] .ow-dot-matrix-dot")).toBeNull()
  expect(container.querySelector("[data-app-builder-step]")?.textContent).toContain("Failed")
  await act(async () => mounted?.root.render(liveTurnView("streaming", [messages[0]!, { ...messages[1]!, parts: failed }])))
  expect(container.querySelector('[role="timer"], [data-working-fallback], [data-activity-label]')).toBeNull()
})

test("a partial first command starts at zero and pauses without a second working line", async () => {
  const now = spyOn(Date, "now").mockReturnValue(2)
  try {
    const container = await renderLiveTurn()
    const content: UIMessage[] = [messages[0]!, { ...messages[1]!, parts: [
      { type: "dynamic-tool", toolName: "bash", toolCallId: "first", state: "input-streaming", input: {} },
    ] }]
    await act(async () => mounted?.root.render(liveTurnView("streaming", content, undefined, true)))
    const rail = container.querySelector('[data-testid="live-work-rail"]')
    expect(rail?.querySelector('[role="timer"]')?.textContent).toBe("0s")
    expect(rail?.querySelector("[data-activity-label]")?.textContent).toBe("Running a command")
    await act(async () => mounted?.root.render(liveTurnView("streaming", content, undefined, true, "compacting")))
    expect(rail?.textContent).toBe("Running a command")
    expect(rail?.parentElement?.querySelector('[role="status"].sr-only')?.textContent).toBe("")
    expect(container.querySelector('[role="timer"], .ow-dot-matrix-dot, [data-working-fallback]')).toBeNull()
    await act(async () => mounted?.root.render(liveTurnView("streaming", messages, undefined, true, "waiting")))
    expect(rail?.textContent).toBe("Listed files")
    expect(container.querySelector('[role="timer"], .ow-dot-matrix-dot, [data-working-fallback]')).toBeNull()
  } finally { now.mockRestore() }
})

test("between calls the row shows the model's latest thought, else the work so far, and nothing stale once a call or the answer starts", () => withClock(async (pass) => {
  const thought = { type: "reasoning" as const, text: "**Comparing the two capture files**\n\nThe first one is shorter." }
  expect((await renderCompact([listedFiles, thought])).label).toBe("Comparing the two capture files")
  await renderCompact([thought, listedFiles])
  expect(await pass(3_000)).toBe("Listed files")
  expect((await renderCompact([listedFiles, thought, runningTests])).label).toBe("Running tests")
  expect((await renderCompact([listedFiles, thought, { type: "text", text: "Here is what I found." }])).label).toBe("Listed files")
  const done = await renderCompact([listedFiles, thought], { status: "ready" })
  expect(done.label).not.toContain("Comparing")
  expect(done.container.textContent).not.toContain("The first one is shorter")
}))

const notice = (id: string, metadata: Record<string, unknown>): UIMessage => ({ id, role: "system", parts: [{ type: "text", text: "", providerMetadata: { opencode: metadata } }] })
const taskEnded = notice("task-ended", { backgroundShell: { shellId: "sh_fixture", command: "set -o pipefail bash ./run.sh --token-file ~/.cfg", outcome: "finished", exit: 0 } })
const checksEnded = notice("checks-ended", { backgroundShell: { shellId: "sh_checks", command: "pnpm test", outcome: "failed", exit: 1 } })
const agentBack = notice("agent-back", { subagentNotice: { childSessionId: "ses_child", description: "Review the menu", outcome: "finished" } })
const editedMenu = { type: "dynamic-tool", toolName: "edit", toolCallId: "edit-menu", input: { filePath: "src/menu.ts" }, state: "output-available", output: "ok" } as const

test("background updates inside a turn fold into its one activity row instead of splitting it", async () => {
  const container = await renderLiveTurn()
  const turn = (status: "streaming" | "ready", compact = false) => act(async () => mounted?.root.render(liveTurnView(status, [
    messages[0]!,
    { ...messages[1]!, id: "first", parts: [listedFiles] }, taskEnded, agentBack,
    { ...messages[1]!, id: "second", parts: [editedMenu] }, checksEnded,
    { ...messages[1]!, id: "third", parts: [{ type: "text", text: "The menu is updated." }] },
  ], undefined, compact)))
  for (const status of ["streaming", "ready"] as const) {
    await turn(status, true)
    const rows = container.querySelectorAll("[data-activity-label]")
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toBe("Edited menu.ts, listed files")
    expect(container.querySelectorAll("[data-background-task-notice], [data-subagent-notice]")).toHaveLength(0)
    expect(container.textContent).not.toContain("pipefail")
  }
  await act(async () => container.querySelector<HTMLElement>("[data-activity-label]")?.closest("button")?.click())
  const updates = container.querySelector("[data-activity-notices]")
  expect(updates?.querySelector('[data-background-task-notice="finished"]')?.textContent).toBe("Background task finished")
  expect(updates?.querySelector('[data-background-task-notice="failed"]')?.textContent).toBe("Background task failed · exit 1Ran tests")
  expect(updates?.querySelector("[data-subagent-notice]")?.textContent).toContain("Review the menu")
  await turn("ready")
  expect(container.querySelectorAll('[data-testid="completed-work-rail"]').length).toBeGreaterThan(1)
  expect(container.querySelector("[data-background-task-notice]")?.textContent).toContain("set -o pipefail bash ./run.sh")
})

test("a turn that reports between phases shows each phase's row where the work happened", async () => {
  const container = await renderLiveTurn()
  const ranTests = { type: "dynamic-tool", toolName: "bash", toolCallId: "tests-done", input: { command: "pnpm test" }, state: "output-available", output: "ok" } as const
  const phases: UIMessage[] = [
    messages[0]!,
    { ...messages[1]!, id: "look", parts: [listedFiles] },
    { ...messages[1]!, id: "change", parts: [{ type: "text", text: "The menu is defined in one file; updating it now." }, editedMenu] }, taskEnded,
    { ...messages[1]!, id: "verify", parts: [{ type: "text", text: "Updated. Checking it still works." }, ranTests] },
  ]
  const outline = () => [...container.querySelectorAll("[data-activity-label], .markdown-content")].map(node => node.textContent)
  await act(async () => mounted?.root.render(liveTurnView("streaming", phases, undefined, true)))
  expect(outline()).toEqual(["Listed files", "The menu is defined in one file; updating it now.", "Edited menu.ts", "Updated. Checking it still works.", "Ran tests"])
  expect(container.querySelectorAll("[data-compact-live]")).toHaveLength(1)
  expect(container.querySelector("[data-compact-live] [data-activity-label]")?.textContent).toBe("Ran tests")
  const rows = () => [...container.querySelectorAll<HTMLElement>("[data-activity-label]")].map(label => label.closest("button"))
  await act(async () => rows()[1]?.click())
  expect(container.querySelector('[data-background-task-notice="finished"]')?.textContent).toBe("Background task finished")
  const done = [...phases, { ...messages[1]!, id: "reply", parts: [{ type: "text" as const, text: "The menu is updated and the tests pass." }] }]
  await act(async () => mounted?.root.render(liveTurnView("ready", done, undefined, true)))
  expect(outline()).toEqual(["Listed files", "The menu is defined in one file; updating it now.", "Edited menu.ts", "Updated. Checking it still works.", "Ran tests", "The menu is updated and the tests pass."])
  expect(rows()[1]?.getAttribute("aria-expanded")).toBe("true")
  expect(container.querySelector("[data-compact-live]")).toBeNull()
})

test("connected-service steps read as plain sentences in the row", async () => {
  const script = (toolCallId: string, tool: string): UIMessage["parts"][number] => ({
    type: "dynamic-tool", toolName: "execute", toolCallId, state: "output-available", input: {}, output: "ok",
    callProviderMetadata: { openwork: { codeMode: { calls: [{ tool, status: "completed" }] } } },
  })
  const scripted = { type: "dynamic-tool", toolName: "computer_run", toolCallId: "scripted", state: "output-available", input: { surface: "browser", code: "return 1" }, output: "ok" } as const
  const opened = { type: "dynamic-tool", toolName: "browser_open", toolCallId: "opened", state: "output-available", input: { url: "https://www.example.com/pricing" }, output: "ok" } as const
  const { label, container } = await renderCompact([script("data", "openwork-cloud.write_app_data"), opened, scripted], { status: "ready" })
  expect(label).toBe("Used the browser on example.com (2 actions), updated an artifact")
  expect(container.querySelector("[data-activity-label]")?.textContent).not.toContain(" · ")
})

test("a stopped turn says so under the work it got through", async () => {
  const container = await renderLiveTurn()
  const stopped = [messages[0]!, { ...messages[1]!, parts: [listedFiles], metadata: { opencode: { created: 2, completed: 3, stopped: true } } }]
  await act(async () => mounted?.root.render(liveTurnView("streaming", stopped, undefined, true)))
  expect(container.querySelector("[data-turn-stopped]")).toBeNull()
  await act(async () => mounted?.root.render(liveTurnView("ready", stopped, undefined, true)))
  expect(container.querySelector("[data-activity-label]")?.textContent).toBe("Listed files")
  expect(container.querySelector("[data-turn-stopped]")?.textContent).toBe("Stopped before it finished")
  await act(async () => mounted?.root.render(liveTurnView("ready", stopped)))
  expect(container.querySelector("[data-turn-stopped]")).toBeNull()
})

test("an update after the last reply joins the turn only while it is still running", async () => {
  const container = await renderLiveTurn()
  const render = (status: "streaming" | "ready") => act(async () => mounted?.root.render(liveTurnView(status, [messages[0]!, { ...messages[1]!, parts: [listedFiles] }, taskEnded], undefined, true)))
  await render("streaming")
  expect(container.querySelectorAll("[data-background-task-notice]")).toHaveLength(0)
  expect(container.querySelector("[data-compact-live]")).not.toBeNull()
  await render("ready")
  expect(container.querySelector("[data-background-task-notice]")?.textContent).toBe("Background task finished")
})

test("a failed step folds once the turn has moved past it and stays visible while it is the latest step", () => withClock(async (pass) => {
  const failed = { type: "dynamic-tool", toolName: "bash", toolCallId: "broken", input: { command: "pnpm test" }, state: "output-error", errorText: "exit 1" } as const
  const latest = await renderCompact([listedFiles, failed])
  expect(latest.label).toBe("Listed files")
  expect(latest.container.textContent).toContain("Couldn't run")
  const moved = await renderCompact([listedFiles, failed, editedMenu])
  expect(await pass(3_000)).toBe("Edited menu.ts, listed files")
  expect(moved.container.textContent).not.toContain("Couldn't run")
  await act(async () => moved.rail?.click())
  expect(moved.container.textContent).toContain("1 failed")
}))

test("the fold keeps its heartbeat between calls and becomes a quiet recap on completion", async () => {
  const container = await renderLiveTurn()
  const commands = ["cat src/products.ts", "rg query src", "sed -n '1,20p;24,36p' src/navigation.ts", "rg word src"]
  const render = async (phase: "inspect" | "check" | "done") => {
    const parts: UIMessage["parts"] = commands.map((command, i) => ({ type: "dynamic-tool", toolName: "bash", toolCallId: `inspect${i}`, input: { command }, state: "output-available", output: "ok" }))
    if (phase !== "inspect") {
      parts.push({ type: "dynamic-tool", toolName: "edit", toolCallId: "edit", input: { filePath: "src/menu.ts" }, state: "output-available", output: "ok" })
      const check = { type: "dynamic-tool" as const, toolName: "bash", toolCallId: "checks", input: { command: "pnpm check" } }
      parts.push(phase === "check" ? { ...check, state: "input-available" } : { ...check, state: "output-available", output: "ok" })
    }
    parts.push({ type: "text", text: "Review the changes." })
    await act(async () => mounted?.root.render(liveTurnView(phase === "done" ? "ready" : "streaming", [messages[0]!, { ...messages[1]!, parts }], undefined, true)))
  }
  await render("inspect")
  const summary = container.querySelector("[data-activity-label]")
  expect(summary?.textContent).toBe("Reviewed product pages and navigation, ran 2 code searches")
  const button = summary?.closest("button")
  const indicator = button?.querySelector(".ow-dot-matrix-dot")
  const timer = button?.querySelector('[role="timer"]')
  expect(indicator).not.toBeNull()
  expect(timer?.textContent).toMatch(/^\d+m \d+s$/)
  const fallback = container.querySelector("[data-working-fallback]")
  expect(fallback?.textContent).toBe(`Working ${timer?.textContent}`)
  expect(fallback?.parentElement?.classList.contains("[&:has([data-compact-live])>[data-working-fallback]]:hidden")).toBe(true)
  expect(fallback?.parentElement?.querySelector("[data-compact-live]")).toBe(button)
  await act(async () => button?.click())
  expect(container.textContent).toContain("2 file inspections")
  expect(container.textContent).toContain("2 code searches")
  await render("check")
  expect(summary?.textContent).toBe("Running project checks")
  expect(button?.querySelector(".ow-dot-matrix-dot")).toBe(indicator)
  expect(button?.querySelector('[role="timer"]')).toBe(timer)
  await render("done")
  expect(container.querySelector("[data-activity-label]")).toBe(summary)
  expect(summary?.textContent).toBe("Edited menu.ts, ran project checks, and 4 more steps")
  expect(container.querySelector('[data-compact-live], [role="timer"], .ow-dot-matrix-dot, [data-working-fallback]')).toBeNull()
  expect(button?.getAttribute("aria-label")).not.toContain("in progress")
  expect(button?.getAttribute("aria-expanded")).toBe("true")
  expect(container.textContent).toContain("Review the changes.")
})

for (const compact of [true, false]) test(`private input is absent from the transcript and expanded steps (compact: ${compact})`, async () => {
  const container = await renderLiveTurn()
  const content: UIMessage[] = [messages[0]!, { ...messages[1]!, parts: [listedFiles,
    { type: "dynamic-tool", toolName: "use_private_values", toolCallId: "input", state: "output-available", input: {}, output: "You said no" },
    { type: "text", text: "Work continued." },
  ] }]
  await act(async () => mounted?.root.render(liveTurnView("ready", content, undefined, compact)))
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="completed-work-rail"]')?.click())
  expect(container.textContent).toContain("Work continued.")
  expect(container.textContent).not.toMatch(/You said no|private values|use_private_values/i)
})

test("compact activity excludes private input without hiding prose or failures", async () => {
  const container = await renderLiveTurn()
  const render = (content: UIMessage[]) => act(async () => mounted?.root.render(liveTurnView("streaming", content, undefined, true)))
  await render(messages)
  const rail = container.querySelector<HTMLButtonElement>('[data-testid="live-work-rail"]')
  expect(rail?.querySelector("[data-activity-label]")?.textContent).toBe("Reading files")
  expect(rail?.textContent).not.toContain("steps")
  expect(rail?.textContent).not.toContain("Private values used")
  expect(rail?.getAttribute("aria-label")).toBe("Reading files, in progress. Show steps")
  expect(container.querySelector("[data-activity-stats]")).toBeNull()
  expect(rail?.textContent).not.toContain("unfinished")
  expect(rail?.getAttribute("aria-expanded")).toBe("false")
  expect(container.textContent).toContain(answer)
  expect(container.textContent).not.toContain("EXAMPLE_KEY")
  await act(async () => rail?.click())
  expect(container.textContent).not.toContain("EXAMPLE_KEY")
  const turn = messages[1]!
  await render([messages[0]!, { ...turn, parts: [...turn.parts, { type: "dynamic-tool", toolName: "skill", toolCallId: "skill", state: "output-available", input: { id: "review" }, output: "ok" }] }])
  expect(container.querySelector("[data-activity-stats]")?.textContent).toContain("3 steps")
  expect(rail?.getAttribute("aria-expanded")).toBe("true")
  expect(container.textContent).toContain("Used skill: Review")
  expect(container.querySelector(".lucide-book-open-check")).toBeNull()
  await render([messages[0]!, { ...turn, parts: [...turn.parts,
    { type: "dynamic-tool", toolName: "openwork-cloud_slack_slack_search_public", toolCallId: "search", state: "input-available", input: { query: "private search" } },
    { type: "dynamic-tool", toolName: "execute", toolCallId: "script", state: "output-available", input: {}, output: "ok", callProviderMetadata: { openwork: { codeMode: { calls: [{ tool: "opencode_models", status: "completed" }] } } } },
  ] }])
  expect(rail?.getAttribute("aria-expanded")).toBe("true")
  expect(container.querySelector("[data-activity-stats]")?.textContent).toContain("4 steps")
  expect(rail?.querySelector("[data-activity-label]")?.textContent).toMatch(/^Searching/)
  expect(rail?.getAttribute("aria-label")).toMatch(/^Searching/)
  expect(rail?.getAttribute("aria-label")).not.toContain("private search")
  await render([messages[0]!, { ...turn, parts: [...turn.parts,
    { type: "dynamic-tool", toolName: "use_private_values", toolCallId: "private", state: "output-available", input: {}, output: "ok" },
    { type: "dynamic-tool", toolName: "bash", toolCallId: "failed", state: "output-error", input: { command: "ls" }, errorText: "Command failed" },
  ] }])
  expect(container.textContent).not.toContain("Used private values")
  expect(container.querySelectorAll('[data-testid="session-private-value-receipt"]')).toHaveLength(0)
  expect(container.querySelector("[data-activity-stats]")?.textContent).toContain("2 steps")
  await act(async () => rail?.click())
  expect(container.textContent).toContain(answer)
  expect(container.querySelector("[data-live-steps]")?.textContent ?? container.textContent).toMatch(/fail|couldn.t/i)
})

test("computer use without routine steps keeps the working fallback", async () => {
  const container = await renderLiveTurn()
  const turn: UIMessage = { ...messages[1]!, parts: [
    { type: "dynamic-tool", toolName: "computer_observe", toolCallId: "capture", state: "input-streaming", input: {} },
  ] }
  await act(async () => mounted?.root.render(liveTurnView("streaming", [messages[0]!, turn], undefined, true)))
  expect(container.querySelector("[data-computer-session-history][data-active-work]")).not.toBeNull()
  expect(container.querySelector("[data-compact-live]")).toBeNull()
  const fallback = container.querySelector("[data-working-fallback]")
  expect(fallback?.textContent).toMatch(/^Working /)
  expect(fallback?.parentElement?.className).not.toContain("[data-active-work]")
})

test("computer replay stays separate while browser activity and agents fold, including after completion", async () => {
  const container = await renderLiveTurn()
  const activity = (toolName: string, id: string) => ({ type: "dynamic-tool" as const, toolName, toolCallId: id, state: "output-available" as const, input: {}, output: "ok" })
  const turn: UIMessage = { ...messages[1]!, parts: [
    activity("computer_observe", "capture"),
    ...Array.from({ length: 37 }, (_, i) => activity("browser_observe", `page${i}`)),
    ...Array.from({ length: 20 }, (_, i) => ({ ...activity("task", `agent${i}`), input: { description: `Review module ${i}`, subagent_type: "general" } })),
    { type: "text", text: answer },
  ] }
  for (const status of ["streaming", "ready"] as const) {
    await act(async () => mounted?.root.render(liveTurnView(status, [messages[0]!, turn], undefined, true)))
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="live-work-rail"], [data-testid="completed-work-rail"]')
    expect(container.querySelectorAll("[data-computer-session-history]")).toHaveLength(1)
    expect(container.textContent).toContain(answer)
    expect(container.querySelector("[data-activity-family]")).toBeNull()
    await act(async () => trigger?.click())
    expect(container.textContent).toContain("37 browser actions")
    expect(container.textContent).toContain("20 agent calls")
    expect(container.textContent).not.toContain("Review module 17")
    await act(async () => container.querySelector<HTMLButtonElement>('[data-activity-family="agent calls"] button')?.click())
    expect(container.textContent).toContain("Review module 17")
    await act(async () => trigger?.click())
  }
})

for (const compact of [true, false]) test(`inline app stays connected and above the activity disclosure through completion, compact=${compact}`, async () => {
  const frames = await import("../src/components/chat/mcp-app-frame")
  const stub = spyOn(frames, "McpAppFrame").mockImplementation(({ part }) => createElement("iframe", { title: part.toolCallId }))
  const container = await renderLiveTurn()
  const detached: string[] = []
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.removedNodes) {
      if (node instanceof HTMLElement && (node.matches("iframe") || node.querySelector("iframe"))) detached.push(node.tagName)
    }
  })
  try {
    const app: UIMessage["parts"][number] = {
      type: "dynamic-tool", toolCallId: "shortlist", toolName: "show_shortlist", state: "output-available", input: {}, output: "Ready",
      callProviderMetadata: { openwork: { mcpResult: { content: [{ type: "text", text: "Choose a project" }] } } },
    }
    const render = async (status: "streaming" | "ready", count: number) => {
      const tools = Array.from({ length: count }, (_, i) => ({ type: "dynamic-tool" as const, toolName: "bash", toolCallId: `job${i}`, state: "output-available" as const, input: {}, output: "done" }))
      const turn: UIMessage = { ...messages[1]!, parts: [...tools.slice(0, 2), app, ...tools.slice(2), { type: "text", text: answer }] }
      await act(async () => mounted?.root.render(liveTurnView(status, [messages[0]!, turn], undefined, compact)))
    }
    await render("streaming", 3)
    const frame = container.querySelector('iframe[title="shortlist"]')
    expect(frame).not.toBeNull()
    observer.observe(container, { childList: true, subtree: true })
    await render("streaming", 121)
    await render("ready", 121)
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="completed-work-rail"]')
    expect(toggle).not.toBeNull()
    if (!frame || !toggle) throw new Error("Missing app or disclosure")
    expect(frame.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const expanded of [true, false]) {
      await act(async () => toggle?.click())
      expect(toggle?.getAttribute("aria-expanded")).toBe(String(expanded))
      expect(container.querySelectorAll("iframe")).toHaveLength(1)
      expect(container.querySelector("iframe")).toBe(frame)
      expect(frame?.closest('[hidden], [inert], [data-slot="collapsible-content"]')).toBeNull()
    }
    expect(detached).toEqual([])
  } finally {
    observer.disconnect()
    stub.mockRestore()
  }
})

for (const compact of [true, false]) test(`a second inline app follows its own introduction without replacing the first, compact=${compact}`, async () => {
  const frames = await import("../src/components/chat/mcp-app-frame")
  const stub = spyOn(frames, "McpAppFrame").mockImplementation(({ part }) => createElement("iframe", { title: part.toolCallId }))
  const container = await renderLiveTurn()
  const app = (toolCallId: string): UIMessage["parts"][number] => ({
    type: "dynamic-tool", toolCallId, toolName: "open_picker", input: {}, state: "output-available", output: "ok",
    callProviderMetadata: { openwork: { mcpResult: { content: [], _meta: { "openwork/mcpApp": { toolName: "pick", resourceUri: "ui://fixture/picker", arguments: {} } } } } },
  })
  const render = (ready: boolean, second: boolean) => {
    const turn: UIMessage = { ...messages[1]!, parts: [
      { type: "text", text: "Choose a team." }, app("teams"),
      { type: "text", text: "Now choose a date." }, ...(second ? [app("dates")] : []),
    ] }
    return act(async () => mounted?.root.render(liveTurnView(ready ? "ready" : "streaming", [messages[0]!, turn], undefined, compact)))
  }
  try {
    await render(false, false)
    const teams = container.querySelector('iframe[title="teams"]')
    expect(teams).not.toBeNull()
    await render(false, true)
    const dates = container.querySelector('iframe[title="dates"]')
    await render(true, true)
    expect(container.querySelector('iframe[title="teams"]')).toBe(teams)
    expect(container.querySelector('iframe[title="dates"]')).toBe(dates)
    const visible = [...container.querySelectorAll('[data-message-role="assistant"] .prose, iframe')].map(node => node.getAttribute("title") || node.textContent?.trim())
    expect(visible).toEqual(["Choose a team.", "teams", "Now choose a date.", "dates"])
    expect(container.querySelector('[data-capability-call="open_picker"]')).toBeNull()
  } finally { stub.mockRestore() }
})

test("an Automation review stays mounted outside activity when the turn folds", async () => {
  const content: UIMessage[] = [messages[0]!, {
    id: "msg_automation",
    role: "assistant",
    metadata: { opencode: { created: 2, completed: 3_002 } },
    parts: [
      ...[1, 2, 3, 4].map((step) => ({ type: "dynamic-tool" as const, toolName: "bash", toolCallId: `step${step}`, state: "output-available" as const, input: {}, output: "Done" })),
      { type: "dynamic-tool", toolName: "openwork_execute", toolCallId: "proposal", state: "output-available", input: {}, output: JSON.stringify({
        ok: true, id: "automation.propose", result: { kind: "automation-proposal", created: false, proposal: {
          name: "Morning summary", instructions: "Summarize my inbox.", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
        } },
      }) },
      { type: "text", text: "Review the Automation below." },
    ],
  }]
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const render = (status: "streaming" | "ready") => act(async () => {
    root.render(liveTurnView(status, content))
  })
  await render("streaming")
  const selector = "[data-openwork-automation-proposal]"
  const card = container.querySelector(selector)
  expect(card).not.toBeNull()
  expect(card?.closest("[data-live-steps]")).toBeNull()
  await render("ready")
  expect(container.querySelector('[aria-label*="Show steps"]')).not.toBeNull()
  expect(container.querySelectorAll(selector)).toHaveLength(1)
  expect(container.querySelector(selector)).toBe(card)
  expect(container.textContent?.indexOf("Review the Automation below.")).toBeLessThan(container.textContent!.indexOf("Morning summary"))
})

test("a finished turn splits its steps from the answer as before", async () => {
  const container = await renderLiveTurn("ready")
  expect(container.textContent).toContain(answer)
  expect(container.querySelector("[data-live-turn-reserve]")?.getAttribute("style") ?? "").not.toContain("height")
})

test("paginated subagents have one stop surface, with a complete MessageList fallback when the tracker is off", async () => {
  const childIds = ["ses_visible_a", "ses_visible_b", "ses_older_a", "ses_older_b", "ses_older_c"]
  const runningJobs = childIds.map((childSessionId) => ({
    id: `job_${childSessionId}`, childSessionId, kind: "subagent" as const, agent: "general", label: "Review", startedAt: 1,
  }))
  const tail: UIMessage[] = [messages[0]!, {
    id: "assistant_tail",
    role: "assistant",
    parts: childIds.slice(0, 2).map((childSessionId) => ({
      type: "dynamic-tool", toolName: "task", toolCallId: `call_${childSessionId}`, state: "output-available",
      input: { description: "Review", prompt: "Review", subagent_type: "general" }, output: "Started in background",
      callProviderMetadata: { openwork: { childSessionId } },
    })),
  }]
  const stopped: string[] = []
  const onStopSubagentSession = (id: string) => { stopped.push(id) }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const render = (trackLocalAgents: boolean) => act(async () => root.render(liveTurnView("ready", tail, {
    runningJobs, trackLocalAgents, onStopSubagentSession,
  })))
  await render(true)
  expect(container.querySelector("[data-subagent-tracker]:not([hidden]) [data-subagent-tracker-summary]")?.textContent).toBe("5 working")
  expect(container.querySelector("[data-background-agents]")).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>("[data-subagent-tracker-stop-all]")?.click())
  expect(stopped.splice(0)).toEqual(childIds)

  await render(false)
  expect(container.querySelector("[data-subagent-tracker]")).toBeNull()
  const banner = container.querySelector("[data-background-agents]")
  expect(banner?.querySelector("span")?.textContent).toBe("5 agents running")
  const stop = banner?.querySelector("button")
  expect(stop?.textContent).toBe("Stop all")
  await act(async () => stop?.click())
  expect(stopped).toEqual(childIds)
})

/** Lays out each group and the reserve as a real list would, and drives the reserve's ResizeObserver. */
async function measuredLiveTurn(viewHeight: number) {
  const heights: Record<string, number> = { msg_user: 50, msg_turn: 900 }
  const observed: { callback: ResizeObserverCallback; targets: Element[]; self: ResizeObserver }[] = []
  const previousObserver = globalThis.ResizeObserver
  Reflect.set(globalThis, "ResizeObserver", class {
    entry: (typeof observed)[number]
    constructor(callback: ResizeObserverCallback) { this.entry = { callback, targets: [], self: this as unknown as ResizeObserver }; observed.push(this.entry) }
    observe(target: Element) { this.entry.targets.push(target) }
    unobserve() {}
    disconnect() { this.entry.targets = [] }
  })
  let width = 600
  const bottomOf = (list: Element | null) => {
    let top = 0
    for (const group of list?.querySelectorAll(":scope > [data-thread-group]") ?? []) top += (heights[group.getAttribute("data-thread-group") ?? ""] ?? 0) + 8
    return top
  }
  const measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-live-turn-reserve")) return new DOMRect(0, bottomOf(this.parentElement), width, Number.parseFloat(this.style.height) || 0)
    const key = this.getAttribute("data-thread-group")
    if (!key) return new DOMRect(0, 0, 600, 0)
    let top = 0
    for (const group of this.parentElement?.querySelectorAll(":scope > [data-thread-group]") ?? []) {
      if (group === this) break
      top += (heights[group.getAttribute("data-thread-group") ?? ""] ?? 0) + 8
    }
    return new DOMRect(0, top, 600, heights[key] ?? 0)
  })
  const container = await renderLiveTurn()
  container.setAttribute("data-thread-scroll", "")
  Object.defineProperty(container, "clientHeight", { configurable: true, get: () => viewHeight })
  const reserve = () => container.querySelector<HTMLElement>("[data-live-turn-reserve]")
  const resize = async () => {
    await act(async () => {
      for (const entry of observed) if (entry.targets.some(target => target.contains(reserve()))) entry.callback([], entry.self)
    })
  }
  return {
    heights, container, reserve, resize, setWidth(value: number) { width = value },
    restore() { measure.mockRestore(); Reflect.set(globalThis, "ResizeObserver", previousObserver) },
  }
}

test("a message sent mid-run lands at the bottom instead of inheriting the room held for the earlier turn", async () => {
  const view = await measuredLiveTurn(2000)
  try {
    await view.resize()
    expect(view.reserve()?.style.height).toBe("")
    // A step folds while the turn runs: its room moves to the end of the list.
    view.heights.msg_turn = 100
    await view.resize()
    expect(view.reserve()?.style.height).toBe("800px")
    // The person sends a follow-up: their message is the new last group and
    // must not sit on top of the 800px held for the turn above it.
    view.heights.msg_follow = 50
    const root = mounted?.root
    if (!root) throw new Error("Missing live turn root")
    await act(async () => root.render(liveTurnView("streaming", [...messages, {
      id: "msg_follow", role: "user", parts: [{ type: "text", text: "Use next week instead." }], metadata: { opencode: { created: 3 } },
    }])))
    await view.resize()
    expect(view.container.textContent).toContain("Use next week instead.")
    expect(view.reserve()?.style.height).toBe("")
  } finally {
    view.restore()
  }
})

test("a turn that shrinks by more than the view holds at most half of it open", async () => {
  const view = await measuredLiveTurn(600)
  try {
    await view.resize()
    view.heights.msg_turn = 100
    await view.resize()
    // 800px of blank space would leave the screen empty; the turn's end stays in view.
    expect(view.reserve()?.style.height).toBe("300px")
  } finally {
    view.restore()
  }
})

test("widening a running chat does not leave a blank block under the reflowed answer", async () => {
  const view = await measuredLiveTurn(1200)
  try {
    await view.resize()
    view.setWidth(960)
    view.heights.msg_turn = 350
    await view.resize()
    expect(view.reserve()?.style.height).toBe("")
    view.heights.msg_turn = 300
    await view.resize()
    expect(view.reserve()?.style.height).toBe("50px")
  } finally {
    view.restore()
  }
})
