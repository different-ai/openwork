import { env } from "./env.js"

export function operatorVerifiesSsoDomains(domains: readonly string[]): boolean {
  const verified = env.ssoOperatorVerifiedDomains
  return domains.length > 0 && domains.every((domain) => verified.includes(domain.trim().toLowerCase()))
}
