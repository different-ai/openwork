import { HIGH_VOLUME_EXCLUSIONS, MCP_CONSUMPTION_EXCLUSIONS, OPERATIONAL_EXCLUSIONS, type AuditRouteClass, type AuditRouteDeclaration, type AuditRouteMethod } from "./types.js"

function route(
  method: AuditRouteMethod, path: string, auditClass: AuditRouteClass, action: string, kind: string,
  type: string, idParam: string | null, notes?: string,
): AuditRouteDeclaration {
  return { method, path, class: auditClass, action, kind, resource: { type, idParam }, attribution: "none", ...(notes ? { notes } : {}) }
}

function platform(method: AuditRouteMethod, path: string, action: string, kind: string, type: string, idParam: string | null, notes?: string): AuditRouteDeclaration {
  return route(method, path, "platform", action, kind, type, idParam, notes)
}

function readOnly(path: string, action: string, kind: string, type: string, idParam: string | null, notes?: string): AuditRouteDeclaration {
  return { ...platform("GET", path, action, kind, type, idParam, notes), readOnly: true }
}

function userScoped(method: AuditRouteMethod, path: string, action: string, kind: string, type: string, changeEvidence: string, notes: string): AuditRouteDeclaration {
  return { method, path, class: "platform", action, kind, resource: { type, idParam: null }, attribution: "user_memberships", changeEvidence, notes }
}

function handler(method: AuditRouteMethod, path: string, auditClass: AuditRouteClass, action: string, kind: string, type: string, notes: string, changeEvidence?: string): AuditRouteDeclaration {
  return { method, path, class: auditClass, action, kind, resource: { type, idParam: null }, attribution: "handler", ...(changeEvidence ? { changeEvidence } : {}), notes }
}

const RAW_REFUSED = "Refused for every caller (403; 401 without a session). The refused attempt is attributed (attribution refusal: no .requested intent, so audit can never change the 403) to the organization the body names (organizationId), else the session's active organization, ONLY when the session user is an active member there: <action>.attempted, outcome denied, reasonCode raw_endpoint_refused, category security when selected. Otherwise, including a foreign organization, it stays platform evidence."

function support(method: AuditRouteMethod, path: string, action: string, notes: string): AuditRouteDeclaration {
  return route(method, path, "support", action, "request.pipeline", "middleware", null, notes)
}

function mcp(method: AuditRouteMethod, path: string, action: string): AuditRouteDeclaration {
  const exclusion = MCP_CONSUMPTION_EXCLUSIONS.find((entry) => entry.method === method && entry.path === path)
  return route(method, path, "mcp_consumption", action, "mcp.transport", "mcp_transport", null, exclusion?.reason ?? "MCP consumption transport.")
}

function highVolume(path: string, action: string, kind: string, type: string): AuditRouteDeclaration {
  const exclusion = HIGH_VOLUME_EXCLUSIONS.find((entry) => entry.method === "GET" && entry.path === path)
  return route("GET", path, "excluded_high_volume", action, kind, type, null, exclusion?.reason ?? "High-volume read excluded from audit logs.")
}

function operational(path: string, action: string): AuditRouteDeclaration {
  const exclusion = OPERATIONAL_EXCLUSIONS.find((entry) => entry.method === "GET" && entry.path === path)
  return route("GET", path, "excluded_operational", action, "platform.operational", "service", null, exclusion?.reason ?? "Operational probe.")
}

const ADMIN = "adminRoute(): platform admin acting across tenants; no single tenant."

export const platformAuditRoutes: readonly AuditRouteDeclaration[] = [
  support("ALL", "/*", "request.pipeline", "Global middleware stack (observability, request id, headers, access log, CORS, sessionMiddleware, audit request capture, config token confinement)."),
  support("ALL", "/v1/*", "request.preclaim_scope", "preclaimScopeMiddleware: denies provisional agent users outside their bootstrap scope."),
  support("ALL", "/api/auth/scim/v2/*", "scim.diagnostics", "SCIM diagnostics middleware (timing logs only); concrete SCIM v2 routes are declared in ./org.ts."),
  support("ALL", "/api/auth/sso/saml2/callback/*", "sso.saml_callback.policy", "samlResponsePolicyMiddleware before better-auth; the endpoint itself is declared with the better-auth endpoints."),
  support("ALL", "/api/auth/sso/saml2/sp/acs/*", "sso.saml_acs.policy", "samlResponsePolicyMiddleware before better-auth ACS; the endpoint itself is declared with the better-auth endpoints."),
  support("ALL", "/v1/auth/desktop-handoff/exchange", "desktop_handoff.cors", "Reflecting CORS middleware for the grant exchange (only when !env.corsHandledByEdge)."),
  support("ALL", "/api/auth/*", "auth.attempt_outcome", "observeAuthAttempt: writes one bounded outcome log line per auth request; the endpoints themselves are declared with the better-auth endpoints."),
  support("ALL", "/v1/auth/login-options", "auth.login_options.attempt_outcome", "observeAuthAttempt: outcome log line for the sign-in options lookup; the GET route is declared below."),
  support("ALL", "/v1/orgs/sso/resolve", "auth.sso_resolve.attempt_outcome", "observeAuthAttempt: outcome log line for the SSO routing lookup; the GET route is declared below."),
  support("ALL", "/mcp/public", "mcp_public.no_index", "noIndex middleware: marks the public App MCP surface as not to be indexed by search engines (header only); the App server route is declared with the MCP consumption transports."),
  support("ALL", "/mcp/public/*", "mcp_public.no_index", "noIndex middleware: marks the public App MCP surface as not to be indexed by search engines (header only); the App server route is declared with the MCP consumption transports."),

  route("ALL", "/v1/orgs/:orgId/*", "proxy", "legacy_org.proxy", "request.proxy", "organization", "orgId", "delegatedRoute legacy org proxy re-dispatches through app.fetch; the destination route records."),

  mcp("ALL", "/mcp", "mcp.transport"),
  mcp("ALL", "/mcp/agent", "mcp_agent.transport"),
  mcp("ALL", "/mcp/library", "mcp_library.transport"),
  mcp("ALL", "/mcp/agent-chat", "mcp_agent_chat.transport"),
  mcp("ALL", "/mcp/agent/connections/:connectionId", "mcp_agent.connection.proxy"),
  mcp("ALL", "/mcp/admin", "mcp_admin.transport"),
  mcp("ALL", "/mcp/public/apps/:appIdOrName", "mcp_public.app.server"),
  mcp("GET", "/mcp/.well-known/oauth-protected-resource", "mcp.protected_resource.read"),
  mcp("GET", "/mcp/agent/.well-known/oauth-protected-resource", "mcp_agent.protected_resource.read"),
  mcp("GET", "/mcp/library/.well-known/oauth-protected-resource", "mcp_library.protected_resource.read"),
  mcp("GET", "/mcp/admin/.well-known/oauth-protected-resource", "mcp_admin.protected_resource.read"),

  operational("/", "service.root"),
  operational("/health", "health.check"),
  operational("/ready", "readiness.check"),

  highVolume("/.well-known/oauth-authorization-server", "discovery.oauth_authorization_server.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-authorization-server/api/auth", "discovery.oauth_authorization_server.issuer_suffix.read", "platform.discovery", "discovery_document"),
  highVolume("/api/auth/.well-known/oauth-authorization-server", "discovery.oauth_authorization_server.issuer_prefix.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/openid-configuration", "discovery.openid_configuration.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/openid-configuration/api/auth", "discovery.openid_configuration.issuer_suffix.read", "platform.discovery", "discovery_document"),
  highVolume("/api/auth/.well-known/openid-configuration", "discovery.openid_configuration.issuer_prefix.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/poppy.json", "discovery.poppy.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/poppy/oauth-protected-resource", "discovery.poppy.oauth_protected_resource.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-protected-resource", "discovery.oauth_protected_resource.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-protected-resource/mcp", "discovery.oauth_protected_resource.mcp.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-protected-resource/mcp/agent", "discovery.oauth_protected_resource.mcp_agent.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-protected-resource/mcp/library", "discovery.oauth_protected_resource.mcp_library.read", "platform.discovery", "discovery_document"),
  highVolume("/.well-known/oauth-protected-resource/mcp/admin", "discovery.oauth_protected_resource.mcp_admin.read", "platform.discovery", "discovery_document"),
  highVolume("/oauth/client-metadata.json", "discovery.oauth_client_metadata.read", "platform.discovery", "discovery_document"),
  highVolume("/docs", "api_docs.read", "platform.discovery", "api_document"),
  highVolume("/openapi.json", "api_docs.openapi.read", "platform.discovery", "api_document"),
  readOnly("/v1/config-blobs/schema/:formatVersion", "config_blob.schema.read", "platform.discovery", "api_document", null, "Public JSON Schema of the config blob format (envelope and area spec schemas); no organization, no flag, side-effect free."),
  highVolume("/v1/app-version", "app_version.read", "platform.discovery", "app_version"),
  readOnly("/.well-known/muse-challenge/:token", "host_verification.read", "platform.discovery", "host_verification", null, "Public static plain-text file a connector directory fetches, signed out, to check who runs this host; no credentials or organization data."),
  readOnly("/favicon.ico", "favicon.read", "platform.discovery", "favicon", null, "Public static brand icon with no credentials or organization data."),
  readOnly("/v1/cloud-coding/gateway/helper.mjs", "cloud_coding.helper.download", "platform.discovery", "cloud_coding_helper", null, "Public static JavaScript with no credentials or organization data."),
  readOnly("/v1/orgs/sso/singleton", "auth.sso_singleton.read", "platform.discovery", "deployment", null),
  readOnly("/v1/oauth/consent-profile", "oauth.consent_profile.read", "platform.discovery", "oauth_client", null),
  readOnly("/v1/auth/bootstrap/status", "auth.bootstrap.status.read", "platform.discovery", "deployment", null),
  highVolume("/v1/features", "feature.deployment.list", "platform.discovery", "feature"),
  readOnly("/v1/install-config", "install_config.public.read", "install.distribution", "install_config", null, "Public deployment setup for desktop builds resolving pasted install links; any token is ignored and no organization is identified. Side-effect free."),
  readOnly("/v1/install/:platform", "install_page.redirect", "install.distribution", "install_artifact", "platform", "Redirects older token download links to the normal install page; side-effect free."),

  handler("GET", "/api/auth/oauth2/authorize", "tenant_change", "oauth.authorize", "oauth.authorization", "oauth_client", "Den route forwarding to better-auth. When the signed-in user has an MCP consent organization (postLogin.consentReferenceId, the session's active organization) the request is attributed there after the endpoint ran (phase after, src/audit/better-auth.ts) once their active membership is verified; actor = user + memberId. Issuing the authorization code is request evidence only (never the code). No session, no MCP scope or a failed request: platform evidence. The request policy hook may update oauthClient.scopes on this GET."),
  platform("POST", "/api/auth/oauth2/register", "oauth_client.register", "platform.auth", "oauth_client", null, "Public RFC 7591 registration; response carries client credentials (never captured)."),
  platform("POST", "/register", "oauth_client.register_root", "platform.auth", "oauth_client", null, "Root alias of /api/auth/oauth2/register (handled directly, not app.fetch)."),

  handler("POST", "/api/auth/scim/generate-token", "tenant_change", "scim_raw.token.generate", "platform.auth.raw_mutation", "scim_connection", `Den-shadowed raw better-auth route; use /v1/scim/token. ${RAW_REFUSED}`),
  platform("GET", "/api/auth/scim/list-provider-connections", "scim_raw.provider_connection.list", "platform.auth", "scim_connection", null, "Blocked: always 401/403."),
  platform("GET", "/api/auth/scim/get-provider-connection", "scim_raw.provider_connection.read", "platform.auth", "scim_connection", null, "Blocked: always 401/403."),
  handler("POST", "/api/auth/scim/delete-provider-connection", "tenant_change", "scim_raw.provider_connection.delete", "platform.auth.raw_mutation", "scim_connection", `Den-shadowed raw better-auth route; use DELETE /v1/scim. ${RAW_REFUSED}`),

  handler("POST", "/api/auth/organization/create-role", "tenant_change", "auth.organization.role.create", "platform.auth.raw_mutation", "role", `Den-shadowed raw better-auth route; custom organization roles are not supported (permission sets are managed through /v1/permissions). ${RAW_REFUSED}`),
  handler("POST", "/api/auth/organization/update-role", "tenant_change", "auth.organization.role.update", "platform.auth.raw_mutation", "role", `Den-shadowed raw better-auth route; custom organization roles are not supported (permission sets are managed through /v1/permissions). ${RAW_REFUSED}`),
  handler("POST", "/api/auth/organization/delete-role", "tenant_change", "auth.organization.role.delete", "platform.auth.raw_mutation", "role", `Den-shadowed raw better-auth route; custom organization roles are not supported (permission sets are managed through /v1/permissions). ${RAW_REFUSED}`),

  platform("GET", "/v1/auth/login-options", "auth.login_options.read", "platform.auth", "login_options", null, "Public, bot-protected; reveals account sign-in methods."),
  platform("GET", "/v1/auth/sso-options", "auth.sso_options.read", "platform.auth", "login_options", null, "Public, rate limited; lists an organization's enabled SSO identity providers for its /sso/<slug> page."),
  platform("GET", "/v1/orgs/sso/resolve", "auth.sso.resolve", "platform.auth", "login_options", null, "Public, bot-protected email -> SSO routing."),
  handler("GET", "/v1/orgs/invitations/preview", "tenant_read", "invitation.preview", "invitation.read", "invitation", "Public preview by invitation id/token. The token proves the invitation's organization: once the invitation is found the handler attributes the served read there (category read, off by default), actor unknown. The token is never recorded (no resource id). Unknown tokens (404) stay platform evidence."),
  platform("POST", "/v1/auth/bootstrap/verify", "auth.bootstrap.verify", "platform.auth", "deployment", null, "One-time deployment bootstrap code."),
  handler("POST", "/v1/auth/desktop-handoff", "tenant_change", "auth.desktop_handoff.create", "session.lifecycle", "desktop_handoff_grant", "Hands over the caller's web session. Org = the session's active organization (or the organization approving the Cloud web return URL) once the user's active membership there is verified: the handler attributes before any write (intent fails closed) and appends desktop_handoff.created (target the handed-over session id, expiresAt, returnUrlApproved; never the grant, which is a bearer secret) into the request operation. A session without an organization keeps platform request evidence and desktop_handoff.created fans out to every active membership.", "audit/domain/sessions.ts"),
  userScoped("POST", "/v1/auth/desktop-handoff/exchange", "auth.desktop_handoff.exchange", "platform.auth", "desktop_handoff_grant", "audit/domain/sessions.ts", "Exchanges a one-time grant for the EXISTING web session (no new session row, so no second session.created): session.handed_off (method desktop_handoff, the shared session id) in the session's organization once the user's active membership there is verified, or every active membership when the session has none. The grant and session token are never recorded."),
  platform("POST", "/v1/auth/desktop-handoff/status", "auth.desktop_handoff.status.read", "platform.auth", "desktop_handoff_grant", null, "Public poll by grant (a bearer secret, never recorded); returns pending/consumed/unknown only. Not marked readOnly: it is a POST and increments the handoff-status rate-limit counter. No tenant is trustworthy before the grant is consumed."),
  platform("GET", "/v1/auth/device/:userCode", "auth.device_code.lookup", "platform.auth", "device_code", null, ":userCode is the device-flow verification code (a short-lived secret) and is deliberately not used as the resource id."),
  platform("GET", "/v1/email/unsubscribe", "email_preference.unsubscribe_link", "platform.user", "email_preference", null, "HMAC token link; performs the unsubscribe for its scope (not a read). A HEAD probe does not mutate. Neither the token nor the address is recorded."),
  platform("POST", "/v1/email/unsubscribe", "email_preference.unsubscribe", "platform.user", "email_preference", null, "HMAC token and RFC 8058 one-click form; unsubscribes the signed address for the link's scope. Neither the token nor the address is recorded."),
  readOnly("/v1/email/preferences", "email_preference.read", "platform.user", "email_preference", null, "HMAC token; reads preferences for the signed address. Neither the token nor the address is recorded."),
  platform("POST", "/v1/email/preferences", "email_preference.update", "platform.user", "email_preference", null, "HMAC token; sets a topic or global preference for the signed address. Neither the token nor the address is recorded."),
  platform("GET", "/v1/dev/emails", "dev_email.list", "platform.dev", "dev_email", null, "devMode only (404 otherwise); exposes OTP codes and links."),
  platform("GET", "/v1/dev/emails/last", "dev_email.last.read", "platform.dev", "dev_email", null, "devMode only (404 otherwise)."),

  readOnly("/v1/me/connected-apps", "user.connected_apps.list", "platform.oauth", "oauth_consent", null, "The user's own external app consents across organizations."),
  userScoped("DELETE", "/v1/me/connected-apps/:id", "user.connected_apps.disconnect", "platform.oauth", "oauth_consent", "audit/domain/oauth-tokens.ts", "Emits oauth_consent.disconnected only to the consent's organization after checking ownership; organization-less consents stay platform evidence."),
  highVolume("/v1/me", "user.read", "platform.user", "user"),
  userScoped("PATCH", "/v1/me/profile", "user.profile.update", "platform.user", "user", "audit/domain/account.ts", "Direct database update (no better-auth hook): the handler appends account.profile_updated (name before/after) to every organization where the user is an active member."),
  platform("GET", "/v1/me/sso-sign-in", "user.sso_sign_in.list", "platform.user", "organization", null, "Lists the caller's member organizations with ready SSO and their sign-in URLs, for re-authentication; no tenant is chosen."),
  platform("GET", "/v1/me/invitations", "user.invitation.list", "platform.user", "invitation", null, "Lists pending invitations addressed to the caller's verified email; no tenant until one is accepted."),
  highVolume("/v1/me/orgs", "user.organization.list", "platform.user", "organization"),
  userScoped("POST", "/v1/me/active-organization", "session.active_organization.update", "platform.user", "auth_session", "audit/domain/sessions.ts", "The handler appends session.organization_entered in the destination organization only (membership verified); the previous organization is never recorded and an unchanged organization records nothing. Automatic active-organization repair (GET /v1/me/orgs, resolveUserOrganizationsMiddleware) is not a user switch and records nothing."),
  platform("POST", "/v1/me/send-download-link", "user.download_link.send", "platform.user", "user", null, "Sends a download link email to the caller (Resend)."),
  platform("POST", "/v1/download-link", "download_link.send", "platform.discovery", "download_link", null, "Public, rate limited per address, per email and deployment-wide; emails the fixed desktop download link to an address typed on the website. The address is never recorded."),
  platform("POST", "/v1/org", "organization.create", "platform.user", "organization", null, "Creates a new org; no tenant exists before the handler and the new org has no audit rollout."),
  platform("POST", "/v1/bootstrap/workspace", "workspace.bootstrap.create", "workspace.bootstrap", "workspace_bootstrap", null, "Public, rate limited; creates a provisional org and returns a preclaim assertion."),

  platform("POST", "/internal/audit/usage/refresh", "audit.usage.refresh", "platform.maintenance", "audit_usage", null, "Called by the den-audit-usage cron (Helm CronJob, Render cron job). Recomputes every organization's audit_state totals from stored rows; no organization activity, so platform evidence only."),
  platform("POST", "/internal/audit/retention/prune", "audit.retention.prune", "platform.maintenance", "audit_retention", null, "Called by operators or maintenance crons. Runs bounded batched pruning of expired platform_audit_event rows, delete_oldest organization audit operations, and expired oauthAccessToken rows; platform evidence only."),
  platform("POST", "/internal/github/reconcile/run", "connector.github.reconcile.run", "platform.maintenance", "github_reconcile", null, "Called by the den-github-reconcile cron (Helm CronJob, Render cron job). Checks due GitHub connector targets for new commits across organizations and queues resyncs; each resulting sync records its own connector_sync.completed job outcome, so platform evidence only."),

  platform("GET", "/v1/admin/services", "platform.service_readiness.read", "platform.admin", "service_readiness", null, `${ADMIN} Cached diagnostics; stale-while-revalidate schedules read-only outbound probes through bounded durable admission (not a pure metadata read). No credentials or upstream error bodies.`),
  platform("POST", "/v1/admin/services/check", "platform.service_readiness.check", "platform.admin", "service_readiness", null, `${ADMIN} Queues read-only deployment probes, globally rate limited; request evidence only. Never sends messages, invokes inference or provisions resources.`),
  platform("GET", "/v1/admin/runner-fleet", "platform.runner_fleet.read", "platform.admin", "platform_report", null, `${ADMIN} Reads each runner node's own state endpoint on the private network (GET only, hosts from deployment configuration): counts, byte sizes and opaque cell id prefixes. Each cell in memory is matched to Den's session index, so the organization and kind of conversation it belongs to are returned; never a conversation's name or content, or a member.`),
  platform("GET", "/v1/admin/runner-fleet/history", "platform.runner_fleet_history.read", "platform.admin", "platform_report", null, `${ADMIN} Reads recorded fleet readings from admin_metric_snapshot only.`),
  platform("GET", "/v1/admin/runner-fleet/events", "platform.runner_fleet.watch", "platform.admin", "platform_report", null, `${ADMIN} SSE of the same reading every five seconds. Ends itself after 150 seconds so the watcher is authorized again; at most three streams per admin per replica.`),
  platform("GET", "/v1/admin/computer-fleet", "platform.computer_fleet.read", "platform.admin", "platform_report", null, `${ADMIN} Reads the headless runner's list of its computers (the runner asks its sandbox providers with its own keys; GET only) and names each computer's organization from Den's own records. Den holds no provider key.`),
  platform("GET", "/v1/admin/computer-fleet/history", "platform.computer_fleet_history.read", "platform.admin", "platform_report", null, `${ADMIN} Reads recorded fleet counts from admin_metric_snapshot only.`),
  platform("GET", "/v1/admin/computer-fleet/computers/:source/:id", "platform.computer_fleet_computer.read", "platform.admin", "platform_report", null, `${ADMIN} Reads one computer's provider record through the runner, and the member and events Den holds for its conversation; never the conversation's name or content, and nothing is run on the computer.`),
  platform("GET", "/v1/admin/overview", "platform.overview.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/dashboard", "platform.dashboard.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/dashboard/active-users", "platform.active_users.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/control-center", "platform.control_center.read", "platform.admin", "platform_report", null, `${ADMIN} Reads precomputed admin_metric_snapshot rows only.`),
  platform("POST", "/v1/admin/control-center/refresh", "platform.control_center.refresh", "platform.admin", "platform_report", null, `${ADMIN} Schedules a recompute of the Control Center snapshots, globally rate limited to once a minute; changes no tenant data.`),
  platform("GET", "/v1/admin/opportunities", "platform.opportunities.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/opportunities/companies", "platform.opportunities.companies.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/opportunities/outreach", "platform.opportunities.outreach.read", "platform.admin", "platform_report", null, `${ADMIN} Internal sales list: names the person to write to at each listed organization from existing member records. Platform evidence only; sends no message.`),
  platform("POST", "/v1/admin/opportunities/accounts/:organizationId/actions", "platform.opportunities.account.follow_up.record", "platform.admin", "organization", "organizationId", `${ADMIN} Records an internal follow-up step in account_follow_up tables. Platform evidence only: sales notes are not tenant activity and never reach the organization's audit log. Sends no message.`),
  platform("GET", "/v1/admin/metrics", "platform.metrics.read", "platform.admin", "platform_report", null, ADMIN),
  platform("POST", "/v1/webhooks/openai/safety", "platform.free_auto_safety_case.receive", "platform.webhook", "free_auto_safety_case", null, "Verified organization-level provider notice, with authoritative case details retrieved before recording. No tenant attribution."),
  platform("POST", "/v1/admin/free-auto/safety-cases/from-request", "platform.free_auto_safety_case.open", "platform.admin", "free_auto_safety_case", null, ADMIN),
  readOnly("/v1/admin/free-auto/safety-cases", "platform.free_auto_safety_case.list", "platform.admin", "free_auto_safety_case", null, ADMIN),
  readOnly("/v1/admin/free-auto/safety-cases/:caseId", "platform.free_auto_safety_case.inspect", "platform.admin", "free_auto_safety_case", "caseId", ADMIN),
  platform("POST", "/v1/admin/free-auto/safety-cases/import", "platform.free_auto_safety_case.import", "platform.admin", "free_auto_safety_case", null, ADMIN),
  platform("POST", "/v1/admin/free-auto/safety-cases/:caseId/decision", "platform.free_auto_safety_case.decide", "platform.admin", "free_auto_safety_case", "caseId", ADMIN),
  readOnly("/v1/admin/users/:userId/workspace-limit", "platform.workspace_create_limit.read", "platform.admin", "user", "userId", ADMIN),
  readOnly("/v1/admin/limits/workspace-creation", "platform.workspace_create_limit.rules.read", "platform.admin", "workspace_create_limit_rule", null, ADMIN),
  platform("PUT", "/v1/admin/limits/workspace-creation/rules", "platform.workspace_create_limit.rule.set", "platform.admin", "workspace_create_limit_rule", null, `${ADMIN} Adds or replaces one per-email or per-domain workspace creation limit (workspace_create_limit_rule). The admin MCP tool den_set_workspace_limit_rule makes the same change (method SERVICE, route service:workspace_create_limit.rule.set).`),
  platform("DELETE", "/v1/admin/limits/workspace-creation/rules/:scope/:value", "platform.workspace_create_limit.rule.remove", "platform.admin", "workspace_create_limit_rule", "value", ADMIN),
  readOnly("/v1/admin/users/:userId/funded-model-suspensions", "platform.funded_models.inspect", "platform.admin", "user", "userId", ADMIN),
  platform("POST", "/v1/admin/users/:userId/funded-model-suspensions", "platform.funded_models.suspend", "platform.admin", "user", "userId", ADMIN),
  platform("POST", "/v1/admin/users/:userId/funded-model-suspensions/release", "platform.funded_models.release", "platform.admin", "user", "userId", ADMIN),
  platform("PUT", "/v1/admin/free-auto/safety-pause", "platform.free_auto_safety_pause.set", "platform.admin", "free_auto_safety_pause", null, ADMIN),
  platform("GET", "/v1/admin/free-auto/usage", "platform.free_auto_usage.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/mcp-registration", "platform.mcp_registration.read", "platform.admin", "platform_report", null, ADMIN),
  platform("POST", "/v1/admin/mcp-registration/check", "platform.mcp_registration.check", "platform.admin", "platform_report", null, `${ADMIN} Reads preset providers' sign-in metadata and, when asked, registers and deletes a test OAuth client with them.`),
  platform("GET", "/v1/admin/free-auto/conversions", "platform.free_auto_conversions.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/support-triage/settings", "platform.support_triage.settings.read", "platform.admin", "support_triage", null, ADMIN),
  platform("PUT", "/v1/admin/support-triage/settings", "platform.support_triage.settings.update", "platform.admin", "support_triage", null, ADMIN),
  platform("POST", "/v1/admin/support-triage/plain/test", "platform.support_triage.plain.test", "platform.admin", "support_triage", null, ADMIN),
  platform("GET", "/v1/admin/support-triage/threads", "platform.support_triage.threads.read", "platform.admin", "support_triage", null, ADMIN),
  platform("GET", "/v1/admin/harness-feedback", "platform.harness_feedback.read", "platform.admin", "harness_feedback", null, ADMIN),
  platform("GET", "/v1/admin/harness-feedback/reports/:organizationId/:reportId", "platform.harness_feedback.report.read", "platform.admin", "harness_feedback", "reportId", ADMIN),
  platform("GET", "/v1/admin/harness-feedback/:organizationId/:groupId", "platform.harness_feedback.group.read", "platform.admin", "harness_feedback", "groupId", ADMIN),
  platform("POST", "/v1/admin/harness-feedback/reclassify", "platform.harness_feedback.reclassify", "platform.admin", "harness_feedback", null, ADMIN),
  platform("GET", "/v1/admin/harness-feedback/settings", "platform.harness_feedback.settings.read", "platform.admin", "harness_feedback", null, ADMIN),
  platform("GET", "/v1/admin/security", "platform.security_report.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/security/requests", "platform.security_requests.read", "platform.admin", "platform_report", null, ADMIN),
  platform("GET", "/v1/admin/organizations", "platform.organization.list", "platform.admin", "organization", null, ADMIN),
  platform("GET", "/v1/admin/users", "platform.user.list", "platform.admin", "user", null, ADMIN),
  platform("GET", "/v1/admin/users/:userId/inference-usage", "platform.user.inference_usage.read", "platform.admin", "user", "userId", ADMIN),
  platform("POST", "/v1/admin/users/:userId/inference-usage/reset", "platform.user.inference_usage.reset", "platform.admin", "user", "userId", ADMIN),
  platform("DELETE", "/v1/admin/users/:userId", "platform.user.delete", "platform.admin", "user", "userId", `${ADMIN} Deletes the user across orgs (Google revoke, Stripe seat sync per org). Each affected organization also gets member.removed change evidence (origin platform_admin, actor the admin) through the members emitter, appended after the soft removal commits (routes/admin/index.ts).`),
  platform("POST", "/v1/admin/admins", "platform.admin_allowlist.add", "platform.admin", "admin_allowlist", null, ADMIN),
  platform("DELETE", "/v1/admin/admins/:adminId", "platform.admin_allowlist.remove", "platform.admin", "admin_allowlist", "adminId", ADMIN),
  platform("GET", "/v1/admin/sandbox-orgs", "platform.sandbox_organization.list", "platform.admin", "sandbox_organization", null, `${ADMIN} Lists sandbox organizations; records sandboxes whose time ran out as closed before listing (Free Auto already stops at expiry).`),
  platform("GET", "/v1/admin/sandbox-orgs/models", "platform.sandbox_organization.models.list", "platform.admin", "sandbox_organization", null, `${ADMIN} Lists the catalog models a new sandbox can be given; reads the public model catalog and changes nothing.`),
  platform("POST", "/v1/admin/sandbox-orgs", "platform.sandbox_organization.create", "platform.admin", "sandbox_organization", null, `${ADMIN} Creates a new organization owned by the admin, sets its plan to Enterprise until the sandbox ends, adds an AI Gateway provider (minting the sandbox's own capped OpenRouter key through OpenRouter's key API when configured; only its hash is stored), per-member OAuth connectors (on cloud deployments, a Microsoft 365 connector registered with the sample work apps instead of Outlook, Calendar and Drive; a Slack connector and the Workbot Slack app installed with a sample bot token from the sample work apps) and a join link. The organization did not exist before the request, so platform evidence only.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/rotate-link", "platform.sandbox_organization.join_link.rotate", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Replaces the join token; the token is never recorded.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/join-role", "platform.sandbox_organization.join_role.update", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Sets organization metadata sandboxJoinRole (member, admin or super-admin) for people who join from now on; choosing admin or super-admin raises people who already joined with a lower role, and nobody is demoted.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/extend", "platform.sandbox_organization.extend", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Moves the end date and reopens the sandbox: joins and Free Auto resume (Free Auto follows the sandbox row), the sandbox's own OpenRouter key is re-enabled and the Enterprise plan is granted again with the new end date.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/credit", "platform.sandbox_organization.credit.update", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Sets the spending cap on the sandbox's own OpenRouter key through OpenRouter's key API; the key is never recorded.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/microsoft-365", "platform.sandbox_organization.microsoft_365.add", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Registers Den as a confidential OAuth client with the sandbox's sample work apps and adds a per-member Microsoft 365 connector in the sandbox organization that signs in there on cloud deployments; the client secret is stored encrypted and never recorded.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/slack", "platform.sandbox_organization.slack.add", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Registers a sample Slack app with the sandbox's sample work apps, adds a per-member Slack connector in the sandbox organization and installs the Workbot Slack app on it with the sample bot token; the token and signing secret are stored encrypted and never recorded.`),
  platform("POST", "/v1/admin/sandbox-orgs/:sandboxId/close", "platform.sandbox_organization.close", "platform.admin", "sandbox_organization", "sandboxId", `${ADMIN} Stops joins and Free Auto (Free Auto follows the sandbox row) for the sandbox organization, returns its plan to Free when the Enterprise plan is still the one the sandbox granted, and disables its own OpenRouter key; members and data are kept.`),
  handler("GET", "/v1/sandbox-join/preview", "tenant_read", "sandbox_organization.join.preview", "sandbox.join", "sandbox_organization", "Public preview by sandbox join token. The token proves the organization: the handler attributes the served read there, actor unknown. The token is never recorded. Unknown tokens (404) stay platform evidence."),
  platform("GET", "/v1/admin/features", "platform.feature.list", "platform.admin", "feature", null, ADMIN),
  platform("GET", "/v1/admin/slack-send-as-bot/outcomes", "platform.slack_bot.outcomes.read", "platform.admin", "platform_report", null, `${ADMIN} Operational Slack bot outcomes across organizations: counts, reason codes, limits and daily series. No message text.`),
  platform("GET", "/v1/admin/feature-usage", "platform.feature_usage.read", "platform.admin", "platform_report", null, `${ADMIN} Per feature across organizations: organizations with it on, members who used it (feature_usage) and, for background features, counts read from the stores that own them (automation_run, agent_check and agent_member_check, slack_send_as_bot rate_limit rows). Counts and reason codes only; no meeting titles, names or message text.`),
  platform("GET", "/v1/admin/feature-usage/:key", "platform.feature_usage.feature.read", "platform.admin", "feature", "key", `${ADMIN} One feature's counts and reason codes, by organization (organization names). No member names, meeting titles or message text.`),
  platform("PUT", "/v1/admin/features/:key", "platform.feature.rollout.update", "platform.admin", "feature", "key", `${ADMIN} Turns one feature on or off for everyone on the deployment and/or sets its kill switch; no organization's data changes, so platform evidence only (target the feature key). The admin MCP tool den_set_feature_rollout makes the same change and writes the same kind of platform evidence (method SERVICE, route service:feature.rollout.set).`),
]
