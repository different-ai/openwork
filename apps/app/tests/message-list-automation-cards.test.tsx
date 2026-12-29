import { afterAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, type AutomationDetail, type AutomationRun } from "@openwork/types/automations"
import type { QueryClient as AutomationCache } from "@tanstack/react-query"
import type { DynamicToolUIPart, UIMessage } from "ai"
import { act } from "react"
import { MemoryRouter, useLocation } from "react-router"
import type { AutomationChatCards, AutomationPromptRef } from "../src/components/chat/message-list-provider"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { createRoot } = await import("react-dom/client")
const { readDenSettings, writeDenSettings } = await import("../src/app/lib/den")
const { MessageList } = await import("../src/components/chat/message-list")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { AUTOMATION_CHAT_CARDS } = await import("../src/react-app/domains/automations/automation-chat-extension")
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context")
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")

const prompt = "Scheduled instructions should not appear as a message."
const followUp = "Can you make the summary shorter?"
const messages: UIMessage[] = [
  { id: "run-prompt", role: "user", parts: [{ type: "text", text: prompt }] },
  { id: "follow-up", role: "user", parts: [{ type: "text", text: followUp }] },
]

const organizationId = "org_sample"
const scheduleAt = Date.UTC(2027, 0, 3, 9)
const name = "Morning digest"
const automation: AutomationDetail = {
  automation: {
    id: "sample-schedule", organizationId, ownerMemberId: "member_sample", name, state: "active",
    currentRevisionId: "revision_sample", nextDueAt: scheduleAt, latestRunAt: null,
    needsAttentionReason: null, createdAt: 0, updatedAt: 0, archivedAt: null,
  },
  revision: {
    id: "revision_sample", automationId: "sample-schedule", version: 1,
    instructions: "Summarize unread messages.", schedule: { kind: "once", at: scheduleAt, timezone: "UTC" },
    model: AUTOMATION_CLOUD_DEFAULT_MODEL,
    action: { kind: "agent", instructions: "Summarize unread messages.", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
    executionTarget: "cloud", maximumRuntimeMs: 60_000, digest: "sample-revision-digest", createdAt: 0,
  },
  latestRun: null,
}
const input = { name: "den.createCloudAutomation" }
const output = JSON.stringify({ structuredContent: automation })
const nestedCall = { tool: "openwork-cloud.execute_capability", status: "completed", input }
const nestedCreation: DynamicToolUIPart = {
  type: "dynamic-tool", toolName: "execute", toolCallId: "script", state: "output-available", input: {}, output,
  callProviderMetadata: { openwork: { codeMode: { calls: [nestedCall] } } },
}
const recordedCreation: DynamicToolUIPart = {
  type: "dynamic-tool", toolName: "execute", toolCallId: "recorded-script", state: "output-available", input: {}, output: "Done",
  callProviderMetadata: { openwork: { codeMode: { calls: [nestedCall], details: [{ tool: nestedCall.tool, output }] } } },
}
const directCreation: DynamicToolUIPart = {
  type: "dynamic-tool", toolName: "openwork-cloud_execute_capability", toolCallId: "direct-create", state: "output-available", input, output,
}
const answer = "The digest is ready for you."
function creationTurn(...parts: DynamicToolUIPart[]): UIMessage[] {
  return [
    { id: "schedule-request", role: "user", parts: [{ type: "text", text: "Schedule a morning digest." }] },
    ...parts.map((part): UIMessage => ({ id: `reply-${part.toolCallId}`, role: "assistant", parts: [part] })),
    { id: "answer", role: "assistant", parts: [{ type: "text", text: answer }] },
  ]
}

function CurrentRoute() {
  const location = useLocation()
  return <output>{location.pathname}{location.search}</output>
}

function Transcript({ content, automationPrompt, highlightQuery, automationCards }: {
  content: UIMessage[]
  automationPrompt?: AutomationPromptRef
  highlightQuery?: string
  automationCards?: AutomationChatCards
}) {
  return <PlatformProvider value={createDefaultPlatform()}>
    <MessageListProvider
      workspaceId="workspace_sample" sessionId="session_sample"
      showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={0}
      dispatchAction={() => {}} setPrompt={() => {}} onRevertToUserMessage={() => {}} onEditUserMessage={() => {}}
      onMcpReconnect={async () => { throw new Error("Unexpected reconnect") }} onMcpReopenAuthorization={async () => {}}
      automationCards={automationCards} automationPrompt={automationPrompt} highlightQuery={highlightQuery}
    >
      <MessageList messages={content} status="ready" activityStatus="idle" />
    </MessageListProvider>
  </PlatformProvider>
}

function ExtendedTranscript(props: Omit<Parameters<typeof Transcript>[0], "automationCards">) {
  return <Transcript {...props} automationCards={AUTOMATION_CHAT_CARDS} />
}

async function withTranscript(
  content: UIMessage[],
  options: { automationPrompt?: AutomationPromptRef; highlightQuery?: string; cards?: boolean; seed?: (cache: AutomationCache) => void },
  check: (container: HTMLElement) => void | Promise<void>,
) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const savedSettings = readDenSettings()
  try {
    const props = { content, automationPrompt: options.automationPrompt, highlightQuery: options.highlightQuery }
    if (options.cards) {
      writeDenSettings({ ...savedSettings, authToken: "fixture-token", activeOrgId: organizationId }, { persistBootstrap: false })
      if (options.seed) options.seed(cache)
      else cache.setQueryData(["den", "automations", organizationId, "list"], { items: [], nextCursor: null })
    }
    await act(async () => root.render(!options.cards ? <Transcript {...props} /> : (
      <QueryClientProvider client={cache}>
        <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
          <MemoryRouter>
            <ExtendedTranscript {...props} />
            <CurrentRoute />
          </MemoryRouter>
        </DenAuthContext.Provider>
      </QueryClientProvider>
    )))
    await check(container)
  } finally {
    await act(async () => root.unmount())
    if (options.cards) writeDenSettings(savedSettings, { persistBootstrap: false, intentionalActiveOrgClear: true })
    cache.clear()
    container.remove()
  }
}

const automationPrompt = { messageId: "run-prompt", sessionTitle: `Automation: ${name}` }
const run: AutomationRun = {
  id: "run_sample", automationId: automation.automation.id, revisionId: automation.revision.id, trigger: "scheduled",
  scheduledFor: scheduleAt, idempotencyKey: "occurrence_sample", status: "succeeded", leaseOwner: null, leaseExpiresAt: null,
  heartbeatAt: null, attemptCount: 1, executionTarget: "desktop",
  executionThread: {
    id: "thread_sample", threadKind: "automation", executionLocation: "desktop", engineKind: "opencode",
    automationId: automation.automation.id, automationRunId: "run_sample", workspaceId: "workspace_sample", nativeThreadId: "session_sample",
  },
  providerId: "provider_sample", modelId: "model_sample", modelVariant: null, startedAt: scheduleAt, finishedAt: scheduleAt, error: null,
  resultSummary: "Two messages need a reply.", usage: { inputTokens: null, outputTokens: null, costMicros: null }, createdAt: scheduleAt, updatedAt: scheduleAt,
}
function seedRun(cache: AutomationCache) {
  const root = ["den", "automations", organizationId]
  cache.setQueryData([...root, "list"], { items: [{ ...automation, latestRun: run }], nextCursor: null })
  cache.setQueryData([...root, "runs", automation.automation.id], { items: [run], nextCursor: null })
  cache.setQueryData([...root, "receipt", run.id], { run, automation: automation.automation, revision: { ...automation.revision, instructions: prompt }, events: [] })
}

test("a scheduled prompt becomes a run card and the person's follow-up stays a user message", async () => {
  await withTranscript(messages, { automationPrompt, highlightQuery: "shorter", cards: true, seed: seedRun }, (container) => {
    expect(container.querySelector('[data-message-id="run-prompt"]')?.textContent).toContain("Two messages need a reply.")
    expect([...container.querySelectorAll('[data-message-role="user"]')].map((row) => row.getAttribute("data-message-id"))).toEqual(["follow-up"])
    expect(container.textContent).not.toContain(prompt)
    expect(container.querySelector("mark")?.textContent).toBe("shorter")
  })
})

test("a message the person wrote stays theirs in a chat an automation ran", async () => {
  const typed: UIMessage = { id: "run-prompt", role: "user", parts: [{ type: "text", text: "Something I typed" }] }
  await withTranscript([typed], { automationPrompt, cards: true, seed: seedRun }, (container) => {
    expect(container.querySelector('[data-message-role="user"]')?.textContent).toContain("Something I typed")
  })
})

test("a scheduled prompt stays visible when its run is not known or cards are not available", async () => {
  for (const cards of [true, false]) {
    await withTranscript(messages.slice(0, 1), { automationPrompt, cards }, (container) => {
      expect(container.querySelector('[data-message-role="user"]')?.textContent).toContain(prompt)
    })
  }
})

test("a nested creation is pinned once after the reply even when the same result was recorded twice", async () => {
  await withTranscript(creationTurn(nestedCreation, recordedCreation), { cards: true }, async (container) => {
    const links = [...container.querySelectorAll("button")].filter((button) => button.matches('[data-automation-schedule-card="scheduled"]'))
    expect(links).toHaveLength(1)
    const [link] = links
    expect(container.textContent).toContain(name)
    expect(container.textContent).toContain("Cloud")
    expect(container.textContent?.indexOf(answer)).toBeLessThan(container.textContent?.indexOf("Scheduled message") ?? -1)
    const steps = container.querySelector<HTMLButtonElement>('[data-testid="completed-work-rail"]')
    expect(steps?.getAttribute("aria-expanded")).toBe("false")
    expect(link?.closest("[hidden]")).toBeNull()
    await act(async () => steps?.click())
    expect(container.querySelector('[data-code-mode-call="script"]')).not.toBeNull()
    await act(async () => link?.click())
    expect(container.querySelector("output")?.textContent).toBe("/automations?automation=sample-schedule")
  })
})

test("a direct creation also shows a scheduled card", async () => {
  await withTranscript(creationTurn(directCreation), { cards: true }, (container) => {
    expect(container.textContent).toContain("Scheduled message")
    expect(container.textContent).toContain(name)
  })
})

test("a creation does not add a card where cards are not available", async () => {
  await withTranscript(creationTurn(nestedCreation), {}, (container) => {
    expect(container.textContent).toContain(answer)
    expect(container.textContent).not.toContain("Scheduled message")
    expect(container.textContent).not.toContain(name)
  })
})
