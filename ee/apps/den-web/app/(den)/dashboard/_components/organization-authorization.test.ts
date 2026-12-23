import { strict as assert } from "node:assert"
import { test } from "node:test"
import { installDashboardHost } from "../../_lib/dashboard-host"
import { navigateMcpAuthorization, openMcpAuthorizationTab } from "./mcp-authorization-url"
import { pollMcpAuthorization } from "./mcp-account-authorization-state"

test("hosted authorization opens only a verified provider URL and waits for a scoped read", async () => {
  const urls: string[] = []
  const close = installDashboardHost({
    organizationId: "current",
    scopeKey: "visit",
    location: () => new URL("https://den.example.test/dashboard/mcp-connections"),
    navigate: href => urls.push(href),
    request: async () => assert.fail("the browser receives no settings request"),
  })
  try {
    const tab = openMcpAuthorizationTab({ connectionId: "connection", connectionName: "Sample" })
    assert.equal(tab, null)
    assert.throws(() => navigateMcpAuthorization(tab, "javascript:void(0)"))
    assert.throws(() => navigateMcpAuthorization(tab, "http://provider.example.test/auth"))
    assert.deepEqual(urls, [])
    navigateMcpAuthorization(tab, "https://provider.example.test/auth")
    assert.deepEqual(urls, ["https://provider.example.test/auth"])
    const poll = (connected: boolean, now: number) => pollMcpAuthorization({
      authorizationWindow: tab, startedAt: 10, timeoutMs: 20, now: () => now,
      readConnected: async () => connected,
    })
    assert.equal(await poll(false, 12), "pending")
    assert.equal(await poll(true, 15), "connected")
    assert.equal(await poll(false, 31), "timeout")
  } finally {
    close()
  }
})

test("provider returns reconcile once only in the same visit and destination", async () => {
  const { openDashboardAuthorization, openDashboardPopup } = await import("../../_lib/dashboard-host")
  const target = new EventTarget()
  const previous = Reflect.get(globalThis, "window")
  Reflect.set(globalThis, "window", target)
  let page = "/dashboard/cloud-coding"
  const urls: string[] = []
  const close = installDashboardHost({
    organizationId: "current", scopeKey: "visit",
    location: () => new URL(page, "https://den.example.test"),
    navigate: href => urls.push(href),
    request: async () => assert.fail("return is initiated by the app"),
  })
  const url = "https://provider.example.test/auth"
  let checks = 0
  const reload = async () => { checks += 1 }
  const focus = () => target.dispatchEvent(new Event("focus"))
  try {
    assert.throws(() => openDashboardAuthorization("javascript:void(0)", reload))
    assert.throws(() => openDashboardAuthorization("https://user:password@provider.example.test", reload))
    openDashboardPopup(url)
    openDashboardAuthorization(url, reload)
    assert.deepEqual(urls, [url, url])
    assert.equal(checks, 0)
    focus()
    focus()
    assert.equal(checks, 1)
    openDashboardAuthorization(url, reload)
    page = "/dashboard/plugins"
    focus()
    assert.equal(checks, 1)
    openDashboardAuthorization(url, reload)
    close()
    focus()
    assert.equal(checks, 1)
  } finally {
    close()
    if (previous === undefined) Reflect.deleteProperty(globalThis, "window")
    else Reflect.set(globalThis, "window", previous)
  }
})
