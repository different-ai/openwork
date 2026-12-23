import { expect, spyOn, test } from "bun:test"
import * as den from "../src/app/lib/den"
import type { RemoteThreadStart } from "../src/lib/remote-session-thread"
import {
  setRemoteSessionLiveSync,
  useRemoteThreadStore,
} from "../src/react-app/domains/session/remote-threads/remote-thread-store"

const baseUrl = "https://den.example.test"
const organizationId = "org_test"
const sessionId = "ses_" + "a".repeat(32)
const commandId = "rsc_legacy"
const cloud: RemoteThreadStart = {
  cloudChat: true,
  key: `cloud:${sessionId}`,
  ref: { sessionId },
  toolCallId: "cloud-test",
  title: "Cloud test",
  prompt: null,
  target: "cloud",
  sessionId,
  workspaceId: null,
  computerId: null,
}
const legacy: RemoteThreadStart = {
  ...cloud,
  cloudChat: false,
  key: `command:${commandId}`,
  ref: { commandId },
  target: "desktop",
  sessionId: null,
}

for (const liveSync of [false, true]) {
  test(`Cloud chat status avoids the legacy runner when live sync is ${liveSync}`, async () => {
    const settings = spyOn(den, "readDenSettings").mockReturnValue({
      baseUrl, apiBaseUrl: baseUrl, authToken: "local-fixture", activeOrgId: organizationId,
      activeOrgSlug: null, activeOrgName: null,
    })
    const cloudRequest = Promise.withResolvers<unknown>()
    const legacyRequest = Promise.withResolvers<unknown>()
    const releaseLegacy = Promise.withResolvers<void>()
    const unavailable = () => Response.json({ error: "unavailable" }, { status: 401 })
    const requests: string[] = []
    const network = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      requests.push(path)
      if (path !== "/v1/remote-sessions/status") return new Response(null, { status: 404 })
      const body = await request.json()
      if (body?.threads?.some((thread: { sessionId?: string }) => thread.sessionId === sessionId)) {
        cloudRequest.resolve(body)
      } else {
        legacyRequest.resolve(body)
        await releaseLegacy.promise
      }
      return unavailable()
    })
    const store = useRemoteThreadStore.getState()
    const stops: (() => void)[] = []
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => reject(new Error(`Missing status request: ${requests.join(", ")}`)), 500)
    })
    try {
      setRemoteSessionLiveSync(liveSync)
      const watch = (start: RemoteThreadStart) => store.watch(start, { organizationId, startedAt: null })
      stops.push(watch(legacy))
      if (!liveSync) expect(await Promise.race([legacyRequest.promise, deadline])).toMatchObject({ threads: [{ commandId }], waitMs: 0 })
      stops.push(watch(cloud))
      expect(await Promise.race([cloudRequest.promise, deadline])).toEqual({ cloudChat: true, threads: [{ sessionId }], waitMs: 0, includePendingDetail: true })
      if (liveSync) expect(requests).toContain("/v1/remote-sessions/stream")
      else expect(await legacyRequest.promise).not.toHaveProperty("cloudChat")
      expect(requests.filter(path => path === "/v1/remote-sessions/status")).toHaveLength(liveSync ? 1 : 2)
    } finally {
      for (const stop of stops) stop()
      store.clearAll()
      releaseLegacy.resolve()
      setRemoteSessionLiveSync(false)
      await new Promise(resolve => setTimeout(resolve, 0))
      clearTimeout(deadlineTimer)
      settings.mockRestore()
      network.mockRestore()
    }
  }, 2_000)
}

test("Cloud computer client scopes requests and validates the binding and directory results", async () => {
  const client = den.createDenClient({ baseUrl, apiBaseUrl: baseUrl, token: "local-fixture" })
  const computer = { id: "laptop", label: "Laptop", online: true, folder: "/shared" }
  const unbound = { computerId: null, revision: null, label: null, folder: null }
  const bound = { computerId: computer.id, revision: "rev1", label: computer.label, folder: computer.folder }
  const requests: { method: string; path: string; organization: string | null; body: unknown }[] = []
  const network = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    requests.push({ method: request.method, path, organization: request.headers.get("x-openwork-org-id"), body: request.body ? await request.json() : null })
    if (path === "/v1/cloud/chats/computers") return Response.json({ computers: [computer] })
    if (path.endsWith("/invalid/computer")) return Response.json({ revision: 42 })
    return Response.json(request.method === "PUT" ? bound : unbound)
  })
  try {
    expect(await client.listCloudChatComputers(organizationId)).toEqual({ computers: [computer] })
    expect(await client.getCloudChatBinding(organizationId, sessionId)).toEqual(unbound)
    const selection = { computerId: computer.id, revision: null }
    expect(await client.setCloudChatBinding(organizationId, sessionId, selection)).toEqual(bound)
    expect(requests).toEqual([
      { method: "GET", path: "/v1/cloud/chats/computers", organization: organizationId, body: null },
      { method: "GET", path: `/v1/cloud/chats/${sessionId}/computer`, organization: organizationId, body: null },
      { method: "PUT", path: `/v1/cloud/chats/${sessionId}/computer`, organization: organizationId, body: selection },
    ])
    await expect(client.getCloudChatBinding(organizationId, "invalid")).rejects.toThrow()
  } finally {
    network.mockRestore()
  }
})
