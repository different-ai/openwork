/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { act } from "react"
import { compose, createPartHost, PublicParts, type PartHost, type PartPlan, type UI } from "@openwork/ui/modules"
import type { Root } from "react-dom/client"
import { CLOUD_CHAT_SOURCE_ID } from "@openwork/types/den/computers"
import { remoteDeviceSchema, type RemoteDevice } from "@openwork/types/den/remote-devices"
import type { ComputerTerminalShare } from "../src/app/lib/desktop"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })

const { createRoot } = await import("react-dom/client")
const { QueryClientProvider } = await import("@tanstack/react-query")
const { readDenBootstrapConfig, setDenBootstrapConfig, writeDenSettings } = await import("../src/app/lib/den")
const { ComputerSharingSection } = await import("../src/react-app/domains/devices/computer-sharing-section")
const { computerTerminalsEnabled } = await import("../src/react-app/domains/devices/computer-terminal-api")
const { useThisDeviceStore } = await import("../src/react-app/domains/devices/this-device-store")
const { getReactQueryClient } = await import("../src/react-app/infra/query-client")
const { orgFeaturesQueryKey } = await import("../src/react-app/infra/org-feature-query")
const { DenAuthContext, publishVerifiedDenIdentity } = await import("../src/react-app/kernel/den-auth-context")
const { inspectPresentation } = await import("../src/react-app/kernel/modules/presentation")

const orgId = "org_01j00000000000000000000012"
const baseUrl = "https://den.example.test"
const principal = { id: "user", email: "user@example.test", name: "Test member" }
const identity = { principalId: principal.id, organizationId: orgId }
const computer = { id: "build-box", label: "Build box", platform: "linux" }
const desktop = { id: "test-desktop", label: "Test desktop", platform: "darwin" }
const code = "0123456789abcdef0123456789abcdef"
const stamp = "2026-12-26T12:00:00.000Z"
const source = remoteDeviceSchema.parse({
  id: "rdv_01j00000000000000000000001", kind: "desktop", provider: "openwork_desktop", source: "desktop_app", platform: "darwin",
  label: "Travel Mac", access: "mine", availability: "online", state: "ready", statusDetail: null, lastSeenAt: stamp,
  createdAt: stamp, appVersion: null, computerId: "travel-runner", workbotChat: null, canRename: true, canRemove: true,
})
const sibling = { ...source, id: "rdv_01j00000000000000000000002", computerId: "second-runner" }
const self = { ...source, id: "rdv_01j00000000000000000000003", label: "This Mac", computerId: "this-runner" }
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
const previousDesktop = window.__OPENWORK_ELECTRON__

let root: Root
let host: HTMLElement
let features: { computers: boolean; computerTerminals: boolean }
let listStatus: number
let listRequests: number
let exchanges: unknown[]
let localShare: ComputerTerminalShare | null
let devices: RemoteDevice[]
let devicesStatus: number
let previousBootstrap: ReturnType<typeof readDenBootstrapConfig> | undefined

async function serveDen(input: RequestInfo | URL, init?: RequestInit) {
  const path = new URL(String(input)).pathname
  if (path.endsWith("/v1/org")) return Response.json({
    view: "settings", features, capabilities: {}, deploymentCapabilities: { deployment: "self_hosted" },
    organization: { id: orgId, name: "Example", slug: "example" },
    currentMember: { id: "member", userId: principal.id, role: "member", isOwner: false, permissions: [] },
  })
  if (path.endsWith("/v1/computer-terminals")) {
    listRequests++
    const computers = localShare ? [computer, desktop] : [computer]
    return listStatus === 200 ? Response.json({ computers }) : Response.json({ error: "blocked" }, { status: listStatus })
  }
  if (path.endsWith("/v1/computer-terminals/client")) {
    exchanges.push(JSON.parse(String(init?.body)))
    return Response.json({ output: [], attached: true })
  }
  if (path.endsWith("/v1/remote-devices")) {
    return devicesStatus === 200 ? Response.json({ devices }) : Response.json({ error: "unavailable" }, { status: devicesStatus })
  }
  throw new Error(`Unexpected request: ${path}`)
}

async function emulateDesktop() {
  previousBootstrap = readDenBootstrapConfig()
  await setDenBootstrapConfig({ baseUrl, apiBaseUrl: baseUrl, requireSignin: true }, { dispatchSettingsChanged: false })
  const bridge = {
    start: mock(async (chatSourceId?: string) => localShare = { code, computerId: desktop.id, ...(chatSourceId ? { chatSourceId } : {}) }),
    stop: mock(async () => { localShare = null }),
    status: mock(async () => localShare),
  }
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    computerTerminal: bridge,
    invokeDesktop: async (command: string, url: string, init?: RequestInit) => {
      if (command === "openworkServerInfo") return { running: false }
      if (command === "__cancelTransfer") return
      if (command === "__fetch") {
        const response = await serveDen(url, init)
        return { status: response.status, statusText: response.statusText, headers: Object.fromEntries(response.headers), body: await response.text() }
      }
      throw new Error(`Unexpected desktop command: ${command}`)
    },
  })
  return bridge
}

function review(ui: UI) {
  const app = { id: "office", version: "1", name: "Office" }
  const { parts, report } = compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "demo", files: [], permissions: [], features: {
    computer: { ui },
  } }] }, { app, workspaceId: "test", recording: false })
  expect(report.features[0]?.error).toBeUndefined()
  const registry = createPartHost(parts)
  return { host: registry, plan: parts, inspect: () => inspectPresentation(report.tree, registry) }
}

async function renderDevices(reviewed?: { host: PartHost; plan: PartPlan }, member = identity) {
  const sharing = <ComputerSharingSection scope={[orgId]} devices={[]} organizationId={orgId} thisDeviceId={null} cloudChatsEnabled={false} />
  await act(async () => root.render(
    <QueryClientProvider client={getReactQueryClient()}>
      <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, verifiedIdentity: member, user: principal, error: null, refresh: async () => {} }}>
        {reviewed ? <PublicParts environment={{ host: reviewed.host }} plan={reviewed.plan}>{sharing}</PublicParts> : sharing}
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ))
}

async function until(done: () => boolean) {
  for (let attempt = 0; attempt < 50 && !done(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  expect(done()).toBe(true)
}

function shows(text: string) {
  return host.textContent?.includes(text) ?? false
}

function button(name: string, container: ParentNode = document) {
  const match = [...container.querySelectorAll("button")].find(element => (element.getAttribute("aria-label") ?? element.textContent) === name)
  if (!match) throw new Error(`Missing button: ${name}`)
  return match
}

function element(selector: string, container: ParentNode = document) {
  const match = container.querySelector<HTMLElement>(selector)
  if (!match) throw new Error(`Missing ${selector}`)
  return match
}

async function selectOption(text: string, dialog: HTMLElement) {
  await act(async () => element('[role="combobox"]', dialog).click())
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  const option = options.find(row => row.textContent === text)
  if (!option) throw new Error(`Missing option: ${text}`)
  await act(async () => {
    option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }))
    option.click()
  })
  return options.map(row => row.textContent)
}

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  features = { computers: true, computerTerminals: true }
  listStatus = 200
  listRequests = 0
  exchanges = []
  localShare = null
  devices = []
  devicesStatus = 200
  spyOn(globalThis, "fetch").mockImplementation(serveDen)
  writeDenSettings({ baseUrl, authToken: "test-session", activeOrgId: orgId }, { persistBootstrap: false })
  publishVerifiedDenIdentity(identity)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useThisDeviceStore.setState({ deviceIds: {} })
  publishVerifiedDenIdentity(null)
  getReactQueryClient().removeQueries({ queryKey: orgFeaturesQueryKey(orgId), exact: true })
  window.localStorage.clear()
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  if (previousBootstrap) {
    await setDenBootstrapConfig(previousBootstrap, { dispatchSettingsChanged: false })
    previousBootstrap = undefined
  }
  mock.restore()
  if (previousDesktop !== undefined) Reflect.set(window, "__OPENWORK_ELECTRON__", previousDesktop)
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
})

afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister() })

test("terminal additions follow verified identity and policy without acquiring start or shell privileges", async () => {
  const bridge = await emulateDesktop()
  listStatus = 403
  const reviewed = review({ computers: { terminals: {
    heading: { label: "Team terminals" },
    sharing: {
      start: { after: [{ id: "guide", render: ({ disabled }) => disabled ? <button>Read access guide</button> : null }] },
      setup: { before: [{ id: "info", render: () => <button>Read shell policy</button> }] },
    },
  } } })
  await renderDevices(reviewed, { ...identity, principalId: "unverified" })
  expect(reviewed.host.count("computers.terminals")).toBe(0)
  expect(listRequests).toBe(0)
  await renderDevices(reviewed)
  await until(() => shows("Allow native terminals") && shows("Read access guide"))
  expect(shows("Team terminals")).toBe(true)
  expect(button("Start sharing").disabled).toBe(true)
  expect(button("Set up native shell").disabled).toBe(true)
  expect(reviewed.host.count("computers.terminals.commandLine")).toBe(0)
  await act(async () => { button("Read access guide").click(); button("Read shell policy").click() })
  expect(bridge.start).not.toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await renderDevices(reviewed, { ...identity, organizationId: "another-org" })
  expect(reviewed.host.count("computers.terminals")).toBe(0)
  expect(shows("Read access guide")).toBe(false)
})

test("extra terminal buttons stay outside the code form and restoring keeps the password and its focus", async () => {
  const bridge = await emulateDesktop()
  const observed: object[] = []
  const reviewed = review({ computers: { terminals: {
    list: {
      heading: { render: () => <h4>Shared shells</h4> },
      open: { after: [{ id: "details", render: props => { observed.push(props); return <button>Details</button> } }] },
    },
    sharing: { code: { after: [{ id: "privacy", render: props => { observed.push(props); return <button>Code privacy</button> } }] } },
    connect: { before: [{ id: "help", render: props => { observed.push(props); return <button>Code help</button> } }] },
  } } })
  await renderDevices(reviewed)
  await until(() => shows("Shared shells") && shows("Sharing is off") && shows(computer.label))
  await act(async () => button("Details").click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => button("Start sharing").click())
  await until(() => shows("Code privacy"))
  await act(async () => button("Code privacy").click())
  expect(shows(code)).toBe(false)
  expect(bridge.stop).not.toHaveBeenCalled()
  await act(async () => button("Open terminal on Build box").click())
  const dialog = element('[role="dialog"]')
  const field = dialog.querySelector("input")
  if (!field) throw new Error("Missing access code field")
  expect(field.type).toBe("password")
  field.value = code
  const help = button("Code help", dialog)
  expect(help.form).toBeNull()
  await act(async () => help.click())
  expect(exchanges).toEqual([])
  expect(observed).toContainEqual({})
  expect(observed).toContainEqual({ disabled: false })
  expect(observed.every(props => Object.keys(props).every(name => name === "disabled"))).toBe(true)
  expect(JSON.stringify([observed, reviewed.inspect()])).not.toMatch(/Build box|build-box|Test desktop|test-session|0123456789abcdef/)
  await act(async () => { field.focus(); reviewed.host.commit(new Map()) })
  expect(shows("Computers sharing a terminal")).toBe(true)
  expect(shows("Shared shells")).toBe(false)
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe(code)
  expect(help.isConnected).toBe(false)
  await act(async () => button("Open terminal", dialog).click())
  await until(() => exchanges.length > 0)
  expect(exchanges[0]).toMatchObject({ action: "open", computerId: computer.id, code })
})

test("uses the verified organization flags before listing terminals", async () => {
  features.computerTerminals = false
  const queryKey = orgFeaturesQueryKey(orgId)
  await renderDevices()
  await until(() => getReactQueryClient().getQueryState(queryKey)?.status === "success")
  expect(computerTerminalsEnabled()).toBe(false)
  expect(host.textContent).not.toContain("Computer terminals")
  expect(listRequests).toBe(0)

  features.computerTerminals = true
  await act(async () => getReactQueryClient().invalidateQueries({ queryKey, exact: true }))
  await until(() => shows("Build box"))
  expect(computerTerminalsEnabled()).toBe(true)
  expect(host.textContent).toContain('openwork computers join --name "My computer"')
  expect(listRequests).toBe(1)

  features.computers = false
  await act(async () => getReactQueryClient().invalidateQueries({ queryKey, exact: true }))
  await until(() => !shows("Computer terminals"))
  expect(exchanges).toEqual([])
})

test("shares from desktop without a local sandbox, masks the code, and stops on request", async () => {
  const bridge = await emulateDesktop()
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined)
  await renderDevices()
  await until(() => shows("Build box") && shows("Sharing is off"))
  expect(bridge.start).not.toHaveBeenCalled()
  expect(bridge.stop).not.toHaveBeenCalled()

  await act(async () => button("Start sharing").click())
  await until(() => shows(desktop.label))
  expect(bridge.start).toHaveBeenCalledTimes(1)
  expect(bridge.start.mock.calls).toEqual([[]])
  expect(host.textContent).toContain("Sharing is on")
  expect(host.textContent).toContain("Off. Stop sharing to set up native shell.")
  expect(button("Set up native shell").disabled).toBe(true)
  expect(host.textContent).not.toContain(code)
  expect(copy).not.toHaveBeenCalled()

  await act(async () => button("Copy code").click())
  expect(copy).toHaveBeenCalledWith(code)
  expect(host.textContent).not.toContain(code)
  await act(async () => button("Show code").click())
  expect(host.textContent).toContain(code)
  await act(async () => button("Hide code").click())
  expect(host.textContent).not.toContain(code)

  await act(async () => button("Stop sharing").click())
  await until(() => !shows(desktop.label))
  expect(bridge.stop).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain("Sharing is off")
  expect(host.textContent).not.toContain(code)
})

test("keeps terminal sharing disabled when organization policy refuses access", async () => {
  const bridge = await emulateDesktop()
  listStatus = 403
  await renderDevices()
  await until(() => shows("Allow native terminals") && shows("Sharing is off"))
  expect(button("Start sharing").disabled).toBe(true)
  expect(button("Set up native shell").disabled).toBe(true)
  expect(host.textContent).not.toContain("Build box")
  expect(bridge.start).not.toHaveBeenCalled()
})

test("dismissing the native confirmation leaves sharing off", async () => {
  const bridge = await emulateDesktop()
  bridge.start.mockRejectedValueOnce(new Error("Terminal sharing was cancelled."))
  await renderDevices()
  await until(() => shows("Build box") && shows("Sharing is off"))
  await act(async () => button("Start sharing").click())
  expect(host.textContent).toContain("Sharing is off")
  expect(host.textContent).not.toContain("Couldn’t start terminal sharing")
  expect(host.textContent).not.toContain("Access code")
})

test("native shell opt-in selects one owned desktop by ID, presents the risk, and revokes on Stop sharing", async () => {
  devices = [self, source, sibling,
    { ...source, id: "rdv_01j00000000000000000000004", label: "Shared Mac", access: "shared" },
    { ...source, id: "rdv_01j00000000000000000000005", label: "Disconnected", disconnectedAt: stamp },
    { ...source, id: "rdv_01j00000000000000000000006", label: "Cloud sandbox", kind: "vm", provider: "daytona" },
    { ...source, id: CLOUD_CHAT_SOURCE_ID, label: "Cloud chats" },
  ]
  useThisDeviceStore.getState().setDeviceId(orgId, self.id)
  const bridge = await emulateDesktop()
  await renderDevices()
  await until(() => shows("Build box") && !button("Set up native shell").disabled)
  expect(bridge.start).not.toHaveBeenCalled()

  await act(async () => button("Set up native shell").click())
  const dialog = element('[role="dialog"]')
  await until(() => dialog.querySelector('[role="combobox"]') !== null)
  const selector = element('[role="combobox"]', dialog)
  const confirm = button("Allow native shell", dialog)
  expect(element("label", dialog).getAttribute("for")).toBe(selector.id)
  expect(element('[data-slot="select-value"]', selector).textContent).toBe("Choose one of your computers")
  expect(dialog.textContent).toContain("Chats on the selected computer can run commands here outside the sandbox")
  expect(dialog.textContent).toContain("without a prompt if you allow it in that chat")
  expect(dialog.textContent).toContain("outside the sandbox")
  expect(dialog.textContent).toContain("read, change or delete files and use the network")
  expect(dialog.textContent).toContain("an interactive terminal protected by an access code")
  expect(confirm.disabled).toBe(true)
  await act(async () => confirm.click())
  expect(bridge.start).not.toHaveBeenCalled()

  const label = "Travel Mac (ID ends in 0002)"
  expect(await selectOption(label, dialog)).toEqual(["Travel Mac (ID ends in 0001)", label])
  expect(element('[data-slot="select-value"]', selector).textContent).toBe(label)
  expect(bridge.start).not.toHaveBeenCalled()
  await act(async () => confirm.click())
  await until(() => shows(`Allowed from ${label}`))
  expect(bridge.start.mock.calls).toEqual([[sibling.id]])
  expect(host.textContent).not.toContain(code)

  await act(async () => button("Stop sharing").click())
  await until(() => shows("Sharing is off") && !button("Set up native shell").disabled)
  expect(bridge.stop).toHaveBeenCalledTimes(1)
  expect(host.textContent).not.toContain("Allowed from")
  await act(async () => button("Set up native shell").click())
  await until(() => element('[role="dialog"]').querySelector('[role="combobox"]') !== null)
  expect(element('[role="combobox"] [data-slot="select-value"]').textContent).toBe("Choose one of your computers")
  expect(button("Allow native shell").disabled).toBe(true)
})

test("native shell cannot be enabled when the source list is unavailable or the choice is cancelled", async () => {
  devices = [source]
  devicesStatus = 503
  const bridge = await emulateDesktop()
  await renderDevices()
  await until(() => shows("Build box") && !button("Set up native shell").disabled)
  await act(async () => button("Set up native shell").click())
  const dialog = element('[role="dialog"]')
  await until(() => Boolean(dialog.textContent?.includes("Couldn’t check your computers.")))
  expect(button("Allow native shell", dialog).disabled).toBe(true)

  devicesStatus = 200
  await act(async () => button("Try again", dialog).click())
  await until(() => dialog.querySelector('[role="combobox"]') !== null)
  expect(button("Allow native shell", dialog).disabled).toBe(true)
  await selectOption(source.label, dialog)
  await act(async () => button("Cancel", dialog).click())
  expect(bridge.start).not.toHaveBeenCalled()
  expect(shows("Sharing is off")).toBe(true)
})

test("requires a private access code before opening the selected computer’s terminal", async () => {
  await renderDevices()
  await until(() => shows("Build box"))
  await act(async () => button("Open terminal on Build box").click())
  const dialog = document.querySelector('[role="dialog"]')
  const input = dialog?.querySelector("input")
  if (!dialog || !input) throw new Error("Missing access code dialog or field")
  expect(input.type).toBe("password")
  expect(exchanges).toEqual([])

  input.value = "invalid"
  await act(async () => button("Open terminal", dialog).click())
  expect(dialog.textContent).toContain("Enter the 32-character access code")
  expect(exchanges).toEqual([])

  input.value = code
  await act(async () => button("Open terminal", dialog).click())
  await until(() => exchanges.length > 0)
  expect(exchanges[0]).toMatchObject({ computerId: computer.id, code, after: 0, action: "open" })
  expect(document.body.textContent).not.toContain(code)
})
