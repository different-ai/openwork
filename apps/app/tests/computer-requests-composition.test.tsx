import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router"
import { compose, createPartHost, partDefinitions, PublicParts, type UI } from "@openwork/ui/modules"
import type { ComputerRequest, PrivateValueChatState } from "@openwork/types/desktop-ipc"
import type { OpenworkSandboxSettingsResponse, OpenworkSandboxStatusResponse } from "../src/app/lib/openwork-server"
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const { ComputerRequestPanel } = await import("../src/react-app/domains/session/computer/computer-request-panel")
const { clearPrivateInput } = await import("../src/react-app/domains/session/computer/computer-store")
const { PrivateValueKeysPill } = await import("../src/react-app/domains/session/computer/private-value-keys-pill")
const { SandboxPanel } = await import("../src/react-app/domains/settings/panels/sandbox-panel")
const { sandboxSettingsQuery, sandboxStatusQueryKey } = await import("../src/react-app/infra/use-sandbox")

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
const previousBridge = window.__OPENWORK_ELECTRON__
let root: Root
let container: HTMLElement
let cache: InstanceType<typeof QueryClient>
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  container = document.body.appendChild(document.createElement("div"))
  root = createRoot(container)
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  cache.clear()
  container.remove()
  mock.restore()
  if (previousBridge === undefined) Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  else Reflect.set(window, "__OPENWORK_ELECTRON__", previousBridge)
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
})
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister() })

function plan(ui: UI) {
  const app = { id: "office", version: "1", name: "Office" }
  return compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "sample", files: [], permissions: [], features: {
    devices: { ui },
  } }] }, { app, workspaceId: "test", recording: false })
}

function review(ui: UI) {
  const { parts, report } = plan(ui)
  expect(report.features[0]?.error).toBeUndefined()
  const host = createPartHost(parts)
  const environment = { host }
  const draw = (children: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment} plan={parts}>
      <QueryClientProvider client={cache}>
        <MemoryRouter><TooltipProvider>{children}</TooltipProvider></MemoryRouter>
      </QueryClientProvider>
    </PublicParts>,
  ))
  const restore = () => act(async () => host.commit(new Map()))
  const apply = () => act(async () => host.commit(parts))
  return { host, draw, restore, apply, inspect: () => inspectPresentation(report.tree, host) }
}

function query<T extends HTMLElement = HTMLElement>(selector: string) {
  const match = document.querySelector<T>(selector)
  if (!match) throw new Error("Missing " + selector)
  return match
}
const byId = (id: string) => query('[data-testid="' + id + '"]')
const click = (target: HTMLElement) => act(async () => target.click())
const press = (target: HTMLElement, key: string) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
})
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10))
const settle = () => act(tick)
const request = { id: "private-request", computer: "private-machine", placement: "remote" } as const
const panel = (value: ComputerRequest) => <ComputerRequestPanel sessionId="private-session" request={value} />
function capture() {
  const calls: unknown[] = []
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    invokeDesktop: async (command: string, input: unknown) => { calls.push([command, input]) },
  })
  return calls
}

test("review rejects overrides of a consent, authorization or revocation decision", () => {
  for (const path of [
    "computers.request.script", "computers.request.files", "computers.request.credential",
    "computers.request.savedSecret", "computers.request.privateInputs", "computers.privateInputs", "computers.privateInputs.keys.stop",
    "computers.privateInputs.handsOff", "computers.privateInputs.activity.response", "computers.sandbox.exit",
    "computers.cloud.selection", "settings.permissions.sandbox.preference", "settings.permissions.sandbox.retry",
    "settings.permissions.sandbox.failure", "settings.permissions.sandbox.folder",
  ] as const) {
    expect(partDefinitions[path].preserve).toBe(true)
    expect(partDefinitions[path].fields).toEqual([])
    expect(partDefinitions[path].data).not.toContain("invoke")
  }
  for (const key of ["render", "wrap", "visible", "action", "invoke", "label", "disabled"]) {
    const override = { [key]: key === "label" ? "Continue" : key === "visible" || key === "disabled" ? false : () => null }
    const { parts, report } = plan({ computers: { request: { privateInputs: override } } })
    expect(report.features[0]?.error).toBeDefined()
    expect(parts.size).toBe(0)
  }
})

test("setup can change its heading and link independently without replacing navigation or focus", async () => {
  const { draw, restore, apply, inspect } = review({ computers: { request: { setup: {
    heading: { render: ({ remote, native }) => remote ? <h3>Connect a remote device</h3> : native },
    settings: { label: "Review settings" },
  } } } })
  await draw(panel({ ...request, reason: "setup", detail: "private-detail", purpose: "private-purpose" }))
  const button = byId("session-computer-request-setup")
  expect(query("h3").textContent).toBe("Connect a remote device")
  expect(button.textContent).toBe("Review settings")
  expect(container.textContent).toContain("private-detail")
  expect(JSON.stringify(inspect())).not.toContain("private-")
  await act(async () => button.focus())
  await restore()
  expect(document.activeElement).toBe(button)
  expect(button.textContent).toBe("Set up")
  expect(container.textContent).toContain("Set up computer use")
  await apply()
  await draw(panel({ ...request, reason: "setup", placement: "local" }))
  expect(button.textContent).toBe("Review settings")
  expect(container.textContent).toContain("Set up computer use")
})

test("scripts, files and credential decisions keep native warnings and cannot replay a discarded request", async () => {
  const calls = capture()
  const observed: object[] = []
  function Help(props: object) { observed.push(props); return <button data-testid="guide">Policy</button> }
  const note = { after: [{ id: "policy", render: Help }] }
  const { draw, inspect, restore } = review({ computers: { request: { script: note, files: note, credential: note, savedSecret: note } } })
  await draw(panel({ ...request, reason: "script", script: { app: "jxa", code: "private-script\u200b" } }))
  expect(byId("session-computer-script-hidden").textContent).toContain("hidden character")
  expect(byId("guide").closest('[data-testid="session-computer-request"]')).toBeNull()
  await click(byId("guide"))
  const run = byId("session-computer-script-run")
  await draw(panel({ ...request, id: "private-other", reason: "script", script: { app: "jxa", code: "private-other" } }))
  expect(run.isConnected).toBe(false)
  await click(run)
  await draw(panel({ ...request, reason: "files", standing: false, files: { app: "private-app", names: ["/private-path"] } }))
  expect(observed.at(-1)).toEqual({ operation: "share" })
  expect(document.querySelector('[data-testid="session-computer-files-always"]')).toBeNull()
  await draw(panel({ ...request, reason: "credential", credential: { site: "https://private-site.test" } }))
  expect(byId("session-computer-credential-site").textContent).toBe("private-site.test")
  await draw(panel({ ...request, reason: "credential", credential: { secret: { kind: "password", label: "private-name", field: "password" } } }))
  expect(document.querySelector('[data-testid="session-computer-credential-allow"]')).toBeNull()
  expect(JSON.stringify([observed, inspect()])).not.toContain("private-")
  expect(calls).toEqual([])
  await restore()
  await click(byId("session-computer-credential-dismiss"))
  expect(calls).toEqual([["computerAnswerRequest", { sessionId: "private-session", id: request.id, answer: "dismiss" }]])
})

test("private-input additions stay outside Enter and Escape, restore preserves the draft and a clear destroys stale authority", async () => {
  const calls = capture()
  const observed: object[] = []
  const { draw, restore, apply, inspect } = review({ computers: { request: { privateInputs: { before: [{
    id: "hint", render: props => { observed.push(props); return <span tabIndex={0} data-testid="hint">Policy</span> },
  }] } } } })
  await draw(panel({ ...request, reason: "credential", credential: {
    site: "https://private-site.test", fills: [{ ask: "private-name", field: "password" }],
    decision: {
      title: { secrets: ["private-name"], action: "fill", place: "private-site.test" },
      state: "private-state", trace: [], changedBy: "private-owner", suggested: "once",
      offers: [{ scope: "once", label: "Allow once", covers: "private-scope", available: true }],
    },
  } }))
  const field = query<HTMLInputElement>('[data-testid="session-computer-credential-paste"]')
  const allow = query<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]')
  expect(allow.disabled).toBe(true)
  await act(async () => {
    field.focus()
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, "private-draft")
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(allow.disabled).toBe(false)
  await restore()
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe("private-draft")
  await apply()
  await press(byId("hint"), "Escape")
  await press(byId("hint"), "Enter")
  expect(byId("hint").closest('[data-testid="session-computer-request"]')).toBeNull()
  expect(observed.every(p => Object.keys(p).length === 0)).toBe(true)
  expect(JSON.stringify(inspect())).not.toContain("private-")
  await act(async () => clearPrivateInput("private-session"))
  expect(field.isConnected).toBe(false)
  expect(query<HTMLInputElement>('[data-testid="session-computer-credential-paste"]').value).toBe("")
  await click(allow)
  expect(calls).toHaveLength(0)
  await press(byId("session-computer-request"), "Escape")
  expect(calls).toEqual([["computerAnswerRequest", { sessionId: "private-session", id: request.id, answer: "dismiss" }]])
})

test("private key controls reflect the current grant and a locked policy survives restore", async () => {
  const observed: object[] = []
  const writes: unknown[][] = []
  const state: PrivateValueChatState = {
    enabled: true,
    handsOff: { on: true, available: false, lockedReason: "private-policy" },
    keys: [{ id: "private-key", secret: "private-name", scope: "chat", place: "private-place", by: "private-owner", uses: 2, stoppable: true }],
    receipts: [{
      id: "private-receipt", state: "blocked", action: "fill", offer: "request_access", decided: "private-decision",
      sessionId: "private-session", at: 1000, secrets: ["private-secret"], place: "private-place", by: { layer: "member", name: "private-owner" },
      automatic: false, done: null,
    }],
  }
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    invokeDesktop: async (command: string, ...args: unknown[]) => {
      if (command === "computerPrivateValueChat") return state
      writes.push([command, ...args])
      return { ok: true }
    },
  })
  const { draw, restore, inspect, host } = review({ computers: { privateInputs: {
    after: [{ id: "privacy", render: props => { observed.push(props); return <button data-testid="privacy-guide">Privacy</button> } }],
    keys: { stop: { after: [{ id: "about", render: props => { observed.push(props); return <button data-testid="stop-guide">About</button> } }] } },
    handsOff: { after: [{ id: "policy", render: props => { observed.push(props); return props.disabled && <span>Policy guide</span> } }] },
    activity: {
      heading: { label: "Access history" },
      response: { before: [{ id: "info", render: props => { observed.push(props); return <button data-testid="response-guide">Help</button> } }] },
    },
  } } })
  await draw(<PrivateValueKeysPill sessionId="private-session" />)
  await settle()
  await click(byId("privacy-guide"))
  expect(document.querySelector('[data-testid="session-private-value-keys"]')).toBeNull()
  await click(byId("session-private-value-pill"))
  const stop = byId("session-private-value-key-stop")
  const toggle = byId("session-private-value-hands-off")
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  expect(byId("session-private-value-hands-off-lock").textContent).toBe("private-policy")
  expect(byId("session-private-value-keys").textContent).toContain("Policy guide")
  expect(byId("session-private-value-keys").textContent).toContain("Access history")
  await click(toggle)
  await click(byId("stop-guide"))
  await click(byId("response-guide"))
  expect(JSON.stringify([inspect(), observed])).not.toContain("private-")
  expect(observed).toContainEqual({ disabled: true })
  await act(async () => {
    cache.setQueryData(["private-value-chat", "private-session", 0], { ...state, keys: state.keys.map(key => ({ ...key, stoppable: false })) })
  })
  await settle()
  expect(host.count("computers.privateInputs.keys.stop")).toBe(0)
  expect(stop.isConnected).toBe(false)
  await click(stop)
  await restore()
  expect(byId("session-private-value-keys").textContent).toContain("Recent activity")
  await click(toggle)
  expect(writes).toHaveLength(0)
  await click(byId("session-private-value-receipt-action"))
  expect(writes).toEqual([["computerPrivateValueReceiptAction", "private-session", "private-receipt", "request_access"]])
})

const settings: OpenworkSandboxSettingsResponse = {
  useSandbox: true, forceSandbox: false, effectiveUseSandbox: true, effectiveForceSandbox: false,
  managedUse: false, managedForce: false, pending: false, verification: "verified",
  allowHostExecution: true, effectiveAllowHostExecution: true, managed: false,
}
const status: OpenworkSandboxStatusResponse = {
  mode: "use", state: "ready", steps: [], imageBytes: null, imageSource: "bundled", estimatedRemainingMs: null,
  startedAt: null, readyAt: null, lastPrepareMs: null, folders: [{ path: "/private-directory", kind: "workspace", access: "rw" }], error: null,
}

function connection() {
  const client = createOpenworkServerClient({ baseUrl: "https://private-origin.test", token: "private-token" })
  const workspaceId = "private-workspace"
  spyOn(client, "getSandboxSettings").mockResolvedValue(settings)
  spyOn(client, "getSandboxStatus").mockResolvedValue(status)
  spyOn(client, "getSandboxSupport").mockResolvedValue({ state: "unchecked", message: null, action: null, canTurnOn: false })
  spyOn(client, "getSandboxConnectors").mockResolvedValue({ access: "off", connectors: [] })
  const save = spyOn(client, "setSandboxSettings").mockResolvedValue(settings)
  const retry = spyOn(client, "prepareSandbox").mockResolvedValue(status)
  const view = <SandboxPanel client={client} computerClient={client} cloudChats={false} workspaceId={workspaceId} workspaceState="connected" onUpdated={() => {}} />
  const statusKey = sandboxStatusQueryKey({ client, workspaceId })
  const settingsKey = sandboxSettingsQuery({ client, workspaceId }).queryKey
  return { view, save, retry, statusKey, settingsKey }
}

test("managed sandbox restrictions win over a stale click, and folder additions never see paths", async () => {
  const { view, save, settingsKey } = connection()
  const observed: object[] = []
  const { draw, restore, inspect, host } = review({ settings: { permissions: { sandbox: {
    heading: { render: () => <h3>Execution environment</h3> },
    preference: { after: [{ id: "guide", render: props => {
      observed.push(props)
      return props.setting === "use" ? <button data-testid="sandbox-guide">{props.disabled ? "Locked" : "Help"}</button> : null
    } }] },
    folder: { after: [{ id: "permissions", render: props => { observed.push(props); return props.writable && <span>Read and write</span> } }] },
  } } } })
  await draw(view)
  await settle()
  await settle()
  expect(query("h3").textContent).toBe("Execution environment")
  expect(host.count("settings.permissions.sandbox.preference")).toBe(2)
  expect(byId("sandbox-folder").textContent).toContain("/private-directory")
  expect(byId("sandbox-folder").textContent).toContain("Read and write")
  await click(byId("sandbox-guide"))
  const toggle = byId("sandbox-use-switch")
  expect(toggle.getAttribute("aria-checked")).toBe("true")
  await act(async () => {
    cache.setQueryData(settingsKey, { ...settings, managedForce: true, effectiveForceSandbox: true })
    toggle.click()
  })
  await settle()
  expect(byId("sandbox-guide").textContent).toBe("Locked")
  expect(observed).toContainEqual({ setting: "force", checked: true, note: "managed", disabled: true })
  expect(observed).toContainEqual({ workspace: true, writable: true })
  expect(JSON.stringify([inspect(), observed])).not.toContain("private-")
  expect(toggle.getAttribute("aria-describedby")?.split(" ")).toContain(byId("sandbox-use-managed").id)
  await restore()
  expect(query("h3").textContent).toBe("OpenWork Sandbox")
  expect(byId("sandbox-use-switch")).toBe(toggle)
  expect(byId("sandbox-folder").textContent).not.toContain("Read and write")
  await click(toggle)
  await click(byId("sandbox-force-switch"))
  expect(save).not.toHaveBeenCalled()
})

test("sandbox progress and recovery follow current status and leave retryability with the host", async () => {
  const { view, retry, statusKey } = connection()
  const observed: object[] = []
  const { draw, restore, inspect, host } = review({ settings: { permissions: { sandbox: {
    step: { after: [{ id: "step", render: props => props.state === "active" ? <span data-testid="active-step">{props.step}</span> : null }] },
    failure: { after: [{ id: "guide", render: props => { observed.push(props); return props.unsupported && <span>Compatibility guide</span> } }] },
    retry: { after: [{ id: "retry", render: props => { observed.push(props); return <button data-testid="retry-guide">Help</button> } }] },
  } } } })
  const update = async (next: OpenworkSandboxStatusResponse) => {
    await act(async () => { cache.setQueryData(statusKey, next); await tick() })
  }
  await draw(view)
  await settle()
  await settle()
  await update({ ...status, state: "preparing", steps: [{ id: "start", state: "active" }] })
  expect(byId("active-step").textContent).toBe("start")
  expect(host.count("settings.permissions.sandbox.step")).toBe(3)
  const failure: OpenworkSandboxStatusResponse = { ...status, state: "failed",
    error: { code: "start_failed", message: "private-message", action: "private-action", retryable: true } }
  await update(failure)
  const old = byId("sandbox-retry")
  await click(byId("retry-guide"))
  await update({ ...failure, state: "unsupported" })
  expect(old.isConnected).toBe(false)
  await click(old)
  expect(retry).not.toHaveBeenCalled()
  expect(container.textContent).toContain("Compatibility guide")
  expect(byId("sandbox-error").textContent).toContain("private-message")
  expect(JSON.stringify([observed, inspect()])).not.toContain("private-")
  await restore()
  await update(failure)
  await act(async () => { byId("sandbox-retry").click(); await tick() })
  expect(retry.mock.calls).toEqual([["private-workspace"]])
})

async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    trigger.click()
  })
}

test("a change in sandbox policy while the confirmation is open blocks the old action", async () => {
  const { ComputerHeaderProvider, SessionHeaderComputerSlot, SessionHeaderComputerPicker } = await import("../src/react-app/domains/session/surface/composer/session-computer-header")
  const { THIS_COMPUTER_ID } = await import("@openwork/types/computer-picker")
  const switchFromSandbox = mock(async () => "switched" as const)
  const machine = {
    id: "private-id", name: "private-machine", kind: "desktop", provider: "openwork_desktop", platform: "darwin", host: null,
    online: true, lastActiveAt: new Date().toISOString(), lastInteractedAt: null, selectable: true, unavailableReason: null,
  } as const
  const { draw, inspect, restore } = review({ computers: { sandbox: { exit: { after: [
    { id: "policy", render: ({ disabled }) => <span data-testid="sandbox-exit-note">{disabled ? "Locked" : "Review policy"}</span> },
  ] } } } })
  const show = (required: boolean) => draw(<>
    <SessionHeaderComputerSlot slot="main" />
    <ComputerHeaderProvider slot="main">
      <SessionHeaderComputerPicker target={{
        visible: true, computers: [machine, { ...machine, id: THIS_COMPUTER_ID, kind: "this_computer", name: "This computer" }],
        selectedId: THIS_COMPUTER_ID, loading: false, error: null, pending: false, sandboxMode: "tools",
        lockedReason: "private-reason", lockedCode: required ? "local_sandbox_required" : "local_sandbox",
        select: () => {}, refresh: () => {}, refreshAndSelect: async () => true, turnOffSandbox: async () => "off", switchFromSandbox,
      }} />
    </ComputerHeaderProvider>
  </>)
  await show(false)
  const trigger = byId("composer-computer-picker")
  await openMenu(trigger)
  await click(query('[data-testid="composer-computer-option"][data-computer-id="private-id"]'))
  const cancel = query('[data-slot="alert-dialog-cancel"]')
  const confirm = query('[data-slot="alert-dialog-action"]')
  expect(document.activeElement).toBe(cancel)
  expect(byId("sandbox-exit-note").textContent).toBe("Review policy")
  expect(JSON.stringify(inspect())).not.toContain("private-")
  await show(true)
  expect(byId("sandbox-exit-note").textContent).toBe("Locked")
  expect(confirm.getAttribute("aria-disabled")).toBe("true")
  await restore()
  await click(confirm)
  expect(switchFromSandbox).not.toHaveBeenCalled()
  await click(cancel)
  expect(document.activeElement).toBe(trigger)
})

test("cloud binding authorization stays with its session and a denied binding exposes no menu choice", async () => {
  const { CloudChatComputerMenu, useCloudChatBinding } = await import("../src/react-app/domains/session/remote-threads/cloud-chat-computer-picker")
  const { DenApiError } = await import("../src/app/lib/den")
  const binding = { computerId: null, revision: null, label: null, folder: null }
  const save = mock(async () => binding)
  const target = {
    org: "private-org", scope: "private-member", sessionId: "private-session",
    client: {
      listCloudChatComputers: async () => ({ computers: [{ id: "private-id", label: "private-device", folder: "/private-dir", online: true }] }),
      getCloudChatBinding: async () => { throw new DenApiError(403, "forbidden", "private-reason") },
      setCloudChatBinding: save,
    },
  }
  function Menu() {
    const binding = useCloudChatBinding(target)
    return <CloudChatComputerMenu {...target} binding={binding} busy={false} unreachable={false} />
  }
  const observed: object[] = []
  const { draw, restore, inspect } = review({ computers: { cloud: { selection: { after: [
    { id: "restricted", render: props => { observed.push(props); return props.locked && <button data-testid="restricted">Review policy</button> } },
  ] } } } })
  await draw(<Menu />)
  await settle()
  expect(observed).toContainEqual({ disabled: true, locked: true })
  expect(JSON.stringify([inspect(), observed])).not.toContain("private-")
  await click(byId("restricted"))
  await restore()
  await openMenu(query('[aria-label="Choose computer"]'))
  await settle()
  expect(document.body.textContent).toContain("Computer access is restricted")
  expect(document.body.textContent).not.toContain("private-device")
  expect(document.querySelector('[role="menuitemradio"]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

test("Enter in an addition cannot choose the host's suggested private credential scope", async () => {
  const calls = capture()
  const { draw } = review({ computers: { request: { privateInputs: { after: [
    { id: "help", render: () => <span tabIndex={0} data-testid="help">How long?</span> },
  ] } } } })
  await draw(panel({ ...request, reason: "credential", credential: {
    site: "https://private-site.test", fills: [{ field: "password", command: ["private-source"] }],
    decision: {
      title: { secrets: ["private-name"], action: "fill", place: "private-site.test" },
      state: "private-state", trace: [], changedBy: "private-owner", suggested: "chat",
      offers: [
        { scope: "once", label: "Allow once", covers: "private-scope", available: true },
        { scope: "chat", label: "Allow this chat", covers: "private-chat", available: false },
      ],
    },
  } }))
  await press(byId("help"), "Enter")
  expect(calls).toHaveLength(0)
  expect(document.querySelector('[data-testid="session-computer-credential-always"]')).toBeNull()
  await press(byId("session-computer-request"), "Enter")
  expect(calls).toEqual([["computerAnswerRequest", { sessionId: "private-session", id: request.id, answer: "allow" }]])
})

test("the sandbox retains its pending and verification warnings after a custom loading view", async () => {
  const { view, settingsKey } = connection()
  const { draw, restore, host } = review({ settings: { permissions: { sandbox: {
    loading: { render: () => <span data-testid="discovery">Checking environment</span> },
    pending: { after: [{ id: "mode", render: props => <span data-testid="pending-mode">{props.sandbox ? "Sandbox" : "Computer"}</span> }] },
    verification: { after: [{ id: "verify", render: props => props.unavailable && <span data-testid="check">Check connection</span> }] },
  } } } })
  await draw(<SandboxPanel client={null} computerClient={null} cloudChats={false} workspaceId={null} workspaceState="discovering" onUpdated={() => {}} />)
  expect(byId("discovery").isConnected).toBe(true)
  expect(host.count("settings.permissions.sandbox.preference")).toBe(0)
  await draw(view)
  await settle()
  await act(async () => {
    cache.setQueryData(settingsKey, { ...settings, verification: "unavailable", pending: true, effectiveForceSandbox: true })
    await tick()
  })
  expect(host.count("settings.permissions.sandbox.loading")).toBe(0)
  expect(byId("pending-mode").textContent).toBe("Sandbox")
  expect(byId("check").isConnected).toBe(true)
  const pending = byId("sandbox-pending")
  expect(pending.getAttribute("role")).toBe("status")
  await restore()
  expect(byId("sandbox-pending")).toBe(pending)
  expect(document.querySelector('[data-testid="check"]')).toBeNull()
})

test("a cloud selection conflict displays its native error once without retrying the saved revision", async () => {
  const { CloudChatComputerMenu, useCloudChatBinding } = await import("../src/react-app/domains/session/remote-threads/cloud-chat-computer-picker")
  const { DenApiError } = await import("../src/app/lib/den")
  const save = mock(async (_org: string, _session: string, _input: { computerId: string; revision: string }) => { throw new DenApiError(409, "binding_changed", "private-failure") })
  const target = {
    org: "private-org", scope: "private-member", sessionId: "private-session",
    client: {
      listCloudChatComputers: async () => ({ computers: [{ id: "private-id", label: "private-device", folder: "/private-dir", online: true }] }),
      getCloudChatBinding: async () => ({ computerId: null, revision: "private-revision", label: null, folder: null }),
      setCloudChatBinding: save,
    },
  }
  function Menu() {
    const binding = useCloudChatBinding(target)
    return <CloudChatComputerMenu {...target} binding={binding} busy={false} unreachable={false} />
  }
  const observed: object[] = []
  const { draw, restore, inspect } = review({ computers: { cloud: { selection: { error: { after: [
    { id: "help", render: props => { observed.push(props); return <button data-testid="conflict-info">Help</button> } },
  ] } } } } })
  await draw(<Menu />)
  await settle()
  await openMenu(query('[aria-label="Choose computer"]'))
  await settle()
  await act(async () => { query('[data-computer-id="private-id"]').click(); await tick() })
  const error = query('[role="alert"]')
  expect(error.textContent).toContain("selection changed")
  expect(JSON.stringify([observed, inspect()])).not.toContain("private-")
  await click(byId("conflict-info"))
  await restore()
  expect(query('[role="alert"]')).toBe(error)
  expect(save.mock.calls).toEqual([["private-org", "private-session", { computerId: "private-id", revision: "private-revision" }]])
})

test("grouped private activity retains an open native disclosure after restoration", async () => {
  const { PrivateValueReceiptList } = await import("../src/react-app/domains/session/computer/private-value-receipts")
  const receipt: PrivateValueChatState["receipts"][number] = {
    id: "private-receipt", state: "used", action: "run", offer: "stop", decided: "private-decision", sessionId: "private-session",
    at: 1000, secrets: ["private-name"], place: "private-place", by: { layer: "member", name: "private-owner" }, automatic: false, done: null,
  }
  const { draw, restore } = review({ computers: { privateInputs: { activity: { earlier: {
    after: [{ id: "help", render: () => <span data-testid="earlier-guide">Usage guide</span> }],
  } } } } })
  await draw(<PrivateValueReceiptList sessionId="private-session" receipts={[receipt, { ...receipt, id: "private-next", at: 2000 }]} />)
  const details = query<HTMLDetailsElement>("details")
  details.open = true
  expect(byId("earlier-guide").closest("details")).toBeNull()
  await restore()
  expect(query("details")).toBe(details)
  expect(details.open).toBe(true)
})
