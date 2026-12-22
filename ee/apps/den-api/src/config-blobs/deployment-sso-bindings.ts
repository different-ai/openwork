import { configSecretSchema } from "@openwork/types/den/config-blobs"
import type { DeploymentSsoTrust } from "../sso-deployment-trust.js"
import { maskedClientSecret } from "./deployment-bindings.js"
import { isPlainObject } from "./engine/util.js"
import { CONFIG_SECRET_ENV_NAMESPACE } from "./env-secrets.js"

const AREA = "settings.auth-security"

export type { DeploymentSsoTrust } from "../sso-deployment-trust.js"

type SsoBindingsInput = {
  items: Array<{ key?: string | null; name: string; spec: Record<string, unknown> }>
  binding: (name: string, required?: boolean) => boolean
  source: NodeJS.ProcessEnv
}

function resolveClientSecret(oidc: Record<string, unknown>, path: string, implicit: string, { binding, source }: SsoBindingsInput): string | undefined {
  let unbound: string | undefined
  const original = oidc.clientSecret
  const input = isPlainObject(original) && Object.keys(original).length === 1 && typeof original.env === "string" ? { $secret: path, env: original.env } : original
  const parsed = configSecretSchema.safeParse(original === undefined ? { $secret: path } : input)
  if (!parsed.success) throw new Error("Use a secret binding, not a literal value.")
  const secret = parsed.data
  if ([secret.env, secret.keep, secret.unset].filter(Boolean).length > 1) throw new Error("Conflicting OIDC secret decisions.")
  if (secret.keep || secret.unset) return unbound
  if (secret.env) binding(secret.env, true)
  else if (binding(implicit)) secret.env = implicit
  else if (original === undefined) {
    secret.keep = true
    unbound = implicit
  } else return unbound
  if (secret.env && maskedClientSecret(source[secret.env] ?? "")) throw new Error(`Refusing masked client secret: ${secret.env}`)
  oidc.clientSecret = secret
  return unbound
}

export function resolveSsoDeploymentBindings(input: SsoBindingsInput): DeploymentSsoTrust {
  const { items, binding, source } = input
  const connections = items.filter(item => item.spec.kind === "sso-connection" && item.key)
  const keys = new Set<string>()
  const trust: DeploymentSsoTrust = { domainToken: null, domainTokenBinding: null, domainTokenDomains: [] }

  function override(name: string): string | undefined {
    if (!binding(name)) return undefined
    const value = source[name]
    if (!value?.trim() || value !== value.trim()) throw new Error(`Empty or whitespace-padded binding: ${name}`)
    return value
  }

  for (const item of connections) {
    if (!item.key) continue
    const key = item.key.toUpperCase().replace(/[._-]+/g, "_")
    if (keys.has(key)) throw new Error(`Duplicate or ambiguous SSO binding key: ${key}`)
    keys.add(key)
    const prefix = `${CONFIG_SECRET_ENV_NAMESPACE}SSO_${key}_`
    const path = `${AREA}/${item.key.toLowerCase()}/oidc.clientSecret`
    const token = `${prefix}DOMAIN_TOKEN`
    if (binding(token)) {
      if (connections.length > 1) throw new Error(`Binding ${token} requires exactly one keyed SSO connection.`)
      trust.domainToken = source[token] ?? null
    }
    if (connections.length === 1) {
      trust.domainTokenBinding = token
      trust.domainTokenDomains = Array.isArray(item.spec.domains)
        ? item.spec.domains.filter((domain): domain is string => typeof domain === "string").map((domain) => domain.trim().toLowerCase()).sort()
        : []
    }

    const { spec } = item
    const issuer = override(`${prefix}ISSUER`)
    if (issuer !== undefined) spec.issuer = issuer
    if (isPlainObject(spec.oidc) && typeof spec.oidc.clientSecret === "string") throw new Error("Use a secret binding, not a literal value.")
    if (spec.protocol === "oidc") {
      const clientId = override(`${prefix}CLIENT_ID`)
      if (spec.oidc == null && clientId !== undefined) spec.oidc = { clientId }
      if (isPlainObject(spec.oidc)) {
        if (clientId !== undefined) spec.oidc.clientId = clientId
        if (issuer !== undefined) {
          spec.oidc.skipDiscovery = false
          spec.oidc.authorizationEndpoint = null
          spec.oidc.tokenEndpoint = null
          spec.oidc.jwksEndpoint = null
          spec.oidc.userInfoEndpoint = null
        }
        const unbound = resolveClientSecret(spec.oidc, path, `${prefix}CLIENT_SECRET`, input)
        if (unbound) trust.unboundClientSecret = unbound
      }
    } else if (spec.protocol === "saml") {
      const entryPoint = override(`${prefix}ENTRY_POINT`)
      if (spec.saml == null && entryPoint !== undefined) spec.saml = { entryPoint }
      if (isPlainObject(spec.saml)) {
        if (entryPoint !== undefined) spec.saml.entryPoint = entryPoint
        const cert = override(`${prefix}CERT`)
        if (cert !== undefined) {
          if (/PRIVATE KEY/i.test(cert)) throw new Error(`${prefix}CERT must be the identity provider's public signing certificate, not a private key.`)
          spec.saml.cert = cert
        }
      }
    }
    delete item.key
  }
  return trust
}
