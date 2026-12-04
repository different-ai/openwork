import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { DynamicToolUIPart } from "ai"
import type { RemoteSessionAnswerInput, RemoteSessionPending, RemoteSessionPendingSummary, RemoteSessionThreadStatus } from "@openwork/types/automations"
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import * as den from "../src/app/lib/den"
import { MessageListProvider } from "../src/components/chat/message-list-provider"
import { RemoteThreadRunLine } from "../src/components/chat/remote-thread-run-line"
import { rowQuestionOptions } from "../src/lib/remote-session-answers"
import type { RemoteThreadStart } from "../src/lib/remote-session-thread"
import { answerRemoteThread } from "../src/react-app/domains/session/remote-threads/remote-thread-actions"
import { RemoteThreadAnswerCard, RemoteThreadAnswerSlot } from "../src/react-app/domains/session/remote-threads/remote-thread-answer-card"
import { beginRemoteAnswer, settleRemoteAnswer, useRemoteThreadStore, type RemoteThreadEntry } from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { remoteThreadView } from "../src/react-app/domains/session/remote-threads/remote-thread-view"

const question: Extract<RemoteSessionPending, { kind: "question" }> = {
  kind: "question", requestId: "que_1", questions: [{
    header: "", question: "Which branch should I release from?", multiple: false, custom: false,
    options: [{ label: "dev", description: "The default branch" }, { label: "main", description: "" }],
  }],
}
const permission: RemoteSessionPending = { kind: "permission", requestId: "per_1", title: "Run a command", detail: "Run the tests", command: "pnpm test" }
const start: RemoteThreadStart = {
  key: "command:cmd_answers", ref: { commandId: "cmd_answers" }, toolCallId: "call_answers", title: "Release notes",
  prompt: "Release notes", target: "desktop", sessionId: "ses_1", workspaceId: "ws_1", computerId: null,
}
const part: DynamicToolUIPart = { type: "dynamic-tool", toolName: "remote-session:create", toolCallId: "call_answers", state: "output-available", input: {}, output: {} }
const summary: Extract<RemoteSessionPendingSummary, { kind: "question" }> = {
  kind: "question", requestId: "que_1", question: "Which branch?", options: ["dev", "main"], multiple: false, custom: false, questionCount: 1,
}
const waiting: RemoteSessionThreadStatus = {
  ref: "cmd_answers", changed: true, version: "v1", target: "desktop", state: "waiting", waitingFor: "question", title: "Release notes",
  computerId: null, computerLabel: "Studio Mac", sessionId: "ses_1", workspaceId: "ws_1", messageCount: 2, preview: null, error: null, observedAt: 1,
  pending: summary, pendingDetail: question,
}
const permissionStatus: RemoteSessionThreadStatus = { ...waiting, waitingFor: "permission", pending: permission, pendingDetail: permission }
const answer: RemoteSessionAnswerInput = { kind: "question", requestId: question.requestId, answers: [["main"]] }

function seed(status = waiting) {
  const entry: RemoteThreadEntry = { start, organizationId: "org_1", version: status.version, status, stale: false, checkedAt: 1, activeSince: null,
    firstSeenAt: 1, followedUpAt: null, followUpVersion: null, revivedAt: null, owners: {}, viewers: 1, lastViewedAt: Date.now() }
  useRemoteThreadStore.setState({ threads: { [start.key]: entry } })
  return entry
}
const current = () => useRemoteThreadStore.getState().threads[start.key]!
const view = (now = Date.now()) => remoteThreadView(start, current(), now)

afterEach(() => {
  useRemoteThreadStore.getState().clearAll()
  mock.restore()
})

function transport(result: () => Promise<unknown>) {
  const settings = { ...den.readDenSettings(), activeOrgId: "org_1", authToken: "test" }
  const client = den.createDenClient({ baseUrl: "http://localhost", token: "test" })
  const send = mock(result)
  const read = mock(async () => ({ messages: [] }))
  const status = spyOn(client, "getRemoteSessionStatus").mockResolvedValue({ threads: [current().status!], retryAfterMs: null })
  spyOn(client, "remoteSessionAction").mockImplementation(async (_org, action) => action === "read" ? read() : send())
  spyOn(den, "createDenClient").mockReturnValue(client)
  spyOn(den, "readDenSettings").mockReturnValue(settings)
  return { send, read, status }
}

async function render(node: ReactNode, check: (container: HTMLElement) => Promise<void> | void) {
  const ownedDom = typeof window === "undefined"
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" })
  const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => { root.render(node) })
    await check(container)
  } finally {
    await act(async () => { root.unmount() })
    container.remove()
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment)
    if (ownedDom) await GlobalRegistrator.unregister()
  }
}

function Slot({ pagePending }: { pagePending?: RemoteSessionPending }) {
  const entry = useRemoteThreadStore((s) => s.threads[start.key]!)
  const page = pagePending ? { title: null, messages: [], nextCursor: null, pending: pagePending } : null
  return <RemoteThreadAnswerSlot entry={entry} conversation={{ view: remoteThreadView(start, entry, Date.now()), page }} />
}

function Row() {
  return <MessageListProvider workspaceId="workspace-1" sessionId="session-1"
    showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={1}
    onRevertToUserMessage={() => {}} onForkAtMessage={() => {}} onEditUserMessage={() => {}}
    onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}}
    dispatchAction={() => {}} setPrompt={() => {}}>
    <RemoteThreadRunLine start={start} part={part} />
  </MessageListProvider>
}

function key(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
}
function button(container: Element, label: string) {
  const control = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label)
  if (!control) throw new Error(`Missing button: ${label}`)
  return control
}
const receipt = (container: Element, id: string) => container.querySelector(`[role=status][data-remote-answer-receipt="${id}"]`)
const alert = (container: Element) => container.querySelector("[role=alert][data-remote-answer-error]")

test("choosing and submitting from the question panel shares an immediate receipt with the row", async () => {
  const entry = seed()
  const reply = Promise.withResolvers<unknown>()
  await render(<><Row /><Slot /><RemoteThreadAnswerCard pending={question} computer="Studio Mac" onAnswer={(a) => answerRemoteThread(entry, a)} /></>, async (container) => {
    const { send } = transport(() => reply.promise)
    const form = container.querySelector("[data-question-variant=thread]")!
    expect(form.textContent).toContain(question.questions[0]!.question)
    expect(container.textContent).toContain("Question from Studio Mac")
    expect(container.querySelector("a")).toBeNull()
    expect(button(form, "Submit").disabled).toBe(true)
    const main = button(form, "main")
    await act(async () => { main.click() })
    expect(main.getAttribute("aria-checked")).toBe("true")
    expect(send).toHaveBeenCalledTimes(0)
    const rowButton = container.querySelector<HTMLButtonElement>("[data-remote-thread-answer-option=dev]")!
    await act(async () => { button(form, "Submit").click(); rowButton.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(current().answerAttempt).toMatchObject({ phase: "sending", answer })
    expect(receipt(container, question.requestId)?.textContent).toBe("You answered: main")
    expect(container.querySelector("[data-remote-session-question-slot] [data-remote-answer]")).toBeNull()
    expect(view().state).toBe("running")
    expect(container.querySelector("[data-remote-thread-state=running]")).not.toBeNull()
    expect(container.querySelector("[data-remote-thread-answers]")).toBeNull()
    await act(async () => { reply.resolve({ state: "answered" }) })
    expect(current().answerAttempt?.phase).toBe("sent")
    expect(receipt(container, question.requestId)?.textContent).toBe("You answered: main")
  })
})

test("the receipt keeps a person's own words even when the row is clicked in the same turn", async () => {
  seed({ ...waiting, pending: { ...summary, custom: true }, pendingDetail: { ...question, questions: [{ ...question.questions[0]!, custom: true }] } })
  await render(<><Row /><Slot /></>, async (container) => {
    const reply = Promise.withResolvers<unknown>()
    const { send } = transport(() => reply.promise)
    const input = container.querySelector("input")!
    await act(async () => { input.focus() })
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "the release branch")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }))
    })
    const submit = button(container, "Send")
    const option = container.querySelector<HTMLButtonElement>("[data-remote-thread-answer-option=dev]")!
    await act(async () => { submit.click(); option.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(receipt(container, question.requestId)?.textContent).toBe("You answered: the release branch")
    expect(container.querySelector("[data-remote-answer]")).toBeNull()
    await act(async () => { reply.resolve({ state: "answered" }) })
  })
})

test("double click and ⌘Enter + click send a permission only once", async () => {
  seed(permissionStatus)
  await render(<Slot />, async (container) => {
    const reply = Promise.withResolvers<unknown>()
    const { send } = transport(() => reply.promise)
    const card = container.querySelector("[data-remote-answer=permission]")!
    expect(card.textContent).toContain("Permission on Studio Mac")
    expect(card.querySelector("[data-permission-approval] pre")?.textContent).toBe("pnpm test")
    expect(card.textContent).not.toContain("Always allow")
    const allow = button(card, "Allow once")
    await act(async () => { key(card, { key: "Enter", metaKey: true }); allow.click(); allow.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(receipt(container, permission.requestId)?.textContent).toBe("Allowed once")
    await act(async () => { reply.resolve({ state: "answered" }) })
  })
})

test("an unconfirmed permission cannot be sent again from the old card", async () => {
  seed(permissionStatus)
  await render(<Slot />, async (container) => {
    const { send } = transport(async () => ({ error: "desktop_request_pending", message: "Internal error", retryable: true }))
    await act(async () => { button(container, "Allow once").click() })
    expect(alert(container)?.textContent).toBe("Studio Mac hasn't confirmed your answer yet. Check the task before answering again.")
    expect(container.textContent).not.toContain("Try again")
    expect(button(container, "Allow once").disabled).toBe(true)
    expect(button(container, "Deny").disabled).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

test("a stale refusal removes the receipt, refreshes status and transcript and cannot be retried", async () => {
  const entry = seed(permissionStatus)
  const reply = Promise.withResolvers<unknown>()
  await render(<Slot />, async (container) => {
    const { send, read, status } = transport(() => reply.promise)
    await act(async () => { button(container, "Deny").click() })
    expect(receipt(container, permission.requestId)?.textContent).toBe("Denied")
    await act(async () => { reply.reject(new den.DenApiError(409, "stale_request", "old")) })
    expect(receipt(container, permission.requestId)).toBeNull()
    expect(alert(container)?.textContent).toBe("That was already answered, or the task has moved on.")
    expect(view().state).toBe("waiting")
    expect(container.textContent).not.toContain("Try again")
    expect(read).toHaveBeenCalledTimes(1)
    expect(status.mock.calls[0]?.[1]).toMatchObject({ includePendingDetail: true, waitMs: 0 })
    await answerRemoteThread(entry, { requestId: permission.requestId, kind: "permission", decision: "reject" })
    expect(send).toHaveBeenCalledTimes(1)
  })
})

test("an offline computer shows the fix; Try again sends the same answer and restores the receipt", async () => {
  seed(permissionStatus)
  await render(<Slot />, async (container) => {
    const { send } = transport(async () => ({ state: "answered" }))
    send.mockRejectedValueOnce(new den.DenApiError(503, "desktop_offline", "unreachable"))
    await act(async () => { button(container, "Deny").click() })
    expect(alert(container)?.textContent).toContain("Studio Mac isn't connected. Open OpenWork there, then try again.")
    expect(receipt(container, permission.requestId)).toBeNull()
    expect(button(container, "Allow once").disabled).toBe(false)
    await act(async () => { button(container, "Try again").click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(current().answerAttempt?.answer).toEqual({ kind: "permission", requestId: permission.requestId, decision: "reject" })
    expect(alert(container)).toBeNull()
    expect(receipt(container, permission.requestId)?.textContent).toBe("Denied")
  })
})

test("a single-choice question shows its options and Other answer… on the row", async () => {
  seed()
  await render(<Row />, (container) => {
    expect([...container.querySelectorAll("[data-remote-thread-answers] button")].map((b) => b.textContent)).toEqual(["dev", "main", "Other answer…"])
  })
  expect(rowQuestionOptions({ ...summary, options: ["a", "b", "c", "d", "e"] })?.options).toEqual(["a", "b", "c", "d"])
  expect(rowQuestionOptions({ ...summary, multiple: true })).toBeNull()
  expect(rowQuestionOptions({ ...summary, questionCount: 2 })).toBeNull()
  expect(rowQuestionOptions(permission)).toBeNull()
})

test("the status can supply the whole question without a page; mismatched or older status detail falls back to the page", async () => {
  seed()
  await render(<Slot />, (container) => { expect(container.querySelector("[data-question-text]")?.textContent).toBe(question.questions[0]!.question) })
  for (const detail of [undefined, { ...question, requestId: "old" }]) {
    seed({ ...waiting, pendingDetail: detail })
    await render(<Slot pagePending={question} />, (container) => { expect(container.querySelector("[data-question-text]")?.textContent).toBe(question.questions[0]!.question) })
  }
})

test("a sent answer stops overriding waiting after 15 seconds but still refuses duplicate submissions", () => {
  const entry = seed()
  const sending = beginRemoteAnswer(entry, answer)!
  settleRemoteAnswer(start.key, sending, null)
  const end = current().answerAttempt!.settledAt!
  expect(view(end + 14_999).state).toBe("running")
  expect(view(end + 15_000).state).toBe("waiting")
  expect(beginRemoteAnswer(current(), answer)).toBeNull()
})

for (const source of ["status", "bound"] as const) {
  test(`${source} preserves the same request and drops the attempt on another request or a non-waiting state`, () => {
    const apply = (status: RemoteSessionThreadStatus) => {
      const store = useRemoteThreadStore.getState()
      if (source === "status") store.apply({ threads: [status], retryAfterMs: null }, [start.key], Date.now())
      else store.applyBoundSessions("org_1", [{ commandId: status.ref, threadKey: start.key, status, prompt: null, title: start.title,
        parentWorkspaceId: null, parentSessionId: null, target: "desktop", activeSince: 1, updatedAt: 1, tailUpdatedAt: null }])
    }
    for (const next of [{ ...waiting, pending: { ...summary, requestId: "que_2" } }, { ...waiting, state: "idle" as const, pending: null }]) {
      const sending = beginRemoteAnswer(seed(), answer)!
      apply(waiting)
      expect(current().answerAttempt).toBe(sending)
      apply(next)
      expect(current().answerAttempt).toBeUndefined()
      expect(view().state).toBe(next.state)
      expect(settleRemoteAnswer(start.key, sending, null)).toBe(false)
      expect(current().answerAttempt).toBeUndefined()
    }
  })
}
