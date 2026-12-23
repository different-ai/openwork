import { domainToASCII } from "node:url"
import { or, eq, sql, type SQL } from "@openwork-ee/den-db/drizzle"
import type { SsoConnectionTable, SsoProviderTable } from "@openwork-ee/den-db/schema"
import { DNS_NAME_MAX_LENGTH, SSO_DOMAIN_MAX_LENGTH } from "@openwork-ee/den-sso"

const MAX_SERIALIZED_LENGTH = 255
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/

export type SsoDomainsResult =
  | { ok: true; domains: string[] }
  | { ok: false; message: string }

function domainProblem(domain: string): string | null {
  if (DOMAIN_PATTERN.test(domain)) {
    return domain.length > SSO_DOMAIN_MAX_LENGTH
      ? `"${domain}" is too long to verify: its DNS record name would pass the ${DNS_NAME_MAX_LENGTH}-character limit for DNS names.`
      : null
  }
  if (/[/:]/.test(domain)) return `"${domain}" is a web address. Enter only the email domain, like example.com.`
  const ascii = [...domain].some((character) => character.charCodeAt(0) > 127) ? domainToASCII(domain) : ""
  return DOMAIN_PATTERN.test(ascii)
    ? `"${domain}" has characters DNS cannot store as written. Enter its ASCII form instead: ${ascii}`
    : `"${domain}" is not a valid email domain. Enter domains like example.com.`
}

export function normalizeSsoDomains(value: string | readonly string[]): SsoDomainsResult {
  const entries = (typeof value === "string" ? [value] : value)
    .flatMap((entry) => entry.split(/[\s,]+/))
    .map((entry) => entry.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, ""))
    .filter(Boolean)
  const domains = [...new Set(entries)]
  if (domains.length === 0) return { ok: false, message: "Enter at least one email domain." }
  for (const domain of domains) {
    const problem = domainProblem(domain)
    if (problem) return { ok: false, message: problem }
  }
  if (serializeSsoDomains(domains).length > MAX_SERIALIZED_LENGTH) {
    return { ok: false, message: "These domains are too long together. Split them across two SSO connections." }
  }
  return { ok: true, domains }
}

export function serializeSsoDomains(domains: readonly string[]) {
  return domains.join(",")
}

export function parseSsoDomains(value: string | null | undefined): string[] {
  if (!value) return []
  return [...new Set(value.split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean))]
}

export function ssoDomainsCover(value: string | null | undefined, domain: string) {
  return parseSsoDomains(value).includes(domain.trim().toLowerCase())
}

export function ssoDomainColumnCovers(column: typeof SsoConnectionTable.domain | typeof SsoProviderTable.domain, domain: string): SQL {
  const normalized = domain.trim().toLowerCase()
  return or(eq(column, normalized), sql`FIND_IN_SET(${normalized}, ${column}) > 0`) ?? sql`FALSE`
}

const KNOWN_IDENTITY_PROVIDERS: ReadonlyArray<{ name: string; matches: (host: string) => boolean }> = [
  { name: "Microsoft Entra ID", matches: (host) => host === "login.microsoftonline.com" || host === "sts.windows.net" || host.endsWith(".microsoftonline.com") },
  { name: "Google Workspace", matches: (host) => host === "accounts.google.com" || host.endsWith(".google.com") },
  { name: "Okta", matches: (host) => host.endsWith(".okta.com") || host.endsWith(".oktapreview.com") || host.endsWith(".okta-emea.com") },
  { name: "OneLogin", matches: (host) => host.endsWith(".onelogin.com") },
  { name: "JumpCloud", matches: (host) => host.endsWith(".jumpcloud.com") || host === "jumpcloud.com" },
  { name: "Auth0", matches: (host) => host.endsWith(".auth0.com") },
  { name: "Ping Identity", matches: (host) => host.endsWith(".pingidentity.com") || host.endsWith(".pingone.com") },
  { name: "AWS IAM Identity Center", matches: (host) => host.endsWith(".amazonaws.com") || host.endsWith(".awsapps.com") },
  { name: "Keycloak", matches: (host) => host.includes("keycloak") },
]

export function defaultSsoConnectionName(issuer: string) {
  let host = ""
  try {
    host = new URL(issuer).hostname.toLowerCase()
  } catch {
    return "SSO"
  }
  return KNOWN_IDENTITY_PROVIDERS.find((provider) => provider.matches(host))?.name ?? (host || "SSO")
}

export function ssoConnectionDisplayName(connection: { name: string | null; issuer: string }) {
  return connection.name?.trim() || defaultSsoConnectionName(connection.issuer)
}
