import { computerSettingsRoute, type DenOrgContext } from "../../../apps/den-web/app/(den)/_lib/den-org"
import { desktopPolicyScreenRemoved } from "../../../apps/den-web/app/(den)/dashboard/_lib/desktop-policy-screen-rollout"
import { membersSectionRedirect } from "../../../apps/den-web/app/(den)/dashboard/_lib/members-section"
import { permissions } from "./access"
import { isPage, pagePatterns, type Inputs, type Page } from "./pages"

export const aliases = new Map([
  ["advanced", "marketplaces"],
  ["agent-permissions", "members/teams/everyone?tab=agents"],
  ["agent-permissions/new", "members/teams"],
  ["agent-permissions/[scopeId]", "members/teams/[scopeId]?tab=agents"],
  ["gateway-providers", "ai-gateway?tab=ai-providers"],
  ["inference", "ai-gateway?tab=openwork-models"],
  ["integrations", "plugins?view=sources"],
  ["manage-members", "members"],
  ["script-runs", "analytics/workflow-runs"],
  ["workflow-runs", "analytics/workflow-runs"],
  ["skills", "plugins"],
  ["skills/new", "plugins"],
  ["skills/[skillId]", "plugins"],
  ["skills/[skillId]/edit", "plugins"],
  ["sso", "auth-security?tab=sso"],
  ["scim", "auth-security?tab=scim"],
])

export const hosted = new Set(["billing/stripe/checking", "cloud-coding/github/callback", "onboarding", "onboarding/tools", "onboarding/people"])
const billingReturns = [
  "members", "billing", "ai-gateway", "auth-security", "sso", "scim", "org-settings", "brand-appearance",
  "analytics", "analytics/workflow-runs", "audit-logs", "desktop-policies", "desktop-policies/[desktopPolicyId]",
]
const computerKeys = new Set(["device", "availability", "instancePage", "stale"])
const publicKeys = new Set("tab view step setup new remove team teamId memberId ownerId editTeam provider marketplaceId component import start connectorInstanceId connectorAccountId connection mode from connectionId quickAdd plan checkout addPeople returnTo older page computer days kind sort direction deleted policyId".split(" "))

export function matchPath(suffix: string, patterns: Iterable<string>) {
  const parts = suffix.split("/")
  for (const pattern of patterns) {
    const keys = pattern.split("/")
    if (parts.length !== keys.length) continue
    const params: Record<string, string> = {}
    if (keys.every((key, i) => {
      if (!key.startsWith("[")) return key === parts[i]
      if (!/^[a-zA-Z0-9_.:@~-]{1,256}$/.test(parts[i]) || parts[i] === "." || parts[i] === "..") return false
      params[key.slice(1, -1)] = parts[i]
      return true
    })) return { pattern, params }
  }
  return null
}

export function privateFields(url: URL) {
  const setup = url.pathname.startsWith("/dashboard/mcp-connections/new/")
  const result: Record<string, string> = {}
  const name = url.searchParams.get("name")
  if ((setup || url.pathname === "/dashboard/plugins") && name && name.length <= 512) result.name = name
  const search = url.searchParams.get("search")
  if (url.pathname === "/dashboard/computers" && search) result.search = search.slice(0, 160)
  const raw = url.searchParams.get("url")
  if (setup && raw && raw.length <= 4096 && URL.canParse(raw)) {
    const target = new URL(raw)
    if (["https:", "http:"].includes(target.protocol) && !target.username && !target.password) result.url = raw
  }
  return result
}

function safeSearch(source: URLSearchParams, suffix: string) {
  const result = new URLSearchParams()
  for (const key of new Set(source.keys())) {
    const drilldown = suffix === "analytics/library" && (key === "item" || key === "member")
    const computerFilter = suffix === "computers" && computerKeys.has(key)
    if (!drilldown && !computerFilter && !publicKeys.has(key)) continue
    const values = source.getAll(key)
    if (values.length > 1 && !["quickAdd", "remove", "connectorInstanceId", "connectorAccountId", "team"].includes(key)) continue
    for (const value of values.slice(0, key === "team" ? 2 : 1)) {
      if (key === "returnTo") {
        if (suffix !== "billing" || !value.startsWith("/dashboard/") || !matchPath(value.slice(11), billingReturns)) continue
      } else if (!/^[\w.:@~-]{1,256}$/.test(value)) continue
      if (drilldown && !/^[\w-]{1,64}$/.test(value)) continue
      if (key === "instancePage" && !/^[1-9]\d{0,2}$/.test(value)) continue
      if (key === "stale" && value !== "include") continue
      if (key === "addPeople" && !/^\d{1,5}$/.test(value)) continue
      result.append(key, value)
    }
  }
  return result
}

export function canonical(url: URL, context: DenOrgContext) {
  for (const hint of ["organizationId", "orgId", "org"]) {
    const values = url.searchParams.getAll(hint)
    if (values.some(id => id !== context.organization.id)) return null
  }
  let suffix = url.pathname.replace(/^\/dashboard\/?/, "").replace(/\/$/, "")
  let search = safeSearch(url.searchParams, suffix)
  const hash = /^#[\w-]{1,96}$/.test(url.hash) ? url.hash : ""
  const alias = matchPath(suffix, aliases.keys())
  if (alias) {
    const [target, query] = (aliases.get(alias.pattern) ?? "").split("?")
    suffix = target.replace("[scopeId]", alias.params.scopeId ?? "")
    for (const [key, value] of new URLSearchParams(query)) search.set(key, value)
  }
  if (suffix === "members") {
    const target = membersSectionRedirect({ section: "members", tab: search.get("tab"), editTeam: search.get("editTeam"), search: search.toString() }, { teams: "members/teams", roles: "members/roles" })
    if (target) return "/dashboard/" + target
  }
  if (suffix === "org-settings" && ["#sandboxes", "#computers"].includes(hash)) {
    const target = computerSettingsRoute(context, permissions(context))
    if (target) return target + hash
  }
  if (suffix === "mcp-connections" && search.get("quickAdd")) {
    suffix += "/new/" + search.get("quickAdd")
    search.delete("quickAdd")
  }
  if (suffix === "ai-gateway" && search.get("tab") === "auto-router") search.set("tab", "ai-providers")
  if (/^desktop-policies(\/|$)/.test(suffix) && desktopPolicyScreenRemoved(context)) return "/dashboard/members/teams"
  if (!matchPath(suffix, pagePatterns)) return null
  return "/dashboard/" + suffix + (search.size ? "?" + search.toString() : "") + hash
}

export type Destination = { page: Page; input: Inputs; url: URL }

export function destination(url: URL): Destination | null {
  const match = matchPath(url.pathname.slice("/dashboard/".length), pagePatterns)
  if (!match || !isPage(match.pattern)) return null
  return { page: match.pattern, input: { params: match.params, search: Object.fromEntries(url.searchParams) }, url }
}

export function needsDirectory(page: Page) {
  return !["org-settings", "capabilities", "diagnostics", "api-keys", "brand-appearance", "billing", "billing/invoices", "computers", "deployments", "deployments/[deploymentId]", "config", "cloud-coding/link"].includes(page)
}
