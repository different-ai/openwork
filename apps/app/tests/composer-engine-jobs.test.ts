import { afterEach, expect, jest, mock, test } from "bun:test"
import type { OpencodeEvent } from "../src/app/types"
import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter"
import { useBackgroundJobStore } from "../src/react-app/domains/session/status/background-job-store"
import { createWorkspaceSessionAttentionSelector, sessionAttentionSidebarStatus } from "../src/react-app/domains/session/status/session-attention"
import { useBackgroundShellStore } from "../src/react-app/domains/session/status/background-shell-store"
import { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest, __releaseWorkspaceSessionSyncForTest, refreshWorkspaceRunningJobs } from "../src/react-app/domains/session/sync/session-sync"

const owner = "ses_parent"
const unrelated = "ses_other"
const common = { sessionID: owner, status: "running", time: { started: 1000 } }
const jobs = [
  { ...common, id: "cm_script", kind: "codemode", title: "Code Mode script" },
  { ...common, id: "sh_render", kind: "shell", command: "render", shellID: "sh_render" },
  { ...common, id: "job_img", kind: "image", path: "diagram.png" },
  { ...common, id: "job_video", kind: "video", path: "demo.mp4" },
  { ...common, id: "ses_helper", kind: "subagent", childSessionID: "ses_helper", agent: "general", description: "Review notes" },
]
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function engine() {
  const requests: Request[] = []
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (request: Request) => {
    requests.push(request)
    return request.method === "GET" ? Response.json({ data: [
      ...jobs, { ...jobs[0], sessionID: unrelated, id: "cm_other" }, { ...jobs[0], id: "cm_done", status: "completed" },
    ] }) : new Response(null, { status: 204 })
  } })
  return { client: createClientV2("http://localhost/w/ws/opencode2", "/workspace", {}), requests }
}

test("the composer can recover every running job kind belonging to the open chat", async () => {
  const { client, requests } = engine()
  expect((await client.listRunningJobs(owner)).data?.map(job => job.id)).toEqual(jobs.map(job => job.id))
  expect(new URL(requests[0]!.url).searchParams.get("sessionID")).toBe(owner)
  expect(new URL(requests[0]!.url).searchParams.get("status")).toBe("running")
})

test("job events preserve owner invalidation and include the job when the engine supplies it", () => {
  const event = (info: unknown) => translateV2Event({ type: "experimental.job.updated", data: { info } }, createV2EventTranslationState())
  expect(event({ sessionID: owner })).toEqual([{ type: "experimental.job.updated", properties: { sessionID: owner } }])
  for (const status of ["running", "completed"]) {
    const info = { ...jobs[0], status }
    expect(event(info)).toEqual([{ type: "experimental.job.updated", properties: { sessionID: owner, info } }])
  }
})

test("stopping a script verifies its owner and cancels only that job", async () => {
  const { client, requests } = engine()
  await expect(client.cancelRunningJob(owner, "cm_other")).rejects.toThrow()
  expect(requests.map(request => request.method)).toEqual(["GET"])
  expect((await client.cancelRunningJob(owner, "cm_script")).response.status).toBe(204)
  expect(requests.map(request => request.method)).toEqual(["GET", "GET", "POST"])
  expect(new URL(requests[2]!.url).pathname).toEndWith("/api/experimental/job/cm_script/cancel")
})

test("a workspace job list recovers running jobs for open and unopened conversations", async () => {
  const { client, requests } = engine()
  const { data } = await client.listRunningWorkspaceJobs()
  expect(data?.map(({ sessionId, job }) => [sessionId, job.id])).toEqual([
    ...jobs.map(job => [owner, job.id]), [unrelated, "cm_other"],
  ])
  expect(new URL(requests[0]!.url).searchParams.get("sessionID")).toBeNull()
  expect(new URL(requests[0]!.url).searchParams.get("status")).toBe("running")
})

test("workspace sync recovers, refreshes and clears jobs without a mounted conversation", async () => {
  const input = { workspaceId: "ws_jobs", baseUrl: "http://localhost/w/ws_jobs/opencode2", openworkToken: "token" }
  const dispose = __createWorkspaceSessionSyncForTest(input)
  const current = () => useBackgroundJobStore.getState().jobsByWorkspaceId[input.workspaceId] ?? []
  const select = createWorkspaceSessionAttentionSelector()
  const sessions = [{ id: owner }, { id: unrelated }, { id: "ses_child", parentID: owner }]
  const sidebar = (id: string) => {
    const attention = select(sessions, { jobs: current() }).get(id)
    return attention && sessionAttentionSidebarStatus(attention)
  }
  const update = (sessionID: string) => __applySessionSyncEventForTest(input, { type: "experimental.job.updated", properties: { sessionID } })
  let listed = [{ ...jobs[0], sessionID: "ses_child" }, { ...jobs[2], sessionID: unrelated }]
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async () => Response.json({ data: listed }) })
  try {
    await refreshWorkspaceRunningJobs(input)
    expect(sidebar(owner)).toBe("thinking")
    expect(sidebar(unrelated)).toBe("thinking")

    const refreshed = Promise.withResolvers<void>()
    const unsubscribe = useBackgroundJobStore.subscribe(() => {
      if (!current().some(({ sessionId }) => sessionId === "ses_child")) refreshed.resolve()
    })
    try {
      listed = listed.filter(({ sessionID }) => sessionID !== "ses_child")
      update("ses_child")
      await refreshed.promise
    } finally {
      unsubscribe()
    }
    expect(sidebar(owner)).toBe("idle")
    expect(sidebar(unrelated)).toBe("thinking")

    const oldRead = Promise.withResolvers<Response>()
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: () => oldRead.promise })
    const stale = refreshWorkspaceRunningJobs(input)
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: async () => Response.json({ data: [] }) })
    __applySessionSyncEventForTest(input, { type: "session.deleted", properties: { sessionID: unrelated } })
    expect(sidebar(unrelated)).toBe("idle")
    oldRead.resolve(Response.json({ data: listed }))
    await stale
    expect(sidebar(unrelated)).toBe("idle")
  } finally {
    dispose()
  }
})

const backgroundSync = { workspaceId: "ws_background_jobs", baseUrl: "http://localhost/w/ws_background_jobs/opencode2", openworkToken: "token" }
const runningJobs = () => useBackgroundJobStore.getState().jobsByWorkspaceId[backgroundSync.workspaceId]
const runningShells = () => useBackgroundShellStore.getState().booksByWorkspaceId[backgroundSync.workspaceId]?.running
const deliver = (event: OpencodeEvent) => __applySessionSyncEventForTest(backgroundSync, event)
function deliverJob(info: typeof jobs[number]) {
  deliver({ type: "experimental.job.updated", properties: { sessionID: info.sessionID, info } })
}

const startShell = () => deliver({ type: "shell.background.started", properties: { sessionID: owner, shellID: "sh_detached" } })
const finishShell = () => deliver({ type: "shell.background.finished", properties: { sessionID: owner, shellID: "sh_detached" } })

test("complete job events update synchronously without restarting or being overwritten by a workspace read", async () => {
  const dispose = __createWorkspaceSessionSyncForTest(backgroundSync)
  const response = Promise.withResolvers<Response>()
  const fetch = mock(() => response.promise)
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetch })
  try {
    const reading = refreshWorkspaceRunningJobs(backgroundSync)
    for (const job of jobs) deliverJob(job)
    const before = runningJobs()
    expect(before?.map(({ job }) => job.id)).toEqual(jobs.map(job => job.id))
    for (const job of jobs) deliverJob(job)
    expect(runningJobs()).toBe(before)

    deliverJob({ ...jobs[0], status: "completed" })
    expect(runningJobs()?.some(({ job }) => job.id === jobs[0].id)).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    response.resolve(Response.json({ data: [jobs[0]] }))
    await reading
    expect(runningJobs()?.map(({ job }) => job.id)).toEqual(jobs.slice(1).map(job => job.id))
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    dispose()
  }
})

test("a burst of owner-only job events coalesces into one trailing refresh without cancelling the current read", async () => {
  const dispose = __createWorkspaceSessionSyncForTest(backgroundSync)
  const response = Promise.withResolvers<Response>()
  let reads = 0
  const fetch = mock((_request: Request) => ++reads === 1 ? response.promise : Promise.resolve(Response.json({ data: [jobs[2]] })))
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetch })
  try {
    const reading = refreshWorkspaceRunningJobs(backgroundSync)
    for (let index = 0; index < 10; index += 1) {
      deliver({ type: "experimental.job.updated", properties: { sessionID: owner } })
    }
    expect(fetch).toHaveBeenCalledTimes(1)
    response.resolve(Response.json({ data: [jobs[0]] }))
    await reading
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0]?.[0].signal.aborted).toBe(false)
    expect(runningJobs()?.map(({ job }) => job.id)).toEqual([jobs[2].id])
    const before = runningJobs()
    await refreshWorkspaceRunningJobs(backgroundSync)
    expect(runningJobs()).toBe(before)
  } finally {
    dispose()
  }
})

test("an unviewed workspace keeps receiving completions until both its jobs and shells have settled", () => {
  jest.useFakeTimers()
  const dispose = __createWorkspaceSessionSyncForTest(backgroundSync)
  try {
    startShell()
    deliverJob(jobs[0])
    __releaseWorkspaceSessionSyncForTest(backgroundSync)
    jest.advanceTimersByTime(15_000)
    expect(runningShells()?.sh_detached).toBeDefined()
    expect(runningJobs()).toHaveLength(1)
    deliverJob({ ...jobs[0], status: "completed" })
    jest.advanceTimersByTime(15_000)
    expect(runningJobs()).toBeUndefined()
    expect(runningShells()?.sh_detached).toBeDefined()
    finishShell()
    jest.advanceTimersByTime(15_000)
    deliver({ type: "shell.background.started", properties: { sessionID: owner, shellID: "sh_after_disposal" } })
    deliverJob(jobs[0])
    expect(runningJobs()).toBeUndefined()
    expect(runningShells()).toEqual({})
  } finally {
    dispose()
    jest.useRealTimers()
  }
})

test("releasing V2 while switching to V1 clears that workspace's background state", () => {
  const disposeV2 = __createWorkspaceSessionSyncForTest(backgroundSync)
  const disposeV1 = __createWorkspaceSessionSyncForTest({ ...backgroundSync, baseUrl: "http://localhost/w/ws_background_jobs/opencode" })
  try {
    deliver({ type: "shell.background.started", properties: { sessionID: owner, shellID: "sh_switch" } })
    deliverJob(jobs[0])
    expect(runningShells()?.sh_switch).toBeDefined()
    expect(runningJobs()).toHaveLength(1)
    __releaseWorkspaceSessionSyncForTest(backgroundSync)
    expect(runningJobs()).toBeUndefined()
    expect(runningShells()).toEqual({})
  } finally {
    disposeV2()
    disposeV1()
  }
})

test("explicitly disposing the final V2 observer drops jobs and shells, but another V2 observer keeps them", () => {
  const dispose = __createWorkspaceSessionSyncForTest(backgroundSync)
  const disposeOther = __createWorkspaceSessionSyncForTest({ ...backgroundSync, baseUrl: "http://localhost:2/w/ws_background_jobs/opencode2" })
  try {
    deliverJob(jobs[0])
    deliver({ type: "shell.background.started", properties: { sessionID: owner, shellID: "sh_explicit" } })
    dispose()
    expect(runningJobs()).toHaveLength(1)
    expect(runningShells()?.sh_explicit).toBeDefined()
    disposeOther()
    expect(runningJobs()).toBeUndefined()
    expect(runningShells()).toEqual({})
  } finally {
    dispose()
    disposeOther()
  }
})
