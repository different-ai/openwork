import type { ReactNode } from "react"

export type Inputs = {
  params: Record<string, string>
  search: Record<string, string>
}

type Load = (input: Inputs) => Promise<ReactNode>

export const pages = {
  "plugins": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/page").then(page => page.default({ searchParams: Promise.resolve(input.search) })),
  "plugins/new": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/new/page").then(page => page.default({ searchParams: Promise.resolve(input.search) })),
  "plugins/import": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/import/page").then(page => page.default()),
  "plugins/import-claude": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/import-claude/page").then(page => page.default()),
  "plugins/[pluginId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/[pluginId]/page").then(page => page.default({ params: Promise.resolve({ pluginId: input.params.pluginId }) })),
  "plugins/[pluginId]/details": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/[pluginId]/details/page").then(page => page.default({ params: Promise.resolve({ pluginId: input.params.pluginId }) })),
  "plugins/[pluginId]/skills/new": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/[pluginId]/skills/new/page").then(page => page.default({ params: Promise.resolve({ pluginId: input.params.pluginId }) })),
  "plugins/[pluginId]/skills/[skillId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/[pluginId]/skills/[skillId]/page").then(page => page.default({ params: Promise.resolve({ pluginId: input.params.pluginId, skillId: input.params.skillId }) })),
  "plugins/[pluginId]/skills/[skillId]/edit": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/plugins/[pluginId]/skills/[skillId]/edit/page").then(page => page.default({ params: Promise.resolve({ pluginId: input.params.pluginId, skillId: input.params.skillId }) })),
  "integrations/github": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/integrations/github/page").then(page => page.default()),
  "mcp-connections": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/mcp-connections/page").then(page => page.default({ searchParams: Promise.resolve(input.search) })),
  "mcp-connections/new": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/mcp-connections/new/page").then(page => page.default()),
  "mcp-connections/new/[catalogId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/mcp-connections/new/[catalogId]/page").then(page => page.default({ params: Promise.resolve({ catalogId: input.params.catalogId }), searchParams: Promise.resolve(input.search) })),
  "mcp-connections/[connectorId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/mcp-connections/[connectorId]/page").then(page => page.default({ params: Promise.resolve({ connectorId: input.params.connectorId }), searchParams: Promise.resolve(input.search) })),
  "cloud-coding": () => import("../../../apps/den-web/app/(den)/dashboard/cloud-coding/page").then(page => page.default()),
  "cloud-coding/link": async () => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/cloud-coding/link/page"), import("../../../apps/den-web/app/(den)/dashboard/cloud-coding/layout")])
    return <layout.default>{await page.default()}</layout.default>
  },
  "cloud-coding/approvals/[approvalId]": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/cloud-coding/approvals/[approvalId]/page"), import("../../../apps/den-web/app/(den)/dashboard/cloud-coding/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ approvalId: input.params.approvalId }) })}</layout.default>
  },
  "ai-gateway": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/page").then(page => page.default()),
  "ai-gateway/providers/new": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/new/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/layout")])
    return <layout.default>{await page.default({ searchParams: Promise.resolve(input.search) })}</layout.default>
  },
  "ai-gateway/providers/new/custom": async () => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/new/custom/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/layout")])
    return <layout.default>{await page.default()}</layout.default>
  },
  "ai-gateway/providers/[inferenceProviderId]": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/[inferenceProviderId]/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ inferenceProviderId: input.params.inferenceProviderId }) })}</layout.default>
  },
  "ai-gateway/providers/[inferenceProviderId]/edit": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/[inferenceProviderId]/edit/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/providers/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ inferenceProviderId: input.params.inferenceProviderId }) })}</layout.default>
  },
  "ai-gateway/smart-routers/new": async () => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/smart-routers/new/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/smart-routers/layout")])
    return <layout.default>{await page.default()}</layout.default>
  },
  "ai-gateway/smart-routers/[routerId]": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/smart-routers/[routerId]/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/smart-routers/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ routerId: input.params.routerId }), searchParams: Promise.resolve(input.search) })}</layout.default>
  },
  "ai-gateway/limits/new": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/limits/new/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/limits/layout")])
    return <layout.default>{await page.default({ searchParams: Promise.resolve(input.search) })}</layout.default>
  },
  "ai-gateway/limits/[policyId]": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/limits/[policyId]/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/limits/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ policyId: input.params.policyId }) })}</layout.default>
  },
  "ai-gateway/people/[memberId]": async (input) => {
    const [page, layout] = await Promise.all([import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/people/[memberId]/page"), import("../../../apps/den-web/app/(den)/dashboard/(admin)/ai-gateway/people/layout")])
    return <layout.default>{await page.default({ params: Promise.resolve({ memberId: input.params.memberId }) })}</layout.default>
  },
  "custom-llm-providers": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/custom-llm-providers/page").then(page => page.default()),
  "custom-llm-providers/new": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/custom-llm-providers/new/page").then(page => page.default()),
  "custom-llm-providers/[llmProviderId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/custom-llm-providers/[llmProviderId]/page").then(page => page.default({ params: Promise.resolve({ llmProviderId: input.params.llmProviderId }) })),
  "custom-llm-providers/[llmProviderId]/edit": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/custom-llm-providers/[llmProviderId]/edit/page").then(page => page.default({ params: Promise.resolve({ llmProviderId: input.params.llmProviderId }) })),
  "workbot-settings": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/workbot-settings/page").then(page => page.default()),
  "desktop-policies": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/desktop-policies/page").then(page => page.default()),
  "desktop-policies/new": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/desktop-policies/new/page").then(page => page.default()),
  "desktop-policies/[desktopPolicyId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/desktop-policies/[desktopPolicyId]/page").then(page => page.default({ params: Promise.resolve({ desktopPolicyId: input.params.desktopPolicyId }), searchParams: Promise.resolve(input.search) })),
  "computers": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/computers/page").then(page => page.default()),
  "deployments": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/deployments/page").then(page => page.default()),
  "deployments/[deploymentId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/deployments/[deploymentId]/page").then(page => page.default({ params: Promise.resolve({ deploymentId: input.params.deploymentId }) })),
  "agents": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/agents/page").then(page => page.default()),
  "analytics": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/analytics/page").then(page => page.default()),
  "analytics/library": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/analytics/library/page").then(page => page.default()),
  "analytics/workbot": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/analytics/workbot/page").then(page => page.default()),
  "analytics/workflow-runs": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/analytics/workflow-runs/page").then(page => page.default()),
  "audit-logs": () => import("../../../apps/den-web/app/(den)/dashboard/audit-logs/page").then(page => page.default()),
  "members": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/page").then(page => page.default()),
  "members/teams": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/teams/page").then(page => page.default()),
  "members/teams/everyone": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/teams/everyone/page").then(page => page.default({ searchParams: Promise.resolve(input.search) })),
  "members/teams/[teamId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/teams/[teamId]/page").then(page => page.default({ params: Promise.resolve({ teamId: input.params.teamId }), searchParams: Promise.resolve(input.search) })),
  "members/roles": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/roles/page").then(page => page.default()),
  "members/roles/new": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/members/roles/new/page").then(page => page.default({ searchParams: Promise.resolve(input.search) })),
  "permissions": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/permissions/page").then(page => page.default()),
  "permissions/new": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/permissions/new/page").then(page => page.default()),
  "permissions/[permissionSetId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/permissions/[permissionSetId]/page").then(page => page.default({ params: Promise.resolve({ permissionSetId: input.params.permissionSetId }) })),
  "permissions/keys": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/permissions/keys/page").then(page => page.default()),
  "permissions/keys/[permissionKey]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/permissions/keys/[permissionKey]/page").then(page => page.default({ params: Promise.resolve({ permissionKey: input.params.permissionKey }) })),
  "secrets": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/secrets/page").then(page => page.default()),
  "secrets/[secretId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/secrets/[secretId]/page").then(page => page.default({ params: Promise.resolve({ secretId: input.params.secretId }) })),
  "org-settings": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/org-settings/page").then(page => page.default()),
  "capabilities": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/capabilities/page").then(page => page.default()),
  "diagnostics": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/diagnostics/page").then(page => page.default()),
  "billing": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/billing/page").then(page => page.default()),
  "billing/invoices": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/billing/invoices/page").then(page => page.default()),
  "api-keys": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/api-keys/page").then(page => page.default()),
  "auth-security": () => import("../../../apps/den-web/app/(den)/dashboard/auth-security/page").then(page => page.default()),
  "marketplaces": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/marketplaces/page").then(page => page.default()),
  "marketplaces/[marketplaceId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/marketplaces/[marketplaceId]/page").then(page => page.default({ params: Promise.resolve({ marketplaceId: input.params.marketplaceId }) })),
  "brand-appearance": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/brand-appearance/page").then(page => page.default()),
  "config": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/config/page").then(page => page.default()),
  "config/changes/[changeRequestId]": (input) => import("../../../apps/den-web/app/(den)/dashboard/(admin)/config/changes/[changeRequestId]/page").then(page => page.default({ params: Promise.resolve({ changeRequestId: input.params.changeRequestId }) })),
  "tool-tester": () => import("../../../apps/den-web/app/(den)/dashboard/(admin)/tool-tester/page").then(page => page.default()),
} satisfies Record<string, Load>

export type Page = keyof typeof pages
export const pagePatterns = Object.keys(pages).sort((a, b) => a.includes("[") === b.includes("[") ? 0 : a.includes("[") ? 1 : -1)

export function isPage(value: string): value is Page {
  return Object.hasOwn(pages, value)
}
