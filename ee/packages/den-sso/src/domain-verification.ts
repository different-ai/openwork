/** Better Auth stores a provider's challenge under `_<prefix>-<providerId>`. */
export const SSO_DOMAIN_VERIFICATION_TOKEN_PREFIX = "better-auth-token"

export const SSO_DOMAIN_VERIFICATION_LABEL_PREFIX = "_openwork-sso-v1-"
/** Hex characters of the provider discriminator in the label: 96 bits. */
export const SSO_DOMAIN_VERIFICATION_DISCRIMINATOR_LENGTH = 24
export const SSO_DOMAIN_VERIFICATION_LABEL_LENGTH = SSO_DOMAIN_VERIFICATION_LABEL_PREFIX.length + SSO_DOMAIN_VERIFICATION_DISCRIMINATOR_LENGTH

export const DNS_LABEL_MAX_LENGTH = 63
export const DNS_NAME_MAX_LENGTH = 253
/** Some DNS providers cap the Host field of a record below the DNS label limit. */
export const DNS_PROVIDER_HOST_MAX_LENGTH = 60

/** The longest domain whose verification record still fits in a DNS name. */
export const SSO_DOMAIN_MAX_LENGTH = DNS_NAME_MAX_LENGTH - SSO_DOMAIN_VERIFICATION_LABEL_LENGTH - 1

/**
 * The key a provider's challenge is stored under. Deployments before the short
 * label also published the TXT record at this name.
 */
export function getSsoDomainVerificationChallengeKey(providerId: string) {
  return `_${SSO_DOMAIN_VERIFICATION_TOKEN_PREFIX}-${providerId}`
}

/** The DNS label for a provider, from its fixed-width lowercase hex discriminator. */
export function ssoDomainVerificationLabel(discriminator: string) {
  if (discriminator.length !== SSO_DOMAIN_VERIFICATION_DISCRIMINATOR_LENGTH || !/^[0-9a-f]+$/.test(discriminator)) {
    throw new Error("SSO domain verification discriminator must be lowercase hex of the fixed length.")
  }
  return `${SSO_DOMAIN_VERIFICATION_LABEL_PREFIX}${discriminator}`
}

/**
 * What to enter as Host in one DNS zone whose provider adds the zone itself.
 * `exceedsProviderHostLimit` is true past the strictest known Host field.
 */
export type SsoDomainVerificationHost = {
  zone: string
  host: string
  exceedsProviderHostLimit: boolean
}

/**
 * The TXT record of one domain: the full name it is looked up at, and its Host
 * in each zone the domain can be edited in, the domain's own zone first and
 * then each parent. Which zone applies depends on where the organization
 * manages its DNS.
 */
export type SsoDomainVerificationRecord = {
  domain: string
  dnsName: string
  hosts: SsoDomainVerificationHost[]
}

/** One derivation for what the admin is shown and what the verifier looks up. */
export function ssoDomainVerificationRecord(label: string, domain: string): SsoDomainVerificationRecord {
  const labels = domain.split(".")
  const hosts: SsoDomainVerificationHost[] = []
  for (let depth = 0; labels.length - depth >= 2; depth += 1) {
    const host = [label, ...labels.slice(0, depth)].join(".")
    hosts.push({ zone: labels.slice(depth).join("."), host, exceedsProviderHostLimit: host.length > DNS_PROVIDER_HOST_MAX_LENGTH })
  }
  return { domain, dnsName: `${label}.${domain}`, hosts }
}

/**
 * Whether one TXT record carries the challenge: the bare value, or
 * `<key>=<value>` for a key the record was published under.
 */
export function ssoDomainVerificationValueMatches(record: string, token: string, keys: readonly string[] = []) {
  const value = record.trim()
  if (!token) return false
  return value === token || keys.some((key) => value === `${key}=${token}`)
}
