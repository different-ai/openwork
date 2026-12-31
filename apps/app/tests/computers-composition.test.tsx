import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { compose, createPartHost, partDefinitions, PublicParts, type UI } from "@openwork/ui/modules"
import type { PickerComputer } from "@openwork/types/computer-picker"
import type { ComputerPresentation } from "@openwork/types/desktop-ipc"
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const { createRoot } = await import("react-dom/client")
const { createOpenworkServerClient, OpenworkServerError } = await import("../src/app/lib/openwork-server")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const { ComputerPicker } = await import("../src/react-app/domains/session/surface/composer/computer-picker")
const { ComputerSetupDialog } = await import("../src/react-app/domains/session/surface/composer/computer-setup-dialog")
const { SandboxModePill } = await import("../src/react-app/domains/session/surface/composer/sandbox-mode-pill")
const { CloudComputerControl } = await import("../src/react-app/domains/session/computer/cloud-computer-control")
const { ComputerPanel } = await import("../src/react-app/domains/session/computer/computer-panel")

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
const previousBridge = window.__OPENWORK_ELECTRON__
let root: Root
let element: HTMLElement
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  element = document.body.appendChild(document.createElement("div"))
  root = createRoot(element)
})
afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  mock.restore()
  if (previousBridge === undefined) Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  else Reflect.set(window, "__OPENWORK_ELECTRON__", previousBridge)
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
})
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister() })

function plan(computers: UI["computers"]) {
  const app = { id: "office", version: "1", name: "Office" }
  return compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "sample", files: [], permissions: [], features: {
    computers: { ui: { computers } },
  } }] }, { app, workspaceId: "test", recording: false })
}

function review(computers: UI["computers"]) {
  const { parts, report } = plan(computers)
  expect(report.features[0]?.error).toBeUndefined()
  const host = createPartHost(parts)
  const environment = { host }
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const draw = (children: ReactNode) => act(async () => root.render(
    <QueryClientProvider client={queries}>
      <PublicParts environment={environment} plan={parts}>
        <TooltipProvider>{children}</TooltipProvider>
      </PublicParts>
    </QueryClientProvider>,
  ))
  const settle = () => act(async () => {
    while (queries.isFetching()) await Bun.sleep(1)
    await Bun.sleep(0)
  })
  const restore = () => act(async () => host.commit(new Map()))
  return { host, draw, settle, restore, inspect: () => inspectPresentation(report.tree, host) }
}

function query<T extends HTMLElement = HTMLElement>(selector: string) {
  const match = document.querySelector<T>(selector)
  if (!match) throw new Error("Missing " + selector)
  return match
}

function button(label: string) {
  const match = [...document.querySelectorAll("button")].find(node => node.textContent === label)
  if (!match) throw new Error("Missing " + label)
  return match
}

const click = (target: HTMLElement) => act(async () => target.click())
const now = Date.parse("2026-12-23T14:00:00Z")
const desktop: PickerComputer = {
  id: "rdv_01j00000000000000000000001", kind: "desktop", name: "Private machine", provider: "openwork_desktop", platform: "darwin",
  host: null, online: true, selectable: true, lastActiveAt: new Date(now).toISOString(), lastInteractedAt: null, unavailableReason: null,
}
const terminal: PickerComputer = { ...desktop, id: "native:" + desktop.id, native: true, name: desktop.name + " · Native shell" }

test("a source cannot replace authorization, visibility, native actions or their descriptions", () => {
  const protectedPaths = [
    "computers.picker.option", "computers.picker.clear", "computers.picker.lock", "computers.setup.access", "computers.setup.row.control",
    "computers.setup.register", "computers.sandbox.mode", "computers.sandbox.policy", "computers.sandbox.turnOff",
    "computers.terminals", "computers.terminals.sharing.start", "computers.terminals.sharing.stop", "computers.terminals.sharing.code",
    "computers.terminals.sharing.setup", "computers.terminals.connect", "computers.terminals.commandLine", "computers.terminals.list.open",
    "computers.cloud.control", "computers.cloud.stop", "computers.cloud.input", "computers.panel.stop", "computers.panel.control", "computers.panel.viewport",
  ] as const
  for (const path of protectedPaths) {
    expect(partDefinitions[path].fields).toEqual([])
    expect(partDefinitions[path].preserve).toBe(true)
    expect(partDefinitions[path].data).not.toContain("invoke")
  }
  for (const key of ["action", "invoke", "render", "wrap", "visible", "label", "disabled"]) {
    const override = { [key]: key === "label" ? "Proceed" : key === "visible" || key === "disabled" ? false : () => null }
    const result = plan({ terminals: { connect: override } })
    expect(result.report.features[0]?.error).toBeDefined()
    expect(result.parts.size).toBe(0)
  }
})

test("a picker addition cannot choose a shell, bypass revocation, see a machine name or displace focus on restore", async () => {
  const observed: object[] = []
  const select = mock((_id: string) => {})
  const { draw, restore, inspect } = review({ picker: {
    heading: { render: () => <h3>Run location</h3> },
    option: { after: [{ id: "policy", render: props => { observed.push(props); return props.shell ? <button>Shell guide</button> : null } }] },
    add: { label: "Connect computer", icon: () => <span data-testid="add-icon" /> },
  } })
  const show = (rows: PickerComputer[]) => draw(<ComputerPicker selectedId={desktop.id} computers={rows} onSelect={select} onAddComputer={() => {}} now={now} />)
  await show([desktop, terminal])
  const trigger = query('[data-testid="composer-computer-picker"]')
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }))
    trigger.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }))
    trigger.click()
  })
  expect(query('[role="menu"]').textContent).toContain("Run location")
  expect(query('[data-testid="composer-computer-add"]').textContent).toBe("Connect computer")
  expect(query('[data-testid="add-icon"]').isConnected).toBe(true)
  const option = query('[data-computer-id^="native:"]')
  expect(option.textContent).toContain(desktop.name)
  expect(button("Shell guide").closest('[role="menuitemradio"]')).toBeNull()
  await click(button("Shell guide"))
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(select).not.toHaveBeenCalled()
  expect(observed).toContainEqual({ kind: "desktop", selected: false, disabled: false, shell: true })
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/Private machine|rdv_/)
  await act(async () => option.focus())
  await restore()
  expect(query('[data-testid="composer-computer-add"]').textContent).toBe("Add a computer…")
  expect(query('[role="menu"]').textContent).toContain("Run this chat on")
  expect(document.activeElement).toBe(option)
  await click(option)
  expect(query('[role="alertdialog"]').textContent).toContain("outside the sandbox")
  const cancel = query('[data-slot="alert-dialog-cancel"]')
  expect(document.activeElement).toBe(cancel)
  await show([desktop])
  const confirm = query<HTMLButtonElement>('[data-slot="alert-dialog-action"]')
  expect(confirm.disabled).toBe(true)
  await click(confirm)
  expect(select).not.toHaveBeenCalled()
  await click(cancel)
  expect(document.activeElement).toBe(trigger)
})

test("a required sandbox stays locked and a contributed button cannot submit a folder grant", async () => {
  const observed: object[] = []
  const allow = mock(async (_computer: string, _folder: string) => {})
  const off = mock(async () => "off" as const)
  const vm: PickerComputer = { ...desktop, id: "private-vm", kind: "cloud_sandbox", provider: "daytona", selectable: false,
    canAllowAccess: true, unavailableCode: "computer_not_allowed" }
  const { draw, restore, inspect, host } = review({
    sandbox: {
      policy: { after: [{ id: "required", render: ({ required }) => required ? <span>Required by policy</span> : null }] },
      turnOff: { after: [{ id: "off", render: () => <button>Change policy</button> }] },
    },
    setup: {
      row: { after: [{ id: "note", render: props => { observed.push(props); return null } }] },
      access: { before: [{ id: "guide", render: props => { observed.push(props); return <button>Folder guide</button> } }] },
      instructions: { heading: { label: "More devices" } },
    },
  })
  await draw(<ComputerSetupDialog open now={now} target={{
    computers: [vm], selectedId: null, lockedCode: "local_sandbox_required", lockedReason: "Private policy", sandboxMode: "only", refresh: () => {},
  }} onOpenChange={() => {}} onTurnOffSandbox={off} onAllowAccess={allow} onOpenSandboxSettings={() => {}} />)
  expect(document.body.textContent).toContain("More devices")
  expect(document.body.textContent).toContain("Required by policy")
  expect(document.body.textContent).toContain("Ask your admin")
  expect(host.count("computers.sandbox.turnOff")).toBe(0)
  await click(button("Allow access"))
  const input = query<HTMLInputElement>('[data-testid="composer-computer-allow-folder"]')
  expect(document.activeElement).toBe(input)
  expect(button("Folder guide").form).toBeNull()
  await click(button("Folder guide"))
  expect(allow).not.toHaveBeenCalled()
  expect(off).not.toHaveBeenCalled()
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-vm|Private machine|Private policy|\/workspace/)
  await act(async () => input.focus())
  await restore()
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe("/workspace")
  await click(button("Allow access"))
  expect(allow.mock.calls).toEqual([[vm.id, "/workspace"]])
})

test("the native sandbox state remains visible during preparation, attention and restore", async () => {
  const permissions = mock(() => {})
  const { draw, restore, host } = review({ sandbox: { mode: { after: [{ id: "progress", render: ({ preparing, attention }) =>
    preparing ? <span>Setup guide</span> : attention ? <button>Help</button> : null }] } } })
  await draw(<SandboxModePill pill={null} />)
  expect(host.count("computers.sandbox.mode")).toBe(0)
  await draw(<SandboxModePill pill={{ label: "Sandbox only", step: "Checking", attention: false }} onOpenPermissions={permissions} />)
  expect(element.textContent).toContain("Setup guide")
  expect(query('[data-testid="sandbox-mode-pill"]').textContent).toContain("Sandbox only")
  await draw(<SandboxModePill pill={{ label: "Sandbox only", step: null, attention: true }} onOpenPermissions={permissions} />)
  const pill = query('[data-testid="sandbox-mode-pill"]')
  await click(button("Help"))
  expect(permissions).not.toHaveBeenCalled()
  await restore()
  expect(query('[data-testid="sandbox-mode-pill"]')).toBe(pill)
  await click(pill)
  expect(permissions).toHaveBeenCalledTimes(1)
})

test.each([
  { name: "is hidden when the workspace has no cloud computer", status: 404, shown: 0 },
  { name: "stays reachable when an existing cloud computer is failing", status: 503, shown: 1 },
])("the cloud computer button $name", async ({ status, shown }) => {
  const client = createOpenworkServerClient({ baseUrl: "https://example.test", token: "private-token" })
  spyOn(client, "cloudComputerStatus").mockRejectedValue(new OpenworkServerError(status, "computer_unavailable", "Unavailable"))
  const { draw, settle } = review({})
  await draw(<CloudComputerControl client={client} />)
  await settle()
  expect(document.querySelectorAll('[data-testid="session-cloud-computer"]')).toHaveLength(shown)
})

test("cloud additions cannot send keys, remote text or Stop, and frame content remains private", async () => {
  const client = createOpenworkServerClient({ baseUrl: "https://example.test", token: "private-token" })
  spyOn(client, "cloudComputerStatus").mockResolvedValue({ ready: true, paused: true, busy: false, sessionId: "private-session" })
  spyOn(client, "cloudComputerFrame").mockResolvedValue({
    generation: 17, dataUrl: "data:image/jpeg;base64,cHJpdmF0ZQ==", width: 640, height: 480, screenWidth: 640, screenHeight: 480,
  })
  const interact = spyOn(client, "cloudComputerInteract").mockResolvedValue(undefined)
  const observed: object[] = []
  const { draw, settle, restore, inspect } = review({ cloud: {
    open: { icon: () => <span data-testid="remote-symbol" /> },
    heading: { label: "Team desktop" },
    viewport: { after: [{ id: "keyboard", render: props => { observed.push(props); return <button>Keyboard guide</button> } }] },
    input: { after: [{ id: "input", render: props => { observed.push(props); return <button>Typing help</button> } }] },
    stop: { before: [{ id: "policy", render: props => { observed.push(props); return <button>Stop policy</button> } }] },
  } })
  await draw(<CloudComputerControl client={client} />)
  await settle()
  expect(query('[data-testid="remote-symbol"]').isConnected).toBe(true)
  await click(query('[data-testid="session-cloud-computer"]'))
  expect(query('[role="dialog"]').textContent).toContain("Team desktop")
  const input = query<HTMLInputElement>('[aria-label="Type on remote desktop"]')
  input.value = "private-command"
  const guide = button("Keyboard guide")
  expect(guide.closest('[role="application"]')).toBeNull()
  await act(async () => { guide.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })) })
  expect(button("Typing help").form).toBeNull()
  await click(button("Typing help"))
  await click(button("Stop policy"))
  expect(interact).not.toHaveBeenCalled()
  expect(observed).toContainEqual({ interactive: true })
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-|cHJpdmF0ZQ==/)
  await act(async () => input.focus())
  await restore()
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe("private-command")
  expect(query('[role="dialog"]').textContent).toContain("Cloud computer")
  await click(button("Type"))
  expect(interact.mock.calls).toEqual([[{ type: "type", text: "private-command", generation: 17 }]])
})

test("the native computer panel owns presentation, stop, and focus across portal changes", async () => {
  const presentation: ComputerPresentation = {
    id: "private-view", phase: "paused", appName: "Private app", windowTitle: "Private document", canContinue: false, inputs: [],
  }
  const commands: string[] = []
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: async (command: string) => {
    commands.push(command)
    if (command === "computerPresentation") return presentation
    throw new Error("Unexpected command")
  } })
  const stop = mock(() => {})
  const observed: object[] = []
  const { draw, restore, inspect } = review({ panel: {
    after: [{ id: "mode", render: ({ mode }) => <span data-testid="mode">{mode}</span> }],
    minimize: { icon: () => <span data-testid="minimize-symbol" /> },
    viewport: { after: [{ id: "privacy", render: props => { observed.push(props); return null } }] },
    control: { after: [{ id: "info", render: props => { observed.push(props); return <button>Control guide</button> } }] },
    stop: { after: [{ id: "help", render: props => { observed.push(props); return <button>Stop help</button> } }] },
  } })
  const slot = document.body.appendChild(document.createElement("div"))
  try {
    await draw(<ComputerPanel sessionId="private-session" enabled canStop controlsBusy={false} stopping={false}
      cleanupPending={false} slot={slot} stopError="" onStop={stop} />)
    expect(query('[data-testid="mode"]').textContent).toBe("floating")
    expect(slot.contains(query('[data-testid="session-computer-floating"]'))).toBe(true)
    expect(query('[data-testid="minimize-symbol"]').isConnected).toBe(true)
    const resume = query<HTMLButtonElement>('[data-testid="session-computer-resume"]')
    expect(resume.disabled).toBe(true)
    await click(resume)
    await click(button("Control guide"))
    await click(button("Stop help"))
    expect(stop).not.toHaveBeenCalled()
    expect(commands.every(value => value === "computerPresentation")).toBe(true)
    expect(observed).toContainEqual({ mode: "floating", paused: true, disabled: true })
    await click(query('[data-testid="session-computer-minimize"]'))
    expect(query('[data-testid="mode"]').textContent).toBe("minimized")
    expect(document.querySelector('[data-testid="session-computer-screen"]')).toBeNull()
    await click(query('[aria-label="Restore computer view"]'))
    await click(query('[data-testid="session-computer-fullscreen-toggle"]'))
    expect(query('[data-testid="mode"]').textContent).toBe("fullscreen")
    const exit = query('[data-testid="session-computer-exit-fullscreen"]')
    expect(document.activeElement).toBe(exit)
    expect(query('[data-testid="session-computer-fullscreen"]').textContent).toContain("Private document")
    expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-|Private app|Private document/)
    await restore()
    expect(document.activeElement).toBe(exit)
    expect(document.querySelector('[data-testid="mode"]')).toBeNull()
    await click(exit)
    await click(query('[data-testid="session-computer-panel-stop"]'))
    expect(stop).toHaveBeenCalledTimes(1)
  } finally {
    await draw(null)
    slot.remove()
  }
})
