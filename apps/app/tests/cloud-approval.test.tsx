/** @jsxImportSource react */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { RemoteSessionAnswerInput } from "@openwork/types/automations"
import { act } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CloudApproval } from "../src/react-app/domains/session/remote-threads/cloud-approval"
import type { RemoteAnswerAttempt } from "../src/react-app/domains/session/remote-threads/remote-thread-store"

const ownsDom = typeof document === "undefined"
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const scope = "Laptop: /shared/notes.txt"
const pending = { kind: "permission", requestId: "approval_1", title: "Read files", detail: scope } as const
const noop = async () => null
const rejected = { kind: "permission", requestId: pending.requestId, decision: "reject" } as const
const sending: RemoteAnswerAttempt = { answer: rejected, phase: "sending", failure: null, startedAt: 1, settledAt: null }

test("the prompt names the action and Computer once with the exact path underneath", () => {
  const markup = renderToStaticMarkup(<CloudApproval pending={pending} onAnswer={noop} />)
  expect(markup).toContain("Read this file on Laptop?")
  expect(markup.split("Laptop")).toHaveLength(2)
  expect(markup).toContain("/shared/notes.txt")
  expect(markup).not.toContain("Permission on Cloud chat")
})

test("names the real computer once and displays full plain-text scope and command", () => {
  const command = `cat ${"directory/".repeat(100)}notes.txt\nwc -l notes.txt`
  const markup = renderToStaticMarkup(<CloudApproval pending={{ ...pending, title: "Shell", command }} onAnswer={noop} />)
  expect(markup).toContain("Run a shell command?")
  expect(markup.split(scope)).toHaveLength(2)
  expect(markup).toContain(command)
  expect(markup).toContain("whitespace-pre-wrap wrap-anywhere")
  expect(markup).not.toContain("truncate")
  expect(markup.match(/>Deny<\/button>/g)).toHaveLength(1)
  expect(markup.match(/>Allow once<\/button>/g)).toHaveLength(1)
  expect(markup).not.toContain("Permission on Cloud chat")
})

test("cannot approve while loading or when the wire limit may have clipped the scope", () => {
  const loading = renderToStaticMarkup(<CloudApproval onAnswer={noop} />)
  expect(loading).not.toContain("<button")
  const incomplete = renderToStaticMarkup(<CloudApproval pending={{ ...pending, detail: "a".repeat(2000) }} onAnswer={noop} />)
  expect(incomplete).toContain("The full action may not be visible")
  expect(incomplete).toContain("Deny</button>")
  expect(incomplete).not.toContain("Allow once</button>")
})

test("a stale decision is blocked, but cannot block a different request", () => {
  const failure: RemoteAnswerAttempt = {
    ...sending,
    phase: "failed",
    failure: { code: "stale_request", message: "That was already answered, or the task has moved on.", retryable: false },
  }
  const stale = renderToStaticMarkup(<CloudApproval pending={pending} attempt={failure} onAnswer={noop} />)
  expect(stale).toContain('role="alert"')
  expect(stale.match(/ disabled=""/g)).toHaveLength(2)
  const next = renderToStaticMarkup(<CloudApproval pending={{ ...pending, requestId: "approval_2" }} attempt={failure} onAnswer={noop} />)
  expect(next).not.toContain('role="alert"')
  expect(next).not.toContain('disabled=""')
})

test("one deliberate choice, then sending, exact retry, and denial receipt", async () => {
  const { createRoot } = await import("react-dom/client")
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const answers: RemoteSessionAnswerInput[] = []
  const gate = Promise.withResolvers<null>()
  const onAnswer = async (answer: RemoteSessionAnswerInput) => {
    answers.push(answer)
    return gate.promise
  }
  const render = (attempt?: RemoteAnswerAttempt) => act(async () => root.render(<CloudApproval pending={pending} attempt={attempt} onAnswer={onAnswer} />))
  const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent === text)
  try {
    await render()
    await act(async () => {
      button("Deny")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }))
    })
    expect(answers).toEqual([])
    await act(async () => {
      button("Deny")?.click()
      button("Allow once")?.click()
    })
    expect(answers).toEqual([rejected])
    await render(sending)
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Sending decision…")
    expect(host.querySelector("button")).toBeNull()
    gate.resolve(null)
    await render({ ...sending, phase: "failed", failure: { code: "request_failed", message: "Couldn't send your answer. Try again.", retryable: true } })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Try again")
    expect(button("Allow once")).toBeUndefined()
    await act(async () => button("Deny")?.click())
    expect(answers).toEqual([rejected, rejected])
    await render({ ...sending, phase: "sent" })
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Denied")
    expect(host.querySelector("button")).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
