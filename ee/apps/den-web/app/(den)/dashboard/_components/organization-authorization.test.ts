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
