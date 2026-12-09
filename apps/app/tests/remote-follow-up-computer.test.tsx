import { afterAll, afterEach, expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { PickerComputer, SessionComputerState } from "@openwork/types/computer-picker"
import type { ReactElement } from "react"

let featureEnabled = true
mock.module("../src/react-app/domains/session/status/use-desktop-feature", () => ({
  useDesktopFeature: (key: string) => key === "computers" && featureEnabled,
}))

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })

const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider, notifyManager } = await import("@tanstack/react-query")
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server")
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider")
const { RemoteFollowUpComposer, useRemoteFollowUpComputerControl } = await import("../src/react-app/domains/session/remote-threads/remote-follow-up-composer")

type ComposerProps = Parameters<typeof RemoteFollowUpComposer>[0]

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const mounted: { host: HTMLElement; root: ReturnType<typeof createRoot> }[] = []
afterEach(async () => {
  for (const { host, root } of mounted.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
})

const computerSelector = "[data-remote-follow-up-computer]"

async function mount(element: ReactElement) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  mounted.push({ host, root })
  await act(async () => root.render(element))
  return host
}

const composerProps: ComposerProps = {
  draft: "",
  onDraftChange: () => {},
  onSend: () => {},
  onStop: () => {},
  computer: "Studio Mac",
  running: false,
  disabled: false,
  sending: false,
  stopping: false,
  error: null,
}

async function mountComposer(overrides: Partial<ComposerProps> = {}) {
  const onSend = mock(() => {})
  const host = await mount(<RemoteFollowUpComposer {...composerProps} onSend={onSend} {...overrides} />)
  return { host, onSend, computer: host.querySelector(computerSelector) }
}

test("renders the original computer label without a control", async () => {
  const { computer } = await mountComposer()
  expect(computer?.tagName).toBe("SPAN")
  expect(computer?.textContent).toBe("Studio Mac")
})

test("renders the supplied control in the computer wrapper instead of the plain label", async () => {
  const { computer, host } = await mountComposer({
    computerControl: <button type="button" data-testid="computer-control">Studio Mac</button>,
  })
  expect(computer?.querySelector('[data-testid="computer-control"]')?.textContent).toBe("Studio Mac")
  expect(host.textContent?.match(/Studio Mac/g)).toEqual(["Studio Mac"])
})

test.each([
  { draft: "Keep going", sends: 1 },
  { draft: "", sends: 0 },
])("Enter sends $sends follow-ups for draft '$draft'", async ({ draft, sends }) => {
  const { host, onSend } = await mountComposer({ draft })
  const textarea = host.querySelector("textarea")
  if (!textarea) throw new Error("Follow-up textarea did not mount")
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  })
  expect(onSend).toHaveBeenCalledTimes(sends)
})

function desktop(id: string, name: string): PickerComputer {
  return {
    id, name, kind: "desktop", provider: "openwork_desktop", platform: "darwin", host: null,
    online: true, lastActiveAt: null, lastInteractedAt: null, selectable: true, unavailableReason: null,
  }
}

const studio = desktop("studio", "Studio Mac")
const travel = desktop("travel", "Travel MacBook")
const localServer = "http://127.0.0.1:1337"

function FollowUpWithControl() {
  const computerControl = useRemoteFollowUpComputerControl(composerProps.computer)
  return <RemoteFollowUpComposer {...composerProps} computerControl={computerControl} />
}

async function mountWithControl(computers: PickerComputer[], baseUrl = localServer) {
  const state: SessionComputerState = { status: "enabled", computers, selectedId: travel.id, lockedReason: null }
  const client = {
    ...createOpenworkServerClient({ baseUrl }),
    getSessionComputers: mock(async () => state),
    setSessionComputer: mock(async () => ({ ...state, selected: true, message: "Computer selected." })),
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  notifyManager.setScheduler(queueMicrotask)
  try {
    const host = await mount(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider client={null} openworkServerClient={client} workspaceId="workspace" selectedWorkspaceRoot="/workspace">
          <FollowUpWithControl />
        </WorkspaceProvider>
      </QueryClientProvider>,
    )
    return { host, client }
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0))
  }
}

test.each([
  { computers: [studio, travel], selected: studio.id },
  { computers: [travel], selected: "" },
  { computers: [studio, travel, desktop("studio-2", "Studio Mac")], selected: "" },
])("shows the pinned computer, never the session default (matching id '$selected')", async ({ computers, selected }) => {
  const { host, client } = await mountWithControl(computers)
  const trigger = host.querySelector<HTMLButtonElement>(`${computerSelector} [data-testid="composer-computer-picker"]`)
  if (!trigger) throw new Error("Computer picker did not mount")
  expect(trigger.textContent).toBe("Studio Mac")
  expect(trigger.dataset.computerSelected).toBe(selected)
  expect(client.getSessionComputers).toHaveBeenCalledWith("workspace", null)
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
    trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
    trigger.click()
  })
  expect(document.querySelector('[role="menu"] [role="status"]')?.textContent).toBe(
    "This task already runs on Studio Mac. Start a new chat to use another computer.",
  )
  const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="composer-computer-option"]')]
  expect(rows).toHaveLength(computers.length)
  for (const row of rows) {
    expect(row.getAttribute("aria-disabled") === "true").toBe(row.dataset.computerId !== selected)
  }
  await act(async () => { rows.find((row) => row.dataset.computerId === travel.id)?.click() })
  expect(client.setSessionComputer).not.toHaveBeenCalled()
})

test.each([
  { enabled: false, baseUrl: localServer },
  { enabled: true, baseUrl: "https://server.example" },
])("keeps the plain label without an enabled local picker ($enabled, $baseUrl)", async ({ enabled, baseUrl }) => {
  featureEnabled = enabled
  try {
    const { host, client } = await mountWithControl([studio, travel], baseUrl)
    const label = host.querySelector(computerSelector)
    expect(label?.tagName).toBe("SPAN")
    expect(label?.textContent).toBe("Studio Mac")
    expect(client.getSessionComputers).not.toHaveBeenCalled()
  } finally {
    featureEnabled = true
  }
})
