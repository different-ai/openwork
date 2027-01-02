import { expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { AutomationRunCardModel, AutomationRunIssue } from "@openwork/types/automation-run-card"
import { act, type ReactNode } from "react"

import { currentLocale } from "../src/i18n"
import { AutomationRunCard } from "../src/react-app/design-system/automation-run-card"

const model: AutomationRunCardModel = {
  runId: "run_test_digest",
  automationId: "automation_test_digest",
  name: "Morning digest",
  status: "partly_done",
  at: Date.now(),
  outcome: "Summarized 3 messages.",
  issues: [],
}

function findButton(container: HTMLElement, label: string) {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  return button
}

async function withCard(testCard: (container: HTMLElement, render: (node: ReactNode) => void) => Promise<void>) {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
  const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = (await import("react-dom/client")).createRoot(container)
  try {
    await testCard(container, (node) => root.render(node))
  } finally {
    await act(async () => root.unmount())
    container.remove()
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment)
    if (ownsDom) await GlobalRegistrator.unregister()
  }
}

test("status and outcome stay visible while instructions and activity are collapsed", async () => {
  await withCard(async (container, render) => {
    const rawId = "emc_A1b2C3d4E5f6"
    const renderActivity = mock(() => {})
    function Activity() {
      renderActivity()
      return <p>Full activity</p>
    }

    await act(async () => render(
      <AutomationRunCard model={model} instructions={`Summarize the inbox from ${rawId} and use notion-update-page.`}>
        <Activity />
      </AutomationRunCard>,
    ))

    expect(container.textContent).toContain("Morning digest")
    expect(container.textContent).toContain("Partly done")
    expect(container.textContent).toContain("Summarized 3 messages.")
    expect(container.textContent).not.toContain("Summarize the inbox")
    expect(container.textContent).not.toContain(rawId)
    expect(renderActivity).not.toHaveBeenCalled()

    await act(async () => findButton(container, "Show instructions").click())
    expect(container.textContent).toContain("Summarize the inbox")
    expect(container.textContent).not.toContain(rawId)
    expect(container.textContent).not.toContain("notion-update-page")
    expect(renderActivity).not.toHaveBeenCalled()

    await act(async () => findButton(container, "Show activity").click())
    expect(renderActivity).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("Full activity")
  })
})

test("shows the first three issues and invokes their actions and the open-run action", async () => {
  await withCard(async (container, render) => {
    const connection: AutomationRunIssue = {
      key: "inbox_connection",
      kind: "connection",
      tool: null,
      connectionId: null,
      connectionName: "Example Inbox",
      needsConnection: true,
    }
    const issues: AutomationRunIssue[] = [
      connection,
      { ...connection, key: "calendar_connection", connectionName: "Example Calendar", needsConnection: false },
      { ...connection, key: "blocked_step", kind: "blocked", connectionName: null, tool: "emc_A1b2C3d4E5f6" },
      { ...connection, key: "extra_issue", connectionName: "Example Backlog" },
    ]
    const connect = mock(() => {})
    const open = mock(() => {})
    await act(async () => render(
      <AutomationRunCard
        model={{ ...model, status: "needs_you", outcome: null, issues }}
        issueAction={(issue) => issue === connection ? { label: "Connect Example Inbox", run: connect } : null}
        onOpen={open}
      />,
    ))

    expect(container.textContent).toContain("Needs you")
    expect(container.textContent).toContain("Example Inbox needs to be connected")
    expect(container.textContent).toContain("Example Calendar needs a fresh sign-in")
    expect(container.textContent).toContain("A step is blocked by your organization")
    expect(container.textContent).not.toContain("Example Backlog")
    await act(async () => findButton(container, "Connect Example Inbox").click())
    await act(async () => findButton(container, "Open run").click())
    expect(connect).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  })
})

test("announces the working fallback and includes the date for earlier runs", async () => {
  await withCard(async (container, render) => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    await act(async () => render(<AutomationRunCard model={{ ...model, at: yesterday.getTime(), status: "working", outcome: null }} />))

    expect(container.querySelector('[role="status"]')?.textContent).toBe("Working on it")
    const time = container.querySelector("time")
    expect(time?.dateTime).toBe(yesterday.toISOString())
    expect(time?.textContent).toBe(yesterday.toLocaleString(currentLocale(), { dateStyle: "short", timeStyle: "short" }))
    expect(time?.title).toBe(yesterday.toLocaleString(currentLocale(), { dateStyle: "full", timeStyle: "long" }))
  })
})
