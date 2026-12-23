import { eq } from "@openwork-ee/den-db/drizzle"
import { SsoConnectionTable } from "@openwork-ee/den-db/schema"
import type { AuditChangeCapture } from "../audit/request-capture.js"
import { createGuardedFetch, createRealmSafeFetch } from "../capability-sources/url-guard.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { DEPLOYMENT_SSO_TRUST_REQUIRED, deploymentSsoActivationBlocker, deploymentSsoTrust, type DeploymentSsoTrust } from "../sso-deployment-trust.js"
import {
  previewSsoDomainRecords,
  seedSsoDomainChallenge,
  ssoDomainVerificationRecordsFor,
  validSsoDomainVerificationToken,
  verifySsoConnectionDomains,
} from "../sso-domain-verification.js"
import { parseSsoDomains } from "../sso-domains.js"
import { checkOidcDiscovery, type OidcDiscoveryFailure, type OidcDiscoveryFetch } from "../sso-oidc-discovery.js"
import { enableDeploymentVerifiedSsoConnection } from "../sso-test-lifecycle.js"
import { deploymentSsoProviderId, getSsoAcsUrl, getSsoOidcRedirectUrl, getSsoProviderForConnection } from "../sso.js"
import { isPlainObject } from "./engine/util.js"

export { deploymentSsoActivationBlocker, deploymentSsoTrust, runWithDeploymentSsoTrust, type DeploymentSsoTrust } from "../sso-deployment-trust.js"

type SsoConnection = typeof SsoConnectionTable.$inferSelect

const TRUST_REQUIRED = DEPLOYMENT_SSO_TRUST_REQUIRED
const DEFAULT_OIDC_SCOPES = ["openid", "email", "profile"]
const DISCOVERY_FAILURES: Record<OidcDiscoveryFailure["code"], string> = {
  invalid_url: "the issuer is not a full https:// address",
  not_found: "the issuer has no discovery document",
  http_error: "the issuer's discovery document returned an error",
  unreachable: "the issuer could not be reached",
  blocked: "the issuer is not on a public https:// address",
  invalid_document: "the issuer's discovery document is not usable",
  issuer_mismatch: "the identity provider reports a different issuer",
}

function requireDomainToken(trust: DeploymentSsoTrust, connection: Pick<SsoConnection, "providerId" | "domain">) {
  const { domainToken: token, domainTokenBinding: binding } = trust
  const domains = parseSsoDomains(connection.domain).sort()
  const sameConnection = domains.length === trust.domainTokenDomains.length && domains.every((domain, index) => domain === trust.domainTokenDomains[index])
  if (binding && token && sameConnection && validSsoDomainVerificationToken(token)) return { ok: true as const, token, binding }
  if (binding && token && !sameConnection) {
    return { ok: false as const, message: `${binding} belongs to a different SSO connection of the file. Give this connection a key and its own OPENWORK_IMPORT_SSO_<KEY>_DOMAIN_TOKEN.` }
  }
  const problem = !binding || !token
    ? `${binding || "OPENWORK_IMPORT_SSO_<KEY>_DOMAIN_TOKEN"} is not set.`
    : `${binding} must contain 32 to 255 characters matching [A-Za-z0-9._=-].`
  const records = ssoDomainVerificationRecordsFor(connection).map(({ dnsName }) => dnsName).join(", ")
  return { ok: false as const, message: `${problem} Publish its value as a TXT record at ${records}.` }
}

async function lookUpDomainRecords(providerId: string, domains: readonly string[], token: string, binding: string): Promise<string | null> {
  const checks = await previewSsoDomainRecords({ providerId, domains, token })
  if (checks.length > 0 && checks.every((check) => check.status === "verified")) return null
  const details = checks.map(({ dnsName, message }) => `${dnsName}: ${message}`)
  return [
    `DNS verification failed. Publish the value of ${binding} in each required TXT record.`,
    ...(details.length ? details : ["No email domains were provided."]),
  ].join(" ")
}

export type DeploymentSsoCheck =
  | { ok: true; providerId: string; redirectUrl: string | null; acsUrl: string | null; warnings: string[] }
  | { ok: false; message: string }

export async function checkDeploymentSsoActivation(input: {
  organizationSlug: string
  spec: { protocol: "oidc" | "saml"; domains: readonly string[] }
  existing: { connection: Pick<SsoConnection, "providerId"> } | null
}): Promise<DeploymentSsoCheck> {
  const trust = deploymentSsoTrust()
  if (!trust) return { ok: false, message: TRUST_REQUIRED }
  const blocker = await deploymentSsoActivationBlocker()
  if (blocker) return { ok: false, message: blocker }

  const { existing, spec } = input
  let providerId: string
  try {
    providerId = existing?.connection.providerId ?? deploymentSsoProviderId(input.organizationSlug)
  } catch {
    return { ok: false, message: "The organization slug cannot be used in a sign-in callback address: use lowercase letters, digits and hyphens." }
  }
  const domainToken = requireDomainToken(trust, { providerId, domain: spec.domains.join(",") })
  if (!domainToken.ok) return domainToken
  const failure = await lookUpDomainRecords(providerId, spec.domains, domainToken.token, domainToken.binding)
  if (failure) return { ok: false, message: failure }

  const redirectUrl = spec.protocol === "oidc" ? getSsoOidcRedirectUrl(providerId) : null
  const acsUrl = spec.protocol === "saml" ? getSsoAcsUrl(providerId) : null
  const warnings = [redirectUrl
    ? `The OIDC redirect URL must already be registered at your identity provider: ${redirectUrl}`
    : `The SAML ACS URL must already be registered at your identity provider: ${acsUrl}`]
  return { ok: true, providerId, redirectUrl, acsUrl, warnings }
}

export async function checkDeploymentSsoRotation(connection: SsoConnection): Promise<{ ok: true } | { ok: false; message: string }> {
  const trust = deploymentSsoTrust()
  if (!trust) return { ok: false, message: TRUST_REQUIRED }
  const [current] = await db.$primary.select().from(SsoConnectionTable).where(eq(SsoConnectionTable.id, connection.id)).limit(1)
  const provider = current ? await getSsoProviderForConnection(current, db.$primary) : null
  if (!current || current.status !== "enabled" || provider?.domainVerified !== true) {
    return { ok: false, message: "This SSO connection is not enabled and verified, so its credentials can't be updated in place. Enable it in Settings › Auth & Security, then run the job again." }
  }
  const domainToken = requireDomainToken(trust, current)
  if (!domainToken.ok) return domainToken
  const failure = await lookUpDomainRecords(current.providerId, parseSsoDomains(current.domain), domainToken.token, domainToken.binding)
  return failure ? { ok: false, message: failure } : { ok: true }
}

export async function activateDeploymentSso(connection: SsoConnection, capture: AuditChangeCapture | null): Promise<{ ok: true } | { ok: false; message: string }> {
  const trust = deploymentSsoTrust()
  if (!trust) return { ok: false, message: TRUST_REQUIRED }
  const blocker = await deploymentSsoActivationBlocker()
  if (blocker) return { ok: false, message: blocker }

  const provider = await getSsoProviderForConnection(connection, db.$primary)
  if (!provider) return { ok: false, message: "The SSO provider for this connection was not found." }
  const domainToken = requireDomainToken(trust, connection)
  if (!domainToken.ok) return domainToken
  const failure = await lookUpDomainRecords(connection.providerId, ssoDomainVerificationRecordsFor(connection).map(({ domain }) => domain), domainToken.token, domainToken.binding)
  if (failure) return { ok: false, message: failure }

  if (provider.domainVerified !== true) {
    try {
      await seedSsoDomainChallenge(connection, domainToken.token)
    } catch {
      return { ok: false, message: `Could not store the SSO domain verification challenge from ${domainToken.binding}.` }
    }
    const verified = await verifySsoConnectionDomains(connection, new Headers())
    if (!verified.ok) return { ok: false, message: verified.message }
  }

  const enabled = await enableDeploymentVerifiedSsoConnection(connection, capture)
  return enabled.ok ? { ok: true } : { ok: false, message: enabled.message }
}

export async function normalizeDeploymentSsoItems(items: Array<{ spec: Record<string, unknown> }>, fetchImpl?: OidcDiscoveryFetch): Promise<void> {
  for (const { spec } of items) {
    if (spec.kind !== "sso-connection" || spec.protocol !== "oidc" || !isPlainObject(spec.oidc)) continue
    const oidc = spec.oidc
    if (!Array.isArray(oidc.scopes) || oidc.scopes.length === 0) oidc.scopes = [...DEFAULT_OIDC_SCOPES]
    if (oidc.tokenEndpointAuthentication == null) oidc.tokenEndpointAuthentication = "client_secret_basic"
    if (oidc.skipDiscovery !== false || typeof spec.issuer !== "string") continue
    const found = await checkOidcDiscovery(spec.issuer, fetchImpl ?? (env.allowPrivateMcpUrls ? createRealmSafeFetch() : createGuardedFetch()))
    if (!found.ok) throw new Error(`OIDC discovery failed for the SSO connection: ${DISCOVERY_FAILURES[found.code]}.`)
    spec.issuer = found.issuer
    oidc.skipDiscovery = true
    oidc.authorizationEndpoint = found.authorizationEndpoint
    oidc.tokenEndpoint = found.tokenEndpoint
    oidc.jwksEndpoint = found.jwksEndpoint
    oidc.userInfoEndpoint = found.userInfoEndpoint ?? null
  }
}
