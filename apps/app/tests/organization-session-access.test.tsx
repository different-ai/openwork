import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/settings/organization/org-settings" })
const { createDenClient, readDenSettings, writeDenSettings } = await import("../src/app/lib/den")
const { useAutomationSimpleReview } = await import("../src/react-app/domains/automations/automation-availability")
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context")
const { useOrganizationSession, useOrgFeature } = await import("../src/react-app/domains/cloud/use-org-feature")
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
let current: ReturnType<typeof useOrganizationSession>
function Harness() {
  useOrgFeature("orgSettingsNavigation")
  current = useOrganizationSession()
  return <span>{current.session?.organizationId}</span>
}
async function mount() {
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <DenAuthContext value={auth}><Harness /></DenAuthContext>
  </QueryClientProvider>))
  await settle()
}
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 8)) })
}
beforeEach(() => {
  window.localStorage.clear()
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "app-session", activeOrgId: organizationId }, { persistBootstrap: false })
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

test("off, identity mismatch and failed revalidation never expose cached settings", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(false)))
  await mount()
  expect(current.session).toBeNull()
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockImplementation(async () => Response.json(projection(true, "different-user")))
  await act(async () => current.refresh())
  await settle()
  expect(current.session).toBeNull()
  transport.mockImplementation(async () => Response.json(projection(true)))
  await act(async () => current.refresh())
  await settle()
  const first = current.session
  expect(first?.isCurrent()).toBe(true)
  await act(async () => current.refresh())
  await settle()
  expect(current.session?.scopeKey).toBe(first?.scopeKey)
  transport.mockImplementation(async () => Response.json(projection(true, user.id, [])))
  await act(async () => current.refresh())
  await settle()
  expect(current.session?.scopeKey).not.toBe(first?.scopeKey)
  expect(first?.isCurrent()).toBe(false)
  transport.mockImplementation(async () => Response.json({ error: "forbidden" }, { status: 403 }))
  await act(async () => current.refresh())
  await settle()
  expect(current.session).toBeNull()
  expect(current.isError).toBe(true)
})

test("rotating the session aborts outstanding work and blocks late responses", async () => {
  const delayed = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  const transport = spyOn(globalThis, "fetch").mockImplementation(async (request, init) => {
    if (String(request).includes("/v1/org?view=settings")) return Response.json(projection(true))
    signal = init?.signal
    return delayed.promise
  })
  await mount()
  const session = current.session
  if (!session) throw new Error("Missing scoped session")
  const pending = session.fetch("/v1/plugins")
  await act(async () => {
    writeDenSettings({ ...readDenSettings(), authToken: "replacement" }, { persistBootstrap: false })
    window.dispatchEvent(new Event("storage"))
  })
  await settle()
  delayed.resolve(Response.json({ plugins: [] }))
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  expect(signal?.aborted).toBe(true)
  expect(session.isCurrent()).toBe(false)
  expect(current.session?.isCurrent()).toBe(true)
  expect(current.session?.invitationVisit).not.toBe(session.invitationVisit)
  const calls = transport.mock.calls.length
  await expect(session.fetch("/v1/plugins")).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(calls)
})

test("feature disable removes a verified scope even with no other flag changes", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(true)))
  await mount()
  const session = current.session
  expect(session?.isCurrent()).toBe(true)
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockImplementation(async () => Response.json(projection(false)))
  await act(async () => current.refresh())
  await settle()
  expect(session?.isCurrent()).toBe(false)
  expect(current.session).toBeNull()
})

test("only a verified identity resumes an explicitly rejected mutation, once", async () => {
  const attempts: string[] = []
  spyOn(globalThis, "fetch").mockImplementation(async (request, init) => {
    if (String(request).includes("/v1/org?view=settings")) return Response.json(projection(true))
    attempts.push(new Headers(init?.headers).get("authorization") ?? "")
    if (attempts.length === 1) return Response.json({ error: "reauth" }, { status: 403 })
    return Response.json({ saved: true })
  })
  const { createOrganizationScope, organizationAccessKey } = await import("../src/react-app/infra/organization-session")
  const settings = readDenSettings()
  const client = createDenClient({ ...settings, token: settings.authToken })
  const context = await client.readOrganization({ organizationId, representation: "settings" })
  const scope = createOrganizationScope({
    settings, client, organizationId, accessKey: organizationAccessKey(context), current: () => true, denied: () => {},
  })
  const response = scope.fetch("/v1/org", { method: "PATCH", body: "{}" })
  await settle()
  const pending = scope.getVerification()
  if (!pending) throw new Error("Missing verification")
  expect(attempts).toEqual(["Bearer app-session"])
  const verified = createDenClient({ ...settings, token: "verified-session" })
  await pending.verify(verified)
  expect((await response).status).toBe(200)
  expect(attempts).toEqual(["Bearer app-session", "Bearer verified-session"])
  expect(scope.getVerification()).toBeNull()
})

test("checkout keeps the same draft owner across remounts and plan changes only", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(true)))
  await mount()
  const original = current.session
  expect(original?.invitationVisit).toBeDefined()
  await act(async () => root.render(null))
  await mount()
  expect(current.session?.invitationVisit).toBe(original?.invitationVisit)
  transport.mockImplementation(async () => Response.json({ ...projection(true), plan: "team", entitlements: { sso: true } }))
  await act(async () => current.refresh())
  await settle()
  expect(current.session?.invitationVisit).toBe(original?.invitationVisit)
  expect(current.session?.scopeKey).not.toBe(original?.scopeKey)
  transport.mockImplementation(async () => Response.json(projection(true, user.id, [])))
  await act(async () => current.refresh())
  await settle()
  expect(current.session?.invitationVisit).not.toBe(original?.invitationVisit)
})

test("an unauthorized full organization read immediately rechecks access", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(true)))
  await mount()
  const original = current.session
  if (!original) throw new Error("Missing scoped session")
  transport.mockImplementation(async () => Response.json({ error: "forbidden" }, { status: 403 }))
  await act(async () => {
    await expect(original.readOrganization("full")).rejects.toThrow()
  })
  await settle()
  expect(current.session).toBeNull()
  expect(original.isCurrent()).toBe(false)
  expect(transport).toHaveBeenCalledTimes(3)
})

test("SSO verification keeps a rejected policy change pending until an explicit second save", async () => {
  const attempts: string[] = []
  let signInPath = "//outside.example.test"
  spyOn(globalThis, "fetch").mockImplementation(async (request, init) => {
    if (String(request).includes("/v1/org?view=settings")) return Response.json(projection(true))
    const bearer = new Headers(init?.headers).get("authorization") ?? ""
    attempts.push(bearer)
    if (bearer === "Bearer sso-session") return Response.json({ saved: true })
    return Response.json({ error: "sso_session_required", signInPath }, { status: 409 })
  })
  const { createOrganizationScope, organizationAccessKey } = await import("../src/react-app/infra/organization-session")
  const settings = readDenSettings()
  const client = createDenClient({ ...settings, token: settings.authToken })
  const context = await client.readOrganization({ organizationId, representation: "settings" })
  const session = createOrganizationScope({
    settings, client, organizationId, organizationSlug: context.organization.slug,
    accessKey: organizationAccessKey(context), current: () => true, denied: () => {},
  })
  const save = () => session.fetch("/v1/org", { method: "PATCH", body: JSON.stringify({ requireSso: true }) })
  expect((await save()).status).toBe(409)
  expect(session.getVerification()).toBeNull()
  signInPath = "/sso/another"
  expect((await save()).status).toBe(409)
  expect(session.getVerification()).toBeNull()
  signInPath = "/sso/sample"
  const rejected = save()
  await settle()
  const pending = session.getVerification()
  if (!pending) throw new Error("Missing SSO verification")
  expect(pending.ssoSlug).toBe("sample")
  const verified = createDenClient({ ...readDenSettings(), token: "sso-session" })
  const commit = mock(() => {})
  await pending.verify(verified, commit)
  expect((await rejected).status).toBe(409)
  expect(attempts).toEqual(["Bearer app-session", "Bearer app-session", "Bearer app-session"])
  expect(commit).not.toHaveBeenCalled()
  expect((await save()).ok).toBe(true)
  expect(attempts.at(-1)).toBe("Bearer sso-session")
  expect(commit).toHaveBeenCalledTimes(1)
})

test("Electron cancels outstanding uploads through the main transfer bridge", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(true)))
  const settings = readDenSettings()
  const client = createDenClient({ ...settings, token: settings.authToken })
  const previous = Reflect.get(window, "__OPENWORK_ELECTRON__")
  const transfer = Promise.withResolvers<Response>()
  const commands: string[] = []
  const controller = new AbortController()
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    invokeDesktop: async (command: string) => {
      commands.push(command)
      if (command === "__fetch") return transfer.promise
    },
  })
  try {
    const response = client.requestOrganization(organizationId, "/v1/config-blobs/import", { method: "POST", body: "test", signal: controller.signal })
    await settle()
    controller.abort()
    transfer.resolve(new Response(null, { status: 204 }))
    await expect(response).rejects.toMatchObject({ name: "AbortError" })
    expect(commands).toEqual(["__fetch", "__cancelTransfer"])
    expect(transport).not.toHaveBeenCalled()
  } finally {
    if (previous) Reflect.set(window, "__OPENWORK_ELECTRON__", previous)
    else Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  }
})

test("the proposal reader shares verified settings and masks the cache when inactive", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ ...projection(true), features: { organizationSetting: true, automationSimpleReview: true } }))
  let simple = false
  function Proposal({ active }: { active: boolean }) {
    simple = useAutomationSimpleReview(active)
    current = useOrganizationSession()
    return null
  }
  async function show(active: boolean) {
    await act(async () => root.render(<QueryClientProvider client={cache}>
      <DenAuthContext value={auth}><Proposal active={active} /></DenAuthContext>
    </QueryClientProvider>))
    await settle()
  }
  await show(true)
  expect(simple).toBe(true)
  expect(current.session?.isCurrent()).toBe(true)
  await show(false)
  expect(simple).toBe(false)
  expect(current.session?.isCurrent()).toBe(true)
  expect(transport).toHaveBeenCalledTimes(1)
})

test("identical feature refreshes do not rerender boolean subscribers", async () => {
  let enabled = false
  spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(projection(enabled)))
  let renders = 0
  let value = false
  function Subscriber() {
    value = useOrgFeature("organizationSetting")
    renders++
    return null
  }
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <DenAuthContext value={auth}><Subscriber /></DenAuthContext>
  </QueryClientProvider>))
  await settle()
  const initial = renders
  const refresh = async () => {
    await act(async () => { await cache.invalidateQueries() })
    await settle()
  }
  await refresh()
  expect(renders).toBe(initial)
  enabled = true
  await refresh()
  expect(value).toBe(true)
})

for (const resource of ["directory", "members"]) {
  test("a denied organization on " + resource + " retires outstanding requests before access is rechecked", async () => {
    const delayed = Promise.withResolvers<Response>()
    const recheck = Promise.withResolvers<Response>()
    let removed = false
    const read = spyOn(globalThis, "fetch").mockImplementation(async request => {
      if (String(request).includes("view=settings")) return removed ? recheck.promise : Response.json(projection(true))
      if (String(request).endsWith("/v1/plugins")) return delayed.promise
      return Response.json({ error: removed ? "organization_not_found" : "team_not_found" }, { status: 404 })
    })
    await mount()
    const session = current.session
    if (!session) throw new Error("Missing scoped session")
    expect((await session.fetch("/v1/teams/missing")).status).toBe(404)
    expect(session.isCurrent()).toBe(true)
    const pending = session.fetch("/v1/plugins").then(response => response.json(), error => error.name)
    removed = true
    await act(async () => {
      if (resource === "directory") await expect(session.readOrganization("full")).rejects.toMatchObject({ code: "organization_not_found" })
      else expect((await session.fetch("/v1/members")).status).toBe(404)
      expect(session.isCurrent()).toBe(false)
    })
    await settle()
    expect(current.session).toBeNull()
    delayed.resolve(Response.json({ items: ["stale"] }))
    expect(await pending).toBe("AbortError")
    recheck.resolve(Response.json(projection(true)))
    await settle()
    expect(current.session?.isCurrent()).toBe(true)
    expect(current.session?.scopeKey).not.toBe(session.scopeKey)
    expect(session.isCurrent()).toBe(false)
    expect(read).toHaveBeenCalledTimes(5)
  })
}
