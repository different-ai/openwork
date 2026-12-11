import { afterAll, afterEach, expect, test } from "bun:test"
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

type Part = UIMessage["parts"][number]
const QUESTION = "Should I go ahead with the core fix?"
const LEAD_IN = "Text formats can go to every model as plain text; binaries cannot, so those would go by path."
const AFTER = "Done: xml, json and csv attachments are now sent as plain text."
const created = (at: number) => ({ opencode: { created: at, completed: at + 500 } })
const text = (value: string): Part => ({ type: "text", text: value })
const shell = (id: string): Part => ({ type: "dynamic-tool", toolName: "bash", toolCallId: id, state: "output-available", input: { command: "rg text/plain" }, output: "3 matches" })
const question = (answer?: string): Part => ({
  type: "dynamic-tool", toolName: "question", toolCallId: "call_question",
  input: { questions: [{ header: "Proceed?", question: QUESTION, options: [{ label: "Yes", description: "Implement it" }, { label: "Not yet", description: "Keep discussing" }] }] },
  ...(answer
    ? { state: "output-available" as const, output: `User has answered your questions: "${QUESTION}"="${answer}". You can now continue with the user's answers in mind.` }
    : { state: "input-available" as const }),
})
const user: UIMessage = { id: "user_ask", role: "user", parts: [text("is this going to work for every model?")], metadata: { opencode: { created: 900 } } }
const assistant = (id: string, at: number, parts: Part[]): UIMessage => ({ id, role: "assistant", parts: [{ type: "step-start" }, ...parts], metadata: created(at) })

// The steps a real turn took before it asked: where the agent's words sat relative to its tool calls and its question.
// `folds` is how many runs of tool steps fold into "Worked for…" once the turn is over.
const shapes: Record<string, { steps: (ask: Part) => UIMessage[]; folds: number }> = {
  "words, then tool steps, then the question in a step of its own": { folds: 0, steps: (ask) => [
    assistant("a1", 1000, [text(LEAD_IN), shell("call_1")]),
    assistant("a2", 2000, [shell("call_2")]),
    assistant("a3", 3000, [ask]),
  ] },
  "tool steps, then words and the question in one step": { folds: 1, steps: (ask) => [
    assistant("a1", 1000, [shell("call_1")]),
    assistant("a2", 2000, [shell("call_2")]),
    assistant("a3", 3000, [text(LEAD_IN), ask]),
  ] },
  "a tool call, then words and the question, all in one step": { folds: 1, steps: (ask) => [
    assistant("a1", 1000, [shell("call_1"), text(LEAD_IN), ask]),
  ] },
}

function view(messages: UIMessage[], waiting: boolean) {
  return createElement(QueryClientProvider, { client: queryClient,
    children: createElement(DenAuthProvider, { children: createElement(PlatformProvider, {
    value: createDefaultPlatform(),
    children: createElement(MessageListProvider, {
      workspaceId: "workspace_fixture", sessionId: "session_fixture",
      showThinking: false, developerMode: false, displaySuggestions: false, providerConnectedCount: 0,
      dispatchAction: () => {}, setPrompt: () => {}, onRevertToUserMessage: () => {},
      onForkAtMessage: () => {}, onEditUserMessage: () => {},
      onMcpReconnect: async () => {}, onMcpReopenAuthorization: async () => {},
      children: createElement(MessageList, {
        messages, status: waiting ? "streaming" : "ready", activityStatus: waiting ? "waiting" : undefined,
        trailing: waiting ? createElement("div", { "data-composer-interaction": "question" }, QUESTION) : null,
        trailingWaitsForPerson: waiting,
      }),
    }),
  }) }) })
}

async function render(messages: UIMessage[], waiting: boolean) {
  const container = document.createElement("div")
  container.setAttribute("data-thread-scroll", "")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  await act(async () => root.render(view(messages, waiting)))
  return container
}

// The innermost element that holds the text, and whether it sits inside a folded "Worked for…" panel.
function shown(container: HTMLElement, value: string) {
  const holder = [...container.querySelectorAll<HTMLElement>("*")].findLast((node) => node.textContent?.includes(value))
  if (!holder) return null
  let folded = false
  for (let node: HTMLElement | null = holder; node && node !== container; node = node.parentElement) {
    if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") folded = true
    if (node.getAttribute("data-slot") === "collapsible-content" && node.hasAttribute("data-closed")) folded = true
  }
  return { holder, folded }
}

const foldedSteps = (container: HTMLElement) => container.querySelectorAll("button[aria-label$='Show steps']").length

const before = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

for (const [name, { steps, folds }] of Object.entries(shapes)) {
  test(`while a question waits, what the agent wrote first stays on screen above it: ${name}`, async () => {
    const container = await render([user, ...steps(question())], true)
    const words = shown(container, LEAD_IN)
    const card = container.querySelector("[data-composer-interaction='question']")
    expect(words).not.toBeNull()
    expect(words?.folded).toBe(false)
    expect(card).not.toBeNull()
    expect(before(words!.holder, card!)).toBe(true)
    expect(foldedSteps(container)).toBe(0)
  })

  test(`once it is answered and the turn is over, those words are still on screen above the answer: ${name}`, async () => {
    const container = await render([user, ...steps(question("Yes")), assistant("a9", 9000, [text(AFTER)])], false)
    const words = shown(container, LEAD_IN)
    const answer = shown(container, "You answered")
    const reply = shown(container, AFTER)
    expect(words).not.toBeNull()
    expect(words?.folded).toBe(false)
    expect(answer?.folded).toBe(false)
    expect(reply?.folded).toBe(false)
    expect(before(words!.holder, answer!.holder)).toBe(true)
    expect(before(answer!.holder, reply!.holder)).toBe(true)
    expect(foldedSteps(container)).toBe(folds)
  })
}
