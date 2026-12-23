import { afterAll, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { AutomationList, AutomationRunReceipt } from "@openwork/types/automations"
import { act } from "react"
import { createRoot } from "react-dom/client"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const { QueryClient, QueryClientProvider, timeoutManager } = await import("@tanstack/react-query")
const { readDenSettings, writeDenSettings } = await import("../src/app/lib/den")
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context")
const { useSessionAutomationRun } = await import("../src/react-app/domains/automations/use-session-automation-run")
const { AUTOMATIONS_FAST_POLL_MS } = await import("../src/react-app/domains/automations/use-automations")

const org = "org_01j00000000000000000000000"
const anotherOrg = "org_01j00000000000000000000001"
const name = "Check new library arrivals ".repeat(4).trim()
const selection = { workspaceId: "library", sessionId: "session-arrivals", sessionTitle: `Automation: ${name}`.slice(0, 120) }
const time = 1_800_000_000_000

function fixture(id: string, sessionId: string, workspaceId = selection.workspaceId): AutomationRunReceipt {
  const revisionId = `revision-${id}`
  const model = { providerId: "example-provider", modelId: "example-model" }
  return {
    automation: {
      id, name, organizationId: org, ownerMemberId: "example-member", state: "active", currentRevisionId: revisionId,
      nextDueAt: null, latestRunAt: time, needsAttentionReason: null, createdAt: time, updatedAt: time, archivedAt: null,
    },
    revision: {
      id: revisionId, automationId: id, version: 1, instructions: "Summarize this week's arrivals.",
      schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, model,
      maximumRuntimeMs: 60_000, digest: "test-fixture-digest", createdAt: time,
    },
    run: {
      id: `run-${id}`, automationId: id, revisionId, trigger: "scheduled", scheduledFor: time, idempotencyKey: id,
      status: "succeeded", leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attemptCount: 1, executionTarget: "desktop",
      executionThread: {
        id: `thread-${id}`, threadKind: "automation", executionLocation: "desktop", automationId: id,
        automationRunId: `run-${id}`, engineKind: "opencode", nativeThreadId: sessionId, workspaceId,
      },
      ...model, modelVariant: null, startedAt: time, finishedAt: time + 1000, error: null, resultSummary: "Three books arrived.",
      usage: { inputTokens: null, outputTokens: null, costMicros: null }, createdAt: time, updatedAt: time,
    },
    events: [],
  }
}

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 60 && !condition(); attempt++) {
    await act(async () => { await Bun.sleep(5) })
  }
  expect(condition()).toBe(true)
}

function setup(receipts: AutomationRunReceipt[], options: {
  latest?: AutomationRunReceipt
  receiptError?: boolean
} = {}) {
  const originalSettings = readDenSettings()
  const useOrg = (organizationId: string) => writeDenSettings({
    baseUrl: "https://den.example.test", apiBaseUrl: "https://den.example.test", authToken: "fixture-session", activeOrgId: organizationId,
  }, { persistBootstrap: false })
  useOrg(org)
  const requests: string[] = []
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const pathname = new URL(String(url)).pathname.replace(/^\/api\/den\//, "/")
    requests.push(pathname)
    if (new Headers(init?.headers).get("x-openwork-org-id") !== org) return Response.json({ items: [], nextCursor: null })
    if (pathname === "/v1/automations") {
      const items: AutomationList["items"] = receipts.map(({ automation, revision }) => ({
        automation, revision, latestRun: options.latest?.automation.id === automation.id ? options.latest.run : null,
      }))
      return Response.json({ items, nextCursor: null })
    }
    const history = receipts.find(({ automation }) => pathname === `/v1/automations/${automation.id}/runs`)
    if (history) return Response.json({ items: options.latest === history ? [] : [history.run], nextCursor: null })
    const receipt = receipts.find(({ run }) => pathname === `/v1/automation-runs/${run.id}`)
    return receipt && !options.receiptError ? Response.json(receipt) : Response.json({}, { status: 404 })
  })
  const cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const root = createRoot(document.createElement("div"))
  const seen: (AutomationRunReceipt | null)[] = []
  function Probe(props: Parameters<typeof useSessionAutomationRun>[0]) {
    seen.push(useSessionAutomationRun(props))
    return null
  }
  return {
    cache, requests, seen, useOrg,
    current: () => seen.at(-1),
    render: (props: Partial<typeof selection> = {}, ready = true) => act(async () => {
      root.render(<QueryClientProvider client={cache}>
        <DenAuthContext.Provider value={{ status: ready ? "signed_in" : "checking", user: null, verifiedIdentity: null, isSignedIn: ready, error: null, refresh: async () => {} }}>
          <Probe {...selection} {...props} />
        </DenAuthContext.Provider>
      </QueryClientProvider>)
    }),
    async close() {
      await act(async () => root.unmount())
      cache.clear()
      fetch.mockRestore()
      writeDenSettings(originalSettings, { persistBootstrap: false })
    },
  }
}

test("finds the exact desktop chat among every automation with the same truncated title", async () => {
  const match = fixture("second", selection.sessionId)
  const app = setup([fixture("first", "other-session"), match])
  try {
    await app.render()
    await until(() => app.current()?.run.id === match.run.id)
    expect(app.requests).toContain("/v1/automations/first/runs")
    const firstReceipt = app.current()
    await app.render()
    expect(app.current()).toBe(firstReceipt)
  } finally { await app.close() }
})

test("finds the list's latest run even when the current automation name changed", async () => {
  const match = fixture("renamed", selection.sessionId)
  match.automation.name = "Library updates"
  const app = setup([match], { latest: match })
  try {
    await app.render()
    await until(() => app.current()?.run.id === match.run.id)
    expect(app.requests).toEqual(["/v1/automations", "/v1/automation-runs/run-renamed"])
  } finally { await app.close() }
})

for (const { description, record } of [
  { description: "a different session", record: fixture("different-session", "another-session") },
  { description: "a different workspace", record: fixture("different-workspace", selection.sessionId, "other-workspace") },
]) {
  test(`an identical title with ${description} is not identified as a run`, async () => {
    const app = setup([record])
    try {
      await app.render()
      await until(() => app.cache.getQueryState(["den", "automations", org, "runs", record.automation.id])?.status === "success")
      expect(app.current()).toBeNull()
      expect(app.requests).toEqual(["/v1/automations", `/v1/automations/${record.automation.id}/runs`])
    } finally { await app.close() }
  })
}

test("makes no requests while Den is not ready or the title has no automation prefix", async () => {
  const match = fixture("quiet", selection.sessionId)
  const app = setup([match])
  try {
    await app.render({}, false)
    await app.render({ sessionTitle: "Library notes" })
    expect(app.current()).toBeNull()
    expect(app.requests).toEqual([])
  } finally { await app.close() }
})

test("switching chats or organizations never renders the previous receipt", async () => {
  const first = fixture("first", selection.sessionId)
  const second = fixture("second", "session-second")
  const app = setup([first, second])
  try {
    await app.render()
    await until(() => app.current()?.run.id === first.run.id)
    let start = app.seen.length
    await app.render({ sessionId: "session-second" })
    await until(() => app.current()?.run.id === second.run.id)
    expect(app.seen.slice(start).some(receipt => receipt?.run.id === first.run.id)).toBe(false)
    start = app.seen.length
    app.useOrg(anotherOrg)
    await app.render({ sessionId: "session-second" })
    await until(() => app.cache.getQueryState(["den", "automations", anotherOrg, "list"])?.status === "success")
    expect(app.seen.slice(start).every(receipt => receipt === null)).toBe(true)
  } finally { await app.close() }
})

test("reuses existing list, run history, and receipt cache entries without another request", async () => {
  const { automation, revision, run, events } = fixture("cached", selection.sessionId)
  const app = setup([])
  try {
    const prefix = ["den", "automations", org]
    app.cache.setQueryData([...prefix, "list"], { items: [{ automation, revision, latestRun: null }], nextCursor: null })
    app.cache.setQueryData([...prefix, "runs", automation.id], { items: [run], nextCursor: null })
    const receipt = app.cache.setQueryData([...prefix, "receipt", run.id], { automation, revision, run, events })
    await app.render()
    expect(app.current()).toBe(receipt)
    expect(app.requests).toEqual([])
  } finally { await app.close() }
})

test("a receipt error quietly leaves the chat unidentified", async () => {
  const match = fixture("unavailable", selection.sessionId)
  const app = setup([match], { receiptError: true })
  try {
    await app.render()
    await until(() => app.cache.getQueryState(["den", "automations", org, "receipt", match.run.id])?.status === "error")
    expect(app.current()).toBeNull()
  } finally { await app.close() }
})

test("polls the active receipt at the usual cadence and stops once it settles", async () => {
  const intervals = new Map<number, { run: () => void; delay: number }>()
  let id = 0
  const setPoll = spyOn(timeoutManager, "setInterval").mockImplementation((run, delay) => {
    intervals.set(++id, { run, delay })
    return id
  })
  const clearPoll = spyOn(timeoutManager, "clearInterval").mockImplementation(timer => {
    if (typeof timer === "number") intervals.delete(timer)
  })
  const match = fixture("active", selection.sessionId)
  match.run.status = "running"
  match.run.finishedAt = null
  const app = setup([match])
  try {
    await app.render()
    await until(() => app.current()?.run.status === "running")
    expect([...intervals.values()].map(timer => timer.delay)).toEqual([AUTOMATIONS_FAST_POLL_MS])
    const [poll] = intervals.values()
    if (!poll) throw new Error("Expected an active receipt poll")
    match.run.status = "succeeded"
    match.run.finishedAt = time + 1000
    await act(async () => poll.run())
    await until(() => app.current()?.run.status === "succeeded")
    expect(intervals.size).toBe(0)
    expect(app.requests.filter(path => path === `/v1/automation-runs/${match.run.id}`)).toHaveLength(2)
  } finally {
    await app.close()
    setPoll.mockRestore()
    clearPoll.mockRestore()
  }
})
