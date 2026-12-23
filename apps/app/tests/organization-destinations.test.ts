import { expect, mock, test } from "bun:test"
import { openOrganizationPage } from "../src/react-app/infra/organization-navigation"

const origin = "https://den.example.test"
const external = mock((_url: string) => {})
const allowed = (path: string) => path !== "billing"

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
