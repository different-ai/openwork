import { expect, mock, test } from "bun:test"
import { connectorSetupDestination, openOrganizationPage } from "../src/react-app/infra/organization-navigation"
import { denLibraryDestination } from "../src/react-app/domains/settings/open-in-den"

test("a skill and its connector open the same plugin, including the member fallback", () => {
  for (const id of ["openwork-connect://collection/plg_notes/skill", "openwork-connect:plg_notes:object:tool", "marketplace:installed:plg_notes"]) {
    expect(denLibraryDestination({ id })).toEqual({
      admin: "plugins/plg_notes",
      library: "/dashboard/library/plugins/plg_notes",
    })
  }
  expect(denLibraryDestination({ id: "org-mcp:emc_notes" })?.library).toBe("/dashboard/library/connectors/emc_notes")
  expect(denLibraryDestination({ id: "/local/skill" })).toBeNull()
})

const origin = "https://den.example.test"
const external = mock((_url: string) => {})
const allowed = (path: string) => path !== "billing"

test("suite setup opens the exact authorized Admin page without starting browser sign-in", () => {
  const open = mock((_path?: string) => {})
  const browser = mock((_url: string) => {})
  const navigation = { allowed: (path: string) => path.startsWith("mcp-connections/new/"), open }
  for (const id of ["google-workspace", "microsoft-365"]) {
    const setup = connectorSetupDestination(navigation, origin, origin, id, browser)
    expect(setup?.internal).toBe(true)
    setup?.open()
    expect(open).toHaveBeenCalledWith(`mcp-connections/new/${id}`)
  }
  expect(browser).not.toHaveBeenCalled()
  expect(connectorSetupDestination(navigation, origin, origin, "..", browser)).toBeNull()
  connectorSetupDestination(null, origin, origin, "google-workspace", browser)?.open()
  connectorSetupDestination(navigation, origin, "https://other.example.test", "google-workspace", browser)?.open()
  expect(open).toHaveBeenCalledTimes(2)
  expect(browser.mock.calls).toEqual([[origin + "/dashboard/mcp-connections/new/google-workspace"],
    ["https://other.example.test/dashboard/mcp-connections/new/google-workspace"]])
})

test("contextual management actions preserve the old external target until authorized for this server", () => {
  const actions: string[] = []
  const navigation = { allowed, open: (path = "") => actions.push(path) }
  const close = () => actions.push("close")
  openOrganizationPage(null, origin, external, origin, "members", close)
  openOrganizationPage(navigation, origin, external, origin, "billing", close)
  openOrganizationPage(navigation, origin, external, "https://other.example.test", "gatewayProviders", close)
  expect(actions).toEqual([])
  expect(external.mock.calls).toEqual([
    [origin + "/dashboard/members"],
    [origin + "/dashboard/billing"],
    ["https://other.example.test/dashboard/ai-gateway?tab=ai-providers"],
  ])
  openOrganizationPage(navigation, origin, external, origin, "members", close)
  openOrganizationPage(navigation, origin, external, origin, "gatewayProviders")
  openOrganizationPage(navigation, origin, external, origin, "gatewayLimits")
  openOrganizationPage(navigation, origin, external, origin, { providerId: "ipr_example" })
  expect(actions).toEqual(["close", "members", "ai-gateway?tab=ai-providers", "ai-gateway?tab=limits", "ai-gateway/providers/ipr_example"])
})
