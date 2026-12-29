import { afterAll, afterEach, expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { AutomationReviewDialogProps } from "../src/react-app/design-system/automation-review-dialog"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const { act, useState } = await import("react")
const { createRoot } = await import("react-dom/client")
const { AutomationReviewDialog } = await import("../src/react-app/design-system/automation-review-dialog")

const disposers: Array<() => void> = []
afterEach(async () => {
  await act(async () => { for (const dispose of disposers.splice(0)) dispose() })
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const instructions = "  Read the new notes.\n\nSend a **short** summary with <draft> in the subject.\n"

function Review({ onOpenChange, open: initialOpen, ...props }: AutomationReviewDialogProps) {
  const [open, setOpen] = useState(initialOpen)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Review schedule</button>
      <AutomationReviewDialog {...props} open={open} onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen)
        setOpen(nextOpen)
      }} />
    </>
  )
}

async function mount(overrides: Partial<AutomationReviewDialogProps> = {}) {
  const props: AutomationReviewDialogProps = {
    open: true,
    onOpenChange: () => {},
    name: "Morning digest",
    schedule: { kind: "daily", hour: 9, minute: 15, timezone: "UTC" },
    instructions,
    where: "On this computer.",
    blockedReason: null,
    busy: false,
    canCreate: true,
    onCreate: () => {},
    ...overrides,
  }
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  disposers.push(() => { root.unmount(); host.remove() })
  await act(async () => { root.render(<Review {...props} />) })
  return host
}

function dialog() {
  const content = document.querySelector<HTMLElement>("[role=dialog][data-automation-review]")
  if (!content) throw new Error("Missing review dialog")
  return content
}

function button(label: string, container: ParentNode = dialog()) {
  const target = [...container.querySelectorAll("button")].find(item => item.textContent === label)
  if (!target) throw new Error(`Missing button: ${label}`)
  return target
}

async function click(target: HTMLElement) {
  await act(async () => { target.click() })
}

async function escape() {
  await act(async () => {
    dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  })
}

test("shows what will run, when and where, and approves on click", async () => {
  const onCreate = mock(() => {})
  await mount({ onCreate, details: <p>Uses this workspace</p> })

  const content = dialog()
  expect(document.getElementById(content.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Morning digest")
  const paragraphs = [...content.querySelectorAll("p")].map(item => item.textContent)
  expect(paragraphs).toContain("Daily · 09:15 · UTC")
  expect(paragraphs).toContain("On this computer.")
  expect(paragraphs).toContain(instructions)
  const details = content.querySelector("details")
  expect(details?.open).toBe(false)
  expect(details?.querySelector("summary")?.textContent).toBe("Details")

  const create = button("Create and turn on")
  expect(create.hasAttribute("data-create-automation")).toBe(true)
  await click(create)
  expect(onCreate).toHaveBeenCalledTimes(1)
})

test("blocked approval shows the reason and cannot create", async () => {
  const onCreate = mock(() => {})
  await mount({ onCreate, canCreate: false, blockedReason: "Connect your calendar first." })

  expect(dialog().querySelector("[role=status]")?.textContent).toBe("Connect your calendar first.")
  const create = button("Create and turn on")
  expect(create.disabled).toBe(true)
  await click(create)
  expect(onCreate).not.toHaveBeenCalled()
})

test("busy approval cannot create again or close", async () => {
  const onOpenChange = mock(() => {})
  await mount({ busy: true, onOpenChange })

  expect(button("Turning on").disabled).toBe(true)
  const close = button("Close")
  expect(close.disabled).toBe(true)
  await click(close)
  await escape()
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(dialog().isConnected).toBe(true)
})

test("focus moves into the dialog and Escape returns it to the opener when idle", async () => {
  const onOpenChange = mock(() => {})
  const host = await mount({ open: false, onOpenChange })
  const opener = button("Review schedule", host)
  opener.focus()
  await click(opener)
  expect(dialog().contains(document.activeElement)).toBe(true)

  await escape()

  expect(onOpenChange.mock.calls).toEqual([[false]])
  expect(document.querySelector("[data-automation-review]")).toBeNull()
  expect(document.activeElement).toBe(opener)
})
