export const AUDIT_ROUTE_CLASSES = [
  "tenant_read", "tenant_access", "tenant_change", "tenant_external", "tenant_job", "tenant_signal",
  "domain_provider", "domain_audit", "platform", "excluded_operational", "excluded_high_volume", "proxy", "support", "mcp_consumption",
] as const
export type AuditRouteClass = typeof AUDIT_ROUTE_CLASSES[number]

const TENANT_AUDIT_CLASSES: readonly AuditRouteClass[] = [
  "tenant_read", "tenant_access", "tenant_change", "tenant_external", "tenant_job", "tenant_signal",
]

export function shouldSkipUnauthenticatedTenantPlatformAudit(
  auditClass: AuditRouteClass,
  status: number,
  hasAuthenticatedUser: boolean,
): boolean {
  return TENANT_AUDIT_CLASSES.includes(auditClass) && status === 401 && !hasAuthenticatedUser
}
export type AuditRouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "ALL" | "OPTIONS" | "HEAD"
export type AuditRouteAttribution = "org_context" | "handler" | `path:${string}` | "user_memberships" | "none"

export type AuditRouteDeclaration = Readonly<{
  method: AuditRouteMethod
  path: string
  class: AuditRouteClass
  action: string
  kind: string
  resource: Readonly<{ type: string; idParam: string | null }>
  attribution: AuditRouteAttribution
  changeEvidence?: string
  external?: string
  jobOutcome?: string
  readOnly?: true
  notes?: string
}>

export const AUDIT_ROUTE_EVENT_SUFFIXES: Readonly<Record<AuditRouteClass, readonly string[]>> = {
  tenant_read: ["served", "attempted"],
  tenant_access: ["requested", "served", "attempted"],
  tenant_change: ["requested", "succeeded", "attempted"],
  tenant_external: ["requested", "confirmed", "attempted", "unknown"],
  tenant_job: ["requested", "accepted", "attempted"],
  tenant_signal: ["observed", "attempted"],
  domain_provider: [],
  domain_audit: [],
  platform: ["succeeded", "attempted"],
  excluded_operational: [],
  excluded_high_volume: [],
  proxy: [],
  support: [],
  mcp_consumption: [],
}

export function auditRouteEventTypes(declaration: AuditRouteDeclaration): string[] {
  return AUDIT_ROUTE_EVENT_SUFFIXES[declaration.class].map((suffix) => `${declaration.action}.${suffix}`)
}

export type AuditExclusion = Readonly<{ method: AuditRouteMethod; path: string; reason: string }>

export const MCP_CONSUMPTION_EXCLUSIONS: readonly AuditExclusion[] = [
  { method: "ALL", path: "/mcp", reason: "Streamable HTTP MCP transport for desktop agents; tool calls re-enter covered REST routes with origin mcp." },
  { method: "ALL", path: "/mcp/agent-chat", reason: "Restricted standing-chat transport; tool calls are recorded at the connector service layer." },
  { method: "ALL", path: "/mcp/agent", reason: "Agent MCP transport (search_capabilities/execute_capability) for desktop, external OAuth MCP clients and headless runs; direct service mutations are audited at the service layer." },
  { method: "ALL", path: "/mcp/library", reason: "Read-only Library MCP transport for OAuth clients; tool calls do not change workspace data." },
  { method: "ALL", path: "/mcp/agent/connections/:connectionId", reason: "Per-connection MCP proxy through which agents consume an external MCP server or an authored App's MCP server." },
  { method: "ALL", path: "/mcp/admin", reason: "Platform-admin MCP transport consumed by agents; its org-mutating tools are audited at the service layer." },
  { method: "ALL", path: "/mcp/public/apps/:appIdOrName", reason: "An App marked public, consumed without sign-in: it serves only the App's current revision and has no tools, so it changes nothing. Marking an App public is an App write through create_app or update_app, audited at the service layer." },
  { method: "GET", path: "/mcp/.well-known/oauth-protected-resource", reason: "Static OAuth protected-resource metadata MCP clients fetch to consume /mcp." },
  { method: "GET", path: "/mcp/agent/.well-known/oauth-protected-resource", reason: "Static OAuth protected-resource metadata MCP clients fetch to consume /mcp/agent." },
  { method: "GET", path: "/mcp/library/.well-known/oauth-protected-resource", reason: "OAuth protected-resource metadata MCP clients fetch to consume /mcp/library." },
  { method: "GET", path: "/mcp/admin/.well-known/oauth-protected-resource", reason: "Static OAuth protected-resource metadata MCP clients fetch to consume /mcp/admin." },
]

const OPERATIONAL_REASON = "Liveness/readiness probes and service identity; not organization or user activity; must not depend on the database."

export const OPERATIONAL_EXCLUSIONS: readonly AuditExclusion[] = [
  { method: "GET", path: "/", reason: OPERATIONAL_REASON },
  { method: "GET", path: "/health", reason: OPERATIONAL_REASON },
  { method: "GET", path: "/ready", reason: OPERATIONAL_REASON },
]

export const HIGH_VOLUME_EXCLUSIONS: readonly AuditExclusion[] = [
  { method: "GET", path: "/v1/plugins/:pluginId/resolved", reason: "Not audited (ENG-683). Den web (usePlugins, dashboard activity) and the desktop Connect inventory request it once per plugin, in parallel, on every load and sync: about 90 calls per load for a 90-plugin organization, 15.4k calls from five users in 3.5 hours. Recording an intent and an outcome for each filled the shared PlanetScale transaction pool. Read-only; returns a plugin's active items with their latest config object versions, the same content GET /v1/plugins/:pluginId/config-objects (audited, tenant_access) returns." },
  { method: "GET", path: "/v1/resolved-plugins", reason: "Not audited, like GET /v1/plugins/:pluginId/resolved, which it batches: Den web and the desktop Connect inventory request every plugin's contents on each load and sync, now up to 100 plugins per call instead of one call per plugin. Read-only; returns the same body per plugin as the single-plugin route, after the same viewer check." },
  { method: "GET", path: "/v1/org/inventory-revision", reason: "Not audited. Every desktop asks for it when the app regains focus and on a timer, before deciding whether to reload its Cloud inventory, so it is the most frequent org read once deployed. Read-only; returns an opaque counter digest and no organization data." },
  { method: "GET", path: "/v1/features", reason: "Not audited. Every desktop reads it on a timer, signed in or not, which made it about a quarter of all requests and most platform audit rows. Public and read-only; returns the deployment-wide feature state with no organization, member or caller data, and identifies no one." },
  { method: "GET", path: "/v1/app-version", reason: "Not audited. Every desktop polls it to check for updates; public and read-only, returns a static version document and identifies no caller or organization." },
  { method: "GET", path: "/.well-known/oauth-authorization-server", reason: "Not audited. Public static RFC 8414 OAuth discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/.well-known/oauth-authorization-server/api/auth", reason: "Not audited. Public static RFC 8414 OAuth discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/api/auth/.well-known/oauth-authorization-server", reason: "Not audited. Public static RFC 8414 OAuth discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/.well-known/openid-configuration", reason: "Not audited. Public static OpenID Connect discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/.well-known/openid-configuration/api/auth", reason: "Not audited. Public static OpenID Connect discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/api/auth/.well-known/openid-configuration", reason: "Not audited. Public static OpenID Connect discovery metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/.well-known/poppy.json", reason: "Not audited. Public Personal Agent Protocol discovery metadata." },
  { method: "GET", path: "/.well-known/poppy/oauth-protected-resource", reason: "Not audited. Public RFC 9728 metadata for the company domain." },
  { method: "GET", path: "/.well-known/oauth-protected-resource", reason: "Not audited. Public static RFC 9728 OAuth protected-resource metadata polled by OAuth and MCP clients." },
  { method: "GET", path: "/.well-known/oauth-protected-resource/mcp", reason: "Not audited. Public static RFC 9728 OAuth protected-resource metadata polled by MCP clients." },
  { method: "GET", path: "/.well-known/oauth-protected-resource/mcp/agent", reason: "Not audited. Public static RFC 9728 OAuth protected-resource metadata polled by MCP clients." },
  { method: "GET", path: "/.well-known/oauth-protected-resource/mcp/library", reason: "Not audited. Public static RFC 9728 Library metadata polled by MCP clients." },
  { method: "GET", path: "/.well-known/oauth-protected-resource/mcp/admin", reason: "Not audited. Public static RFC 9728 OAuth protected-resource metadata polled by MCP clients." },
  { method: "GET", path: "/oauth/client-metadata.json", reason: "Not audited. Public static OAuth client metadata document." },
  { method: "GET", path: "/docs", reason: "Not audited. Public static API documentation page." },
  { method: "GET", path: "/openapi.json", reason: "Not audited. Public static OpenAPI specification document." },
  { method: "GET", path: "/v1/me", reason: "Not audited. High-volume read-only caller profile poll invoked by desktop and web clients on startup, focus and refresh." },
  { method: "GET", path: "/v1/me/orgs", reason: "Not audited. High-volume read-only organization membership list polled by desktop and web clients on startup, focus and refresh; explicit org switches are audited on POST /v1/me/active-organization." },
]
