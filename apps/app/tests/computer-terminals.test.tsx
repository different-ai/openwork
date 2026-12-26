/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { act } from "react"
import type { Root } from "react-dom/client"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })

const { createRoot } = await import("react-dom/client")
const { QueryClientProvider } = await import("@tanstack/react-query")
const { readDenBootstrapConfig, setDenBootstrapConfig, writeDenSettings } = await import("../src/app/lib/den")
const { ComputerSharingSection } = await import("../src/react-app/domains/devices/computer-sharing-section")
const { computerTerminalsEnabled } = await import("../src/react-app/domains/devices/computer-terminal-api")
const { getReactQueryClient } = await import("../src/react-app/infra/query-client")
const { orgFeaturesQueryKey } = await import("../src/react-app/infra/org-feature-query")
const { DenAuthContext, publishVerifiedDenIdentity } = await import("../src/react-app/kernel/den-auth-context")

const orgId = "org_01j00000000000000000000012"
const baseUrl = "https://den.example.test"
const principal = { id: "user", email: "user@example.test", name: "Test member" }
const identity = { principalId: principal.id, organizationId: orgId }
const computer = { id: "build-box", label: "Build box", platform: "linux" }
const desktop = { id: "test-desktop", label: "Test desktop", platform: "darwin" }
const code = "0123456789abcdef0123456789abcdef"
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
const previousDesktop = window.__OPENWORK_ELECTRON__

let root: Root
let host: HTMLElement
let features: { computers: boolean; computerTerminals: boolean }
let listStatus: number
let listRequests: number
let exchanges: unknown[]
let localShare: { code: string; computerId: string } | null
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
  throw new Error(`Unexpected request: ${path}`)
}

async function emulateDesktop() {
  previousBootstrap = readDenBootstrapConfig()
  await setDenBootstrapConfig({ baseUrl, apiBaseUrl: baseUrl, requireSignin: true }, { dispatchSettingsChanged: false })
  const bridge = {
    start: mock(async () => localShare = { code, computerId: desktop.id }),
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

async function renderDevices() {
  await act(async () => root.render(
    <QueryClientProvider client={getReactQueryClient()}>
      <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, verifiedIdentity: identity, user: principal, error: null, refresh: async () => {} }}>
        <ComputerSharingSection scope={[orgId]} devices={[]} organizationId={orgId} thisDeviceId={null} cloudChatsEnabled={false} />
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

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  features = { computers: true, computerTerminals: true }
  listStatus = 200
  listRequests = 0
  exchanges = []
  localShare = null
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
  expect(host.textContent).toContain("Sharing is on")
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
