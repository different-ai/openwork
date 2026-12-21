import assert from "node:assert/strict"
import test from "node:test"
import { installDashboardHost, standaloneDashboardPrefetch } from "./dashboard-host"

test("only standalone Den eagerly prefetches on hover or focus", () => {
  const requests: string[] = []
  const hover = standaloneDashboardPrefetch(() => requests.push("plugin"))
  const focus = standaloneDashboardPrefetch(() => requests.push("catalog"))
  hover()
  focus()
  assert.deepEqual(requests, ["plugin", "catalog"])
  requests.length = 0
  const close = installDashboardHost({
    organizationId: "example", scopeKey: "visit",
    location: () => new URL("https://den.example.test/dashboard/plugins"),
    navigate: () => assert.fail("prefetch should not navigate"),
    request: async () => assert.fail("prefetch belongs to the app"),
  })
  try {
    hover()
    focus()
    assert.deepEqual(requests, [])
  } finally {
    close()
  }
  hover()
  assert.deepEqual(requests, [])
})
