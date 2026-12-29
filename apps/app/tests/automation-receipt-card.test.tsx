import { expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { AutomationRunCardRun } from "@openwork/types/automation-run-card"
import type { AutomationRunEvent } from "@openwork/types/automations"
import { act, type ComponentProps } from "react"

import { AutomationReceiptCard } from "../src/react-app/domains/automations/automation-receipt-card"
import { automationRunConnectionFix } from "../src/react-app/domains/automations/automation-format"

const run: AutomationRunCardRun = {
  id: "run-1", automationId: "automation-1", status: "succeeded", error: null,
  resultSummary: "Counted twelve items.", attemptCount: 1, startedAt: 100,
  finishedAt: 110, scheduledFor: null, createdAt: 99,
}
const automation = { name: "Inventory check" }
const revision = { instructions: "Count the items in the inventory." }

function event(type: AutomationRunEvent["type"], payload: AutomationRunEvent["payload"]): AutomationRunEvent {
  return { id: "event-1", runId: run.id, attempt: 1, sequence: 1, type, payload, createdAt: 105 }
}

async function withReceipt(props: ComponentProps<typeof AutomationReceiptCard>, check: (container: HTMLDivElement) => void | Promise<void>) {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = (await import("react-dom/client")).createRoot(container)
  try {
    await act(async () => root.render(<AutomationReceiptCard {...props} />))
    await check(container)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    if (ownsDom) await GlobalRegistrator.unregister()
  }
}

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)
}

test("a finished receipt shows the outcome first, with instructions and activity available on demand", async () => {
  await withReceipt({ receipt: { automation, revision, run, events: [] }, connectionFix: null, openLink: () => {}, children: <p>Inventory totals by shelf</p> }, async (container) => {
    expect(container.textContent).toContain(automation.name)
    expect(container.textContent).toContain("Done")
    expect(container.textContent).toContain("Counted twelve items.")
    expect(container.textContent).not.toContain(revision.instructions)
    expect(container.textContent).not.toContain("Inventory totals by shelf")
    expect(button(container, "Open run")).toBeUndefined()
    const instructions = button(container, "Show instructions")
    if (!instructions) throw new Error("Missing Show instructions button")
    await act(async () => instructions.click())
    expect(container.textContent).toContain(revision.instructions)
    const activity = button(container, "Show activity")
    if (!activity) throw new Error("Missing Show activity button")
    await act(async () => activity.click())
    expect(container.textContent).toContain("Inventory totals by shelf")
  })
})

test("a receipt identifies a run that produced an outcome but did not finish every step", async () => {
  const events = [event("capability_execution", { outcome: "failed", tool: "update_inventory", connectionName: "Inventory" })]
  await withReceipt({ receipt: { automation, revision, run, events }, connectionFix: null, openLink: () => {} }, (container) => {
    expect(container.textContent).toContain("Partly done")
    expect(container.textContent).toContain("Counted twelve items.")
    expect(container.textContent).toContain("Inventory")
  })
})

test("a failed receipt explains what stopped the run", async () => {
  const message = "The inventory file was unavailable."
  const failed: AutomationRunCardRun = { ...run, status: "failed", resultSummary: null, error: { code: "execution_failed", message, retryable: false } }
  await withReceipt({ receipt: { automation, revision, run: failed, events: [] }, connectionFix: null, openLink: () => {} }, (container) => {
    expect(container.textContent).toContain("Failed")
    expect(container.textContent).toContain(message)
  })
})

test("a receipt offers one reconnect action and opens the connection settings", async () => {
  const failed: AutomationRunCardRun = {
    ...run, status: "failed", resultSummary: null,
    error: { code: "connection_action_required", message: "The run needs a fresh sign-in.", retryable: false },
  }
  const events = [event("warning", { code: "connection_action_required", connectionId: "inventory-fixture", connectionName: "Inventory", state: "reauth_required" })]
  const openLink = mock((_url: string) => {})
  const connectionFix = automationRunConnectionFix(failed, events, "https://den.example.test")
  await withReceipt({ receipt: { automation, revision, run: failed, events }, connectionFix, openLink }, async (container) => {
    expect(container.textContent).toContain("Needs you")
    const reconnect = [...container.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "Reconnect Inventory")
    expect(reconnect).toHaveLength(1)
    if (!reconnect[0]) throw new Error("Missing Reconnect Inventory button")
    await act(async () => reconnect[0]?.click())
    expect(openLink.mock.calls).toEqual([["https://den.example.test/dashboard/your-connections?connectionId=inventory-fixture"]])
  })
})
