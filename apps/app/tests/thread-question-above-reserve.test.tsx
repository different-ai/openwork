import { afterAll, afterEach, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { UIMessage } from "ai"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

GlobalRegistrator.register({ url: "https://web.example/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider")
const { MessageList } = await import("../src/components/chat/message-list")
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
let mounted: { root: Root; container: HTMLElement } | null = null

afterEach(async () => {
  if (!mounted) return
  const { root, container } = mounted
  await act(async () => root.unmount())
  container.remove()
  mounted = null
})
afterAll(() => {
  queryClient.clear()
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  GlobalRegistrator.unregister()
})

const messages: UIMessage[] = [
  { id: "user_ask", role: "user", parts: [{ type: "text", text: "Export the report." }], metadata: { opencode: { created: 900 } } },
  { id: "reply", role: "assistant", parts: [{ type: "text", text: "The report is ready to export." }], metadata: { opencode: { created: 1000 } } },
]

function liveTurnView(question: boolean) {
  return createElement(QueryClientProvider, { client: queryClient,
    children: createElement(DenAuthProvider, { children: createElement(PlatformProvider, {
    value: createDefaultPlatform(),
    children: createElement(MessageListProvider, {
      workspaceId: "workspace_fixture", sessionId: "session_fixture",
      showThinking: true, developerMode: false, displaySuggestions: false, providerConnectedCount: 0,
      dispatchAction: () => {}, setPrompt: () => {}, onRevertToUserMessage: () => {},
      onForkAtMessage: () => {}, onEditUserMessage: () => {},
      onMcpReconnect: async () => {}, onMcpReopenAuthorization: async () => {},
      children: createElement(MessageList, {
        messages, status: "streaming", activityStatus: question ? "waiting" : "responding",
        trailing: question ? createElement("div", { "data-composer-interaction": "question" }, "Choose a file format") : null,
        trailingWaitsForPerson: question,
      }),
    }),
  }) }) })
}

test("a pending question replaces the live reserve and streaming resumes with a fresh measurement", async () => {
  const container = document.createElement("div")
  container.setAttribute("data-thread-scroll", "")
  Object.defineProperty(container, "clientHeight", { value: 1000 })
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const render = (question: boolean) => act(async () => root.render(liveTurnView(question)))
  const reserveSelector = "[data-live-turn-reserve]"
  const reserve = () => container.querySelector<HTMLElement>(reserveSelector)
  const observers = new Set<{ targets: Set<Element>; notify: () => void }>()
  const previousObserver = globalThis.ResizeObserver
  Reflect.set(globalThis, "ResizeObserver", class {
    targets = new Set<Element>()
    constructor(private callback: ResizeObserverCallback) { observers.add(this) }
    observe(target: Element) { this.targets.add(target) }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
    notify() { this.callback([], this as unknown as ResizeObserver) }
  })
  let turnHeight = 600
  const geometry = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(reserveSelector)) return new DOMRect(0, turnHeight, 600, Number.parseFloat(this.style.height) || 0)
    return new DOMRect(0, 0, 600, 0)
  })

  try {
    await render(false)
    const list = reserve()?.parentElement
    expect(list).toBeDefined()
    const resize = (height: number) => act(async () => {
      turnHeight = height
      for (const observer of observers) if (list && observer.targets.has(list)) observer.notify()
    })
    await resize(200)
    expect(reserve()?.style.height).toBe("400px")

    await render(true)
    const card = container.querySelector('[data-composer-interaction="question"]')
    expect(card).not.toBeNull()
    expect(list?.lastElementChild).toBe(card)
    expect(card?.previousElementSibling?.getAttribute("data-thread-group")).toBe("reply")
    expect(reserve()).toBeNull()
    await resize(120)

    await render(false)
    expect(reserve()?.style.height).toBe("")
    await resize(70)
    expect(reserve()?.style.height).toBe("50px")
  } finally {
    geometry.mockRestore()
    Reflect.set(globalThis, "ResizeObserver", previousObserver)
  }
})
