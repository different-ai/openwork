import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { ComputerAccessSetting, ListedComputer } from "@openwork/types/den/computers"
import type { ReactNode } from "react"
import type { AutomationsDenContext } from "../src/react-app/domains/automations/use-automations"
import type { AllowComputerAccess } from "../src/react-app/kernel/computer-access"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const { act, memo } = await import("react")
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { createDenClient, DenApiError } = await import("../src/app/lib/den")
const automations = await import("../src/react-app/domains/automations/use-automations")
const features = await import("../src/react-app/domains/session/status/use-desktop-feature")
const { remoteDevicesContextQueryKey } = await import("../src/react-app/domains/devices/use-remote-devices")
const { ComputerAccessProvider, useAllowComputerAccess } = await import("../src/react-app/kernel/computer-access")
const { ComputerAccessBridge } = await import("../src/react-app/shell/computer-access-bridge")

const disposers: Array<() => void> = []
afterEach(async () => {
  await act(async () => { for (const dispose of disposers.splice(0)) dispose() })
  mock.restore()
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const AccessProbe = memo(function AccessProbe({ onRead }: { onRead: (allow: AllowComputerAccess | null) => void }) {
  onRead(useAllowComputerAccess())
  return null
})

function mount() {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  disposers.push(() => { root.unmount(); host.remove() })
  return (children: ReactNode) => act(async () => { root.render(children) })
}

test("access is null without a provider", async () => {
  const onRead = mock(() => {})
  await mount()(<AccessProbe onRead={onRead} />)
  expect(onRead).toHaveBeenLastCalledWith(null)
})

test("the provider supplies the callback without notifying consumers on an unrelated render", async () => {
  const allow: AllowComputerAccess = async () => {}
  const onRead = mock(() => {})
  const render = mount()
  await render(<ComputerAccessProvider allow={allow}><AccessProbe onRead={onRead} /></ComputerAccessProvider>)
  expect(onRead).toHaveBeenLastCalledWith(allow)
  await render(<ComputerAccessProvider allow={allow}><AccessProbe onRead={onRead} /></ComputerAccessProvider>)
  expect(onRead).toHaveBeenCalledTimes(1)
  await render(<ComputerAccessProvider allow={null}><AccessProbe onRead={onRead} /></ComputerAccessProvider>)
  expect(onRead).toHaveBeenCalledTimes(2)
  expect(onRead).toHaveBeenLastCalledWith(null)
})

const organizationId = "org_1"
const setting: ComputerAccessSetting = { choice: "allow", scope: "whole_vm", folders: ["/workspace"] }
const acceptedComputer: ListedComputer = {
  id: "cmp_1", kind: "registered_vm", provider: "daytona", label: "Build box", ownerMemberId: "member_1",
  availability: "unknown", state: "starts_when_needed", lastSeenAt: null,
  access: setting, reach: { outcome: "allow", route: "checked", scope: { surface: "whole_vm", folders: ["/workspace"] } },
}

function makeClient() {
  return createDenClient({ baseUrl: "https://den.example.test", token: "test-token" })
}

async function mountBridge(overrides: Partial<AutomationsDenContext> = {}, enabled = true) {
  const context: AutomationsDenContext = {
    client: makeClient(), organizationId, ready: true, queryRoot: ["den", "automations", organizationId], ...overrides,
  }
  spyOn(automations, "useAutomationsDenContext").mockReturnValue(context)
  const feature = spyOn(features, "useDesktopFeature").mockReturnValue(enabled)
  const queryClient = new QueryClient()
  const render = mount()
  disposers.push(() => { queryClient.clear() })
  const reading: { allow: AllowComputerAccess | null } = { allow: null }
  await render(<QueryClientProvider client={queryClient}>
    <ComputerAccessBridge><AccessProbe onRead={(allow) => { reading.allow = allow }} /></ComputerAccessBridge>
  </QueryClientProvider>)
  expect(feature).toHaveBeenCalledWith("computers")
  return { context, queryClient, allow: reading.allow }
}

test.each([
  { label: "signed out", context: { ready: false }, enabled: true },
  { label: "without an active organization", context: { organizationId: null }, enabled: true },
  { label: "with the feature off", context: {}, enabled: false },
])("the bridge has no grant action $label", async ({ context, enabled }) => {
  expect((await mountBridge(context, enabled)).allow).toBeNull()
})

test("the bridge is idle until a grant, then sends the Devices PUT and invalidates other client scopes", async () => {
  const requests: Array<{ method: string; path: string; body: unknown }> = []
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    requests.push({ method: request.method, path: new URL(request.url).pathname.replace(/^\/api\/den/, ""), body: request.body ? await request.json() : null })
    return Response.json({ computer: acceptedComputer })
  })
  const { allow, context, queryClient } = await mountBridge()
  expect(requests).toEqual([])
  if (!allow) throw new Error("Missing access callback")
  const ownKey = ["den", "computers", ...remoteDevicesContextQueryKey(context).slice(2)]
  const devicesKey = ["den", "computers", ...remoteDevicesContextQueryKey({ ...context, client: makeClient() }).slice(2)]
  const otherOrgKey = ["den", "computers", "org_other", 1]
  const oldComputer: ListedComputer = { ...acceptedComputer, access: { choice: "off" } }
  queryClient.setQueryData(ownKey, [oldComputer])
  queryClient.setQueryData(devicesKey, [oldComputer])
  queryClient.setQueryData(otherOrgKey, [oldComputer])
  await act(async () => {
    expect(await allow("cmp_1", "/workspace")).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(requests).toEqual([{ method: "PUT", path: "/v1/computers/cmp_1/access", body: setting }])
  expect(queryClient.getQueryData(ownKey)).toEqual([acceptedComputer])
  expect(queryClient.getQueryState(devicesKey)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(otherOrgKey)?.isInvalidated).toBe(false)
})

test("the bridge rejects with Den's error when access is denied", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: "not_configurable", message: "Access was denied." }, { status: 409 }))
  const { allow } = await mountBridge()
  if (!allow) throw new Error("Missing access callback")
  await act(async () => {
    await expect(allow("cmp_1", "/workspace")).rejects.toBeInstanceOf(DenApiError)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
})
