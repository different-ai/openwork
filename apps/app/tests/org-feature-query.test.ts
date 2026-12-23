import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })

const { createDenClient, readDenSettings, writeDenSettings, clearDenSession } = await import("../src/app/lib/den")
const { orgFeaturesQueryKey, readOrgFeatureSnapshot, currentOrgFeatureReader } = await import("../src/react-app/infra/org-feature-query")
const orgId = "org_01j00000000000000000000000"
const client = createDenClient({ baseUrl: "https://den.example.test", token: "initial" })

beforeEach(() => {
  writeDenSettings({ baseUrl: "https://den.example.test", authToken: "initial", activeOrgId: orgId }, { persistBootstrap: false })
})

afterEach(() => {
  window.localStorage.clear()
  mock.restore()
})

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister()
})

test("shared, anonymous and per-member feature keys stay compatible", () => {
  expect(orgFeaturesQueryKey(orgId)).toEqual(["den", "org-features", orgId])
  expect(orgFeaturesQueryKey(null)).toEqual(["den", "org-features", null])
  expect(orgFeaturesQueryKey(orgId, "member-scope")).toEqual(["den", "org-features", orgId, "member-scope"])
})

test("a standing chat snapshot reads its own verified client even if active settings have changed", async () => {
  const supplied = spyOn(client, "getOrgFeatures").mockResolvedValue({ personalAgents: true })
  writeDenSettings({ ...readDenSettings(), activeOrgId: orgId.replace(/0$/, "1") }, { persistBootstrap: false })
  expect(await readOrgFeatureSnapshot(client, orgId)).toEqual({ personalAgents: true })
  expect(supplied).toHaveBeenCalledWith(orgId)
})

test("a stale observer cannot issue requests after sign-out or an organization change", async () => {
  const fetch = spyOn(globalThis, "fetch")
  const read = currentOrgFeatureReader(client, orgId)
  writeDenSettings({ ...readDenSettings(), activeOrgId: orgId.replace(/0$/, "1") }, { persistBootstrap: false })
  await expect(read()).rejects.toMatchObject({ name: "AbortError" })
  clearDenSession()
  await expect(read()).rejects.toMatchObject({ name: "AbortError" })
  expect(fetch).not.toHaveBeenCalled()
})

test("rotating the same membership during the initial query discards the late flags", async () => {
  const first = Promise.withResolvers<Response>()
  const fetch = spyOn(globalThis, "fetch")
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(async () => Response.json({ features: { personalAgents: false } }))
  const read = currentOrgFeatureReader(client, orgId)
  const pending = read()
  writeDenSettings({ ...readDenSettings(), authToken: "changed" }, { persistBootstrap: false })
  first.resolve(Response.json({ features: { personalAgents: true } }))
  expect(await pending).toEqual({ personalAgents: false })
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("authorization")).toBe("Bearer changed")
  expect(fetch).toHaveBeenCalledTimes(2)
})
