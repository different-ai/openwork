import { afterAll, afterEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { DynamicToolUIPart, UIMessage } from "ai"
import type { ModelOption } from "../src/app/types"

GlobalRegistrator.register({ url: "https://web.example/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { MessageList } = await import("../src/components/chat/message-list")
const { useModelPickerCatalogStore } = await import("../src/react-app/domains/session/models/model-collections-store")
const { useAutoRouteStore } = await import("../src/react-app/domains/session/sync/auto-route-store")
let mounted: { root: Root; container: HTMLElement } | null = null

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted
    await act(async () => root.unmount())
    container.remove()
    mounted = null
  }
  useModelPickerCatalogStore.setState({ bySession: {} })
  useAutoRouteStore.setState({ bySession: {} })
})
afterAll(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  GlobalRegistrator.unregister()
})

/** A finished reply: steps fold to "Worked for 7s" and the answer stays visible. */
function answer(id: string): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [{ type: "text", text: "The document is ready. It lists the changes and the next step." }],
    metadata: { opencode: { created: 1000, completed: 8000, replyModel: { providerID: "anthropic", modelID: "claude-sonnet", name: "Claude Sonnet", resolved: true } } },
  }
}

async function render(messages: UIMessage[], streaming = false, modelOptions?: readonly ModelOption[], activityStatus?: string) {
  if (modelOptions) useModelPickerCatalogStore.getState().publish("session_fixture", Symbol(), modelOptions)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  await act(async () => root.render(createElement(PlatformProvider, {
    value: createDefaultPlatform(),
    children: createElement(MessageListProvider, {
      workspaceId: "workspace_fixture", sessionId: "session_fixture",
      showThinking: true, developerMode: false, displaySuggestions: false, providerConnectedCount: 0,
      dispatchAction: () => {}, setPrompt: () => {}, onRevertToUserMessage: () => {},
      onForkAtMessage: () => {}, onEditUserMessage: () => {},
      onMcpReconnect: async () => {}, onMcpReopenAuthorization: async () => {},
      children: createElement(MessageList, {
        messages,
        status: streaming ? "streaming" : "ready",
        activityStatus: (activityStatus ?? (streaming ? "responding" : "idle")) as never,
      }),
    }),
  })))
  return container
}

for (const streaming of [true, false]) test(`reply text aligns with activity without a leading icon column, streaming=${streaming}`, async () => {
  const container = await render([answer("reply")], streaming)
  const prose = container.querySelector('[data-message-role="assistant"] .prose')
  expect(prose).not.toBeNull()
  expect(prose?.parentElement?.firstElementChild).toBe(prose)
  const rail = container.querySelector('[data-testid="completed-work-rail"]')
  if (streaming) expect(rail).toBeNull()
  else {
    expect(rail?.textContent).toContain("Worked for 7s")
    expect(rail?.querySelector('span.size-5[aria-hidden="true"]')).toBeNull()
    for (const item of [rail, prose]) expect(item?.closest('.max-w-3xl')?.classList.contains('md:px-10')).toBe(true)
  }
})

function runningScript(toolCallId: string): UIMessage {
  const scriptPart: DynamicToolUIPart = {
    type: "dynamic-tool",
    toolName: "tools",
    toolCallId,
    state: "input-streaming",
    input: { prompt: "Summarize the changes and post them" },
    callProviderMetadata: { openwork: { codeMode: { calls: [] } } },
  }
  return {
    id: "reply_script",
    role: "assistant",
    parts: [scriptPart],
    metadata: { opencode: { created: 1000 } },
  }
}

test("a running script with no visible calls shows text without a spinner or bullet", async () => {
  const container = await render(
    [{ id: "user_script", role: "user", parts: [{ type: "text", text: "Run a script." }], metadata: { opencode: { created: 900 } } }, runningScript("call_script")],
    true,
    undefined,
    "responding",
  )
  expect(container.textContent).not.toContain("Running a script")
  await act(async () => { await Bun.sleep(1_050) })
  // The empty-group row's label is the script summary ("Running a script").
  expect(container.textContent).toContain("Running a script")
  expect(container.querySelector('[data-code-mode-call]')).not.toBeNull()
  expect(container.querySelector('[data-code-mode-call] .animate-spin')).toBeNull()
  expect(container.querySelector('[data-code-mode-call] .size-1.rounded-full.bg-muted-foreground')).toBeNull()
})

function runningGenericCall(toolCallId: string): UIMessage {
  const callPart: DynamicToolUIPart = {
    type: "dynamic-tool",
    toolName: "acme-api_get_data",
    toolCallId,
    state: "input-streaming",
    input: { path: "/data" },
  }
  return {
    id: "reply_call",
    role: "assistant",
    parts: [callPart],
    metadata: { opencode: { created: 1000 } },
  }
}

test("an in-flight capability call with no connector shows text without a spinner or bullet", async () => {
  const container = await render(
    [{ id: "user_call", role: "user", parts: [{ type: "text", text: "Fetch the data." }], metadata: { opencode: { created: 900 } } }, runningGenericCall("call_data")],
    true,
    undefined,
    "responding",
  )
  expect(container.querySelector('[data-capability-call] [data-text-step-tone="running"]')).not.toBeNull()
  expect(container.querySelector('[data-capability-call] .animate-spin')).toBeNull()
  expect(container.querySelector('[data-capability-call] .size-1.rounded-full.bg-muted-foreground')).toBeNull()
})