import assert from "node:assert/strict"
import test from "node:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { installDashboardHost, replaceDashboardLocation } from "./dashboard-host"

test("standalone replacements let Next synchronize search parameters without replaying its internal state", async () => {
  GlobalRegistrator.register({ url: "https://den.example.test/dashboard/computers" })
  try {
    const url = new URL(window.location.href)
    url.searchParams.set("tab", "cloud")
    url.searchParams.set("search", "fixture")
    window.history.replaceState({ __NA: true }, "", window.location.href)
    replaceDashboardLocation(url)
    assert.equal(window.location.search, "?tab=cloud&search=fixture")
    assert.equal(window.history.state, null)
  } finally {
    await GlobalRegistrator.unregister()
  }
})

test("embedded replacements leave the browser history to the host", () => {
  const location = () => new URL("https://den.example.test/dashboard/members/teams?editTeam=team#members")
  const changes: [string, boolean][] = []
  const close = installDashboardHost({
    organizationId: "example", scopeKey: "visit", location,
    navigate: (href, replace) => changes.push([href, replace]),
    request: async () => assert.fail("replacing a URL should not send a request"),
  })
  try {
    const url = location()
    url.searchParams.delete("editTeam")
    replaceDashboardLocation(url)
    assert.deepEqual(changes, [["/dashboard/members/teams#members", true]])
  } finally {
    close()
  }
})
