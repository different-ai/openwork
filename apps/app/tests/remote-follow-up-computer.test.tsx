import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { SessionComputerState } from "@openwork/types/computer-picker"
import type { ReactElement } from "react"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })

let featureEnabled = true
const featureHooks = await import("../src/react-app/domains/session/status/use-desktop-feature")
const featureSpy = spyOn(featureHooks, "useDesktopFeature").mockImplementation(key => key === "computers" && featureEnabled)
afterAll(() => featureSpy.mockRestore())

const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server")
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider")
const { RemoteFollowUpComposer } = await import("../src/react-app/domains/session/remote-threads/remote-follow-up-composer")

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
const explanation = "This task already runs on Studio Mac. Start a new chat to use another computer."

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
  return { host, onSend }
}

test("shows only the plain computer label, not a picker or menu", async () => {
  const { host } = await mountComposer()
  const labels = host.querySelectorAll(computerSelector)
  expect(labels).toHaveLength(1)
  expect(labels[0]?.tagName).toBe("SPAN")
  expect(labels[0]?.textContent).toBe("Studio Mac")
  expect(host.querySelector('[data-testid="composer-computer-picker"]')).toBeNull()
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

test("explains the pinned computer without adding a tab stop or opening a tooltip", async () => {
  const { host } = await mountComposer()
  const label = host.querySelector<HTMLElement>(computerSelector)
  if (!label) throw new Error("Computer label did not mount")
  expect(label.hasAttribute("tabindex")).toBe(false)
  expect(label.tabIndex).toBe(-1)
  expect(label.title).toBe(explanation)
  expect(label.nextElementSibling?.classList.contains("sr-only")).toBe(true)
  expect(label.nextElementSibling?.textContent).toBe(explanation)
  await act(async () => { label.focus() })
  expect(document.querySelector('[role="tooltip"], [data-slot="tooltip-trigger"], [data-slot="tooltip-content"]')).toBeNull()
})

test.each([
  { draft: "Keep going", sends: 1 },
  { draft: "", sends: 0 },
  { draft: "   ", sends: 0 },
])("Enter sends $sends follow-ups for draft '$draft'", async ({ draft, sends }) => {
  const { host, onSend } = await mountComposer({ draft })
  const textarea = host.querySelector("textarea")
  if (!textarea) throw new Error("Follow-up textarea did not mount")
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  })
  expect(onSend).toHaveBeenCalledTimes(sends)
})

const localServer = "http://127.0.0.1:1337"
const remoteServer = "https://server.example"

test.each([
  { enabled: true, baseUrl: localServer },
  { enabled: false, baseUrl: localServer },
  { enabled: true, baseUrl: remoteServer },
  { enabled: false, baseUrl: remoteServer },
])("does not request the computer list ($enabled, $baseUrl)", async ({ enabled, baseUrl }) => {
  featureEnabled = enabled
  const state: SessionComputerState = { status: "enabled", computers: [], selectedId: null, lockedReason: null }
  const client = {
    ...createOpenworkServerClient({ baseUrl }),
    getSessionComputers: mock(async () => state),
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  try {
    const host = await mount(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider client={null} openworkServerClient={client} workspaceId="workspace" selectedWorkspaceRoot="/workspace">
          <RemoteFollowUpComposer {...composerProps} />
        </WorkspaceProvider>
      </QueryClientProvider>,
    )
    expect(host.querySelector(computerSelector)?.textContent).toBe("Studio Mac")
    expect(client.getSessionComputers).not.toHaveBeenCalled()
  } finally {
    featureEnabled = true
  }
})
