import assert from "node:assert/strict"
import { test } from "node:test"
import { installDashboardHost, type DashboardHost } from "./dashboard-host"
import { DenRequestCanceledError, DenRequestTimeoutError, requestResponse } from "./den-flow"
import { markFeatureUsed } from "./feature-usage"

function host(scopeKey: string, request: DashboardHost["request"]): DashboardHost {
  return { organizationId: scopeKey, scopeKey, request, location: () => new URL("https://example.test/dashboard"), navigate: () => assert.fail() }
}

test("the directory keeps its own deadline and caller cancellation", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
    }))
  const controller = new AbortController()
  const stalled = requestResponse("/v1/plugins", { signal: controller.signal }, 10)
  const release = setTimeout(() => controller.abort(), 500)
  try {
    await assert.rejects(stalled, DenRequestTimeoutError)
    assert.equal(controller.signal.aborted, false)
    const canceled = requestResponse("/v1/plugins", { signal: controller.signal }, 1000)
    controller.abort()
    await assert.rejects(canceled, DenRequestCanceledError)
    assert.equal(fetch.mock.callCount(), 2)
  } finally {
    clearTimeout(release)
  }
})

test("embedded tool writes keep an unknown outcome on timeout without replay", async () => {
  let posts = 0
  const close = installDashboardHost(host("tools", async () => {
    posts++
    throw new DOMException("Request timed out.", "TimeoutError")
  }))
  try {
    await assert.rejects(requestResponse("/v1/mcp-connections/example/tools/call", { method: "POST" }, 100),
      error => error instanceof DenRequestTimeoutError && error.outcome === "unknown")
    assert.equal(posts, 1)
  } finally {
    close()
  }
})

test("pending feature usage and deduplication belong to the initiating visit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} })
  t.after(() => { Reflect.deleteProperty(globalThis, "window") })
  const sent: string[] = []
  const begin = (key: string) => installDashboardHost(host(key, async () => {
    sent.push(key)
    return Response.json({})
  }))
  const first = begin("first")
  markFeatureUsed("computers")
  first()
  const second = begin("second")
  try {
    t.mock.timers.tick(2100)
    assert.deepEqual(sent, [])
    markFeatureUsed("computers")
    markFeatureUsed("computers")
    t.mock.timers.tick(2100)
    assert.deepEqual(sent, ["second"])
  } finally {
    second()
  }
})
