import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/settings/organization/org-settings" })
const { readDenSettings, writeDenSettings } = await import("../src/app/lib/den")
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context")
const oldAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const organizationId = "org_01j00000000000000000000000"
const user = { id: "user", email: "user@example.test", name: "User" }
const auth = {
  status: "signed_in",
  isSignedIn: true,
  verifiedIdentity: { principalId: user.id, organizationId },
  user, error: null, refresh: mock(async () => {}),
} satisfies React.ContextType<typeof DenAuthContext>

function projection(enabled: boolean, userId = user.id, permissions = ["organization.update"]) {
  return {
    view: "settings",
    organization: { id: organizationId, name: "Sample", slug: "sample" },
    currentMember: { id: "member", role: "admin", userId, isOwner: false, permissions },
    features: { organizationSetting: enabled, orgSettingsNavigation: false },
    deploymentCapabilities: { deployment: "cloud" },
    capabilities: { openworkWeb: false },
  }
}

let root: Root
let cache: QueryClient
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 8)) })
}
beforeEach(() => {
  window.localStorage.clear()
  writeDenSettings({ baseUrl: readDenSettings().baseUrl, authToken: "app-session", activeOrgId: organizationId }, { persistBootstrap: false })
  cache = new QueryClient()
  root = createRoot(document.createElement("div"))
})
afterEach(async () => {
  await act(async () => root.unmount())
  cache.clear()
  window.localStorage.clear()
  mock.restore()
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", oldAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const { MemoryRouter, useLocation, useNavigate } = await import("react-router")
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ useDesktopRestriction: () => false }))
mock.module("../src/react-app/shell/boot-state", () => ({ useBootState: () => ({ markRouteReady: () => {} }) }))
mock.module("../src/react-app/kernel/platform", () => ({ usePlatform: () => ({ openLink: () => {} }) }))
mock.module("../src/react-app/shell/use-shell-shortcuts", () => ({ useCommandPaletteShortcut: () => ({ commandPaletteOpen: false }) }))
mock.module("@openwork-ee/organization-settings/workspace", () => ({
  Workspace: ({ close }: { close: () => void }) => <button onClick={close}>Close settings</button>,
}))
let reports = 0
const { useEffect } = await import("react")
mock.module("../src/react-app/domains/devices/device-reporter", () => ({
  DeviceReporter: () => { useEffect(() => { reports++ }, []); return null },
}))
const { OrganizationSurface } = await import("../src/react-app/shell/organization-settings-route")
const { useOrganizationNavigation } = await import("../src/react-app/infra/organization-navigation")
const { useComputerStore } = await import("../src/react-app/domains/session/computer/computer-store")

function Menu() {
  const nav = useOrganizationNavigation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return <button onClick={() => nav ? nav.open() : navigate("/settings/organization/org-settings")}>{pathname}</button>
}

for (const scenario of ["disabled", "outage", "unrelated flag", "membership change"]) {
  test("desktop stays subscribed during organization navigation and " + scenario, async () => {
    const container = document.createElement("div")
    await act(async () => root.unmount())
    root = createRoot(container)
    let offline = false
    let changed = false
    let listener: ((event: { sessionId: string; request: { id: string } | null }) => void) | undefined
    const send = (id: string, request: { id: string } | null) => listener?.({ sessionId: id, request })
    reports = 0
    const projectionForSession = () => {
      const data = projection(scenario !== "disabled")
      if (changed && scenario === "membership change") data.currentMember.id = "another-membership"
      return { ...data, features: { ...data.features, automationSimpleReview: changed } }
    }
    Reflect.set(window, "__OPENWORK_ELECTRON__", {
      invokeDesktop: async (command: string) => command === "__fetch"
        ? offline ? Response.json({}, { status: 503 }) : Response.json(projectionForSession()) : true,
      computer: { onRequest(cb: typeof listener) { listener = cb; return () => { listener = undefined } } },
    })
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/session/original"]}>
        <QueryClientProvider client={cache}><DenAuthContext value={auth}>
          <OrganizationSurface><Menu /></OrganizationSurface>
        </DenAuthContext></QueryClientProvider>
      </MemoryRouter>))
      const click = async (label: string) => {
        for (let i = 0; i < 50 && !container.textContent?.includes(label); i++) await settle()
        const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent === label)
        expect(button, label + " in " + container.textContent).toBeDefined()
        await act(async () => button!.click())
        await settle()
      }
      await settle()
      await settle()
      const original = listener
      send("old", { id: "old" })
      await click("/session/original")
      if (scenario !== "disabled") {
        offline = scenario === "outage"
        changed = !offline
        await act(async () => { await cache.invalidateQueries({ queryKey: ["den", "org-features"] }) })
        await settle()
        if (offline) {
          offline = false
          await click("Try again")
        }
      }
      const denied = scenario === "disabled" || scenario === "membership change"
      if (denied) expect(container.textContent).toContain("unavailable")
      send("old", null)
      send(scenario, { id: "new" })
      await click(denied ? "Back to OpenWork" : "Close settings")
      if (!denied) expect(container.textContent).toBe("/session/original")
      expect(original).toBeDefined()
      expect(listener).toBe(original)
      expect(useComputerStore.getState().requests[scenario]?.id).toBe("new")
      expect(useComputerStore.getState().requests.old).toBeFalsy()
      expect(reports).toBe(1)
    } finally {
      await act(async () => root.render(null))
      Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
    }
  })
}
