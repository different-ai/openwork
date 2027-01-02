import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, expect, mock, spyOn, test } from "bun:test"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })
const { writeDenSettings } = await import("../src/app/lib/den")
const { DenAuthProvider, useDenAuth } = await import("../src/react-app/domains/cloud/den-auth-provider")
const { useOrgFeatureState } = await import("../src/react-app/domains/cloud/use-org-feature")
const { useRemoteHelperScope } = await import("../src/react-app/domains/session/remote-threads/use-remote-helper-scope")
const { orgFeaturesQueryKey } = await import("../src/react-app/infra/org-feature-query")
const { useDeploymentFeatures } = await import("../src/react-app/kernel/use-deployment-feature")

const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const org = "org_01j00000000000000000000000"
async function until(condition: () => boolean) {
  for (let i = 0; i < 60 && !condition(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  expect(condition()).toBe(true)
}

test("a cross-tab logout can finish loading the public sign-in screen while the organization is being cleared", async () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  const cache = new QueryClient()
  const features = Promise.withResolvers<Response>()
  let requests = 0
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: null, activeOrgId: org }, { persistBootstrap: false })
  spyOn(globalThis, "fetch").mockImplementation(async url => {
    if (new URL(String(url)).pathname.endsWith("/v1/features")) {
      requests++
      return features.promise
    }
    return Response.json({}, { status: 404 })
  })
  function Welcome() {
    const auth = useDenAuth()
    const phone = useDeploymentFeatures(flags => flags.cloudChats === true, auth.status === "signed_out")
    return <span>{phone.data ? "phone" : "checking"}</span>
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={cache}><DenAuthProvider><Welcome /></DenAuthProvider></QueryClientProvider>))
    await until(() => requests === 1)
    await act(async () => {
      window.localStorage.removeItem("openwork.den.activeOrgId")
      window.dispatchEvent(new Event("storage"))
    })
    features.resolve(Response.json({ features: { cloudChats: true } }))
    await until(() => host.textContent === "phone")
    expect(requests).toBe(1)
  } finally {
    features.resolve(Response.json({ features: {} }))
    await act(async () => root.unmount())
    cache.clear()
    window.localStorage.clear()
    mock.restore()
  }
})

for (const signal of ["storage", "focus"]) {
  test(signal + " verifies replacement credentials before reading another member’s flags", async () => {
    const host = document.createElement("div")
    const root = createRoot(host)
    const cache = new QueryClient()
    const confirmation = Promise.withResolvers<void>()
    const reads: string[] = []
    const seen: string[] = []
    const user = (id: string) => ({ id, email: id + "@example.test", name: id })
    writeDenSettings({ baseUrl: "https://den.example.test", authToken: "first", activeOrgId: org }, { persistBootstrap: false })
    spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const id = new Headers(init?.headers).get("Authorization") === "Bearer second" ? "second" : "first"
      const path = new URL(String(url)).pathname
      if (path.endsWith("/v1/me")) {
        if (id === "second") await confirmation.promise
        return Response.json({ user: user(id) })
      }
      if (path.endsWith("/v1/me/orgs")) return Response.json({ orgs: [{ id: org, name: "Example", slug: "example", role: "member" }], activeOrgId: org })
      if (path.endsWith("/v1/org")) {
        reads.push(id)
        return Response.json({ features: { organizationSetting: false, cloudChats: id === "second" } })
      }
      return Response.json({}, { status: 404 })
    })
    function Access({ scope }: { scope: string }) {
      const flag = useOrgFeatureState("cloudChats", { memberScope: scope })
      if (flag.resolved) seen.push(scope + "/" + flag.enabled)
      return <span>{flag.resolved ? scope + "/" + flag.enabled : "checking"}</span>
    }
    function Shell() {
      const auth = useDenAuth()
      const scope = useRemoteHelperScope()
      return scope ? <Access key={scope} scope={scope} /> : <span>{auth.status}</span>
    }
    try {
      await act(async () => root.render(<QueryClientProvider client={cache}><DenAuthProvider><Shell /></DenAuthProvider></QueryClientProvider>))
      await until(() => host.textContent?.endsWith("/false") === true)
      const first = host.textContent?.split("/")[0]
      if (!first) throw new Error("Missing first member scope")
      const before = reads.length
      await act(async () => {
        window.localStorage.setItem("openwork.den.authToken", "second")
        window.dispatchEvent(new Event(signal))
      })
      expect(host.textContent).toBe("checking")
      expect(reads).toHaveLength(before)
      confirmation.resolve()
      await until(() => host.textContent?.endsWith("/true") === true)
      expect(host.textContent).not.toBe(first + "/true")
      expect(seen).not.toContain(first + "/true")
      expect(cache.getQueryData(orgFeaturesQueryKey(org, first))).toBeUndefined()
      await act(async () => {
        window.localStorage.removeItem("openwork.den.authToken")
        window.dispatchEvent(new Event(signal))
      })
      await until(() => host.textContent === "signed_out")
    } finally {
      confirmation.resolve()
      await act(async () => root.unmount())
      cache.clear()
      window.localStorage.clear()
      mock.restore()
    }
  })
}
