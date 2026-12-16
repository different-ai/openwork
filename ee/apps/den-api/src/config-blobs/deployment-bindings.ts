import { configBlobSchema, configSecretSchema, flattenConfigAreas, nestConfigAreas, type ConfigPlan } from "@openwork/types/den/config-blobs"
import { resolveSsoDeploymentBindings } from "./deployment-sso-bindings.js"
import { isPlainObject, sha256 } from "./engine/util.js"
import { CONFIG_SECRET_ENV_NAMESPACE, isImportableEnvName } from "./env-secrets.js"

const AREA = "ai-gateway.providers"
const SSO_AREA = "settings.auth-security"

export function maskedClientSecret(value: string) {
  return /^(?:\[redacted\]|\[secret\]|<redacted>|x{8,})$|[*•●]{4,}/i.test(value.trim())
}

export function deploymentBindings(raw: unknown, allowed: (name: string) => boolean, source: NodeJS.ProcessEnv = process.env) {
  const parsed = configBlobSchema.safeParse(raw)
  if (!parsed.success) throw new Error("Invalid configuration envelope.")
  const blob = structuredClone(parsed.data)
  const flat = flattenConfigAreas(blob.areas)
  if (flat.errors.length) throw new Error(flat.errors[0])
  const keys = new Set<string>()
  const oauthPaths = new Set<string>()
  const used: string[] = []
  function binding(name: string, required = false) {
    if (!isImportableEnvName(name)) throw new Error(`Invalid binding name: ${name}`)
    if (!required && !Object.hasOwn(source, name)) return false
    if (!allowed(name) || !source[name]?.trim()) throw new Error(`Missing, empty or disallowed binding: ${name}`)
    used.push(name)
    return true
  }
  const providers = blob.scope.includes(AREA) ? flat.areas[AREA]?.items ?? [] : []
  for (const item of providers) {
    const { litellm, credentialSets } = item.spec
    const key = item.key?.toUpperCase().replace(/[._-]+/g, "_")
    if (key && keys.has(key)) throw new Error(`Duplicate or ambiguous provider binding key: ${key}`)
    if (key) keys.add(key)
    if (item.spec.providerId !== "litellm" || !isPlainObject(litellm) || litellm.mode !== "member" || (litellm.keySource !== "entra" && litellm.keySource !== "oidc")) continue
    if (!Array.isArray(credentialSets) || credentialSets.length !== 1 || !isPlainObject(credentialSets[0])) throw new Error("OAuth sign-in needs exactly one credential set.")
    const set = credentialSets[0]
    const prefix = key ? `${CONFIG_SECRET_ENV_NAMESPACE}PROVIDERS_${key}_OAUTH_` : null
    if (prefix) delete item.key
    const client = prefix && `${prefix}CLIENT_ID`
    if (client && binding(client)) set.oauthClientId = source[client]
    if (typeof set.oauthClientId !== "string" || !set.oauthClientId.trim() || set.oauthClientId.length > 255 || set.oauthClientId.trim() !== set.oauthClientId) throw new Error(`Invalid or missing OAuth client ID: ${client ?? "oauthClientId"}`)
    const original = set.oauthClientSecret
    if (original === undefined && !prefix) throw new Error("Provide a stable provider key or an explicit OAuth secret binding.")
    const path = `${AREA}/${key ?? sha256(JSON.stringify([item.spec.providerId, item.spec.settings]))}/oauthClientSecret`
    const input = isPlainObject(original) && Object.keys(original).length === 1 && typeof original.env === "string" ? { $secret: path, env: original.env } : original
    const parsedSecret = configSecretSchema.safeParse(original === undefined ? { $secret: path } : input)
    if (!parsedSecret.success) throw new Error("Use an OAuth secret binding, not a literal value.")
    const secret = parsedSecret.data
    if ([secret.env, secret.keep, secret.unset].filter(Boolean).length > 1) throw new Error("Conflicting OAuth secret decisions.")
    if (oauthPaths.has(secret.$secret)) throw new Error("Duplicate OAuth secret path.")
    oauthPaths.add(secret.$secret)
    const implicit = prefix && `${prefix}SECRET`
    if (secret.env) binding(secret.env, true)
    else if (implicit && !secret.keep && !secret.unset && binding(implicit)) secret.env = implicit
    else if (original === undefined) secret.keep = true
    if (secret.env && maskedClientSecret(source[secret.env] ?? "")) throw new Error(`Refusing masked client secret: ${secret.env}`)
    set.oauthClientSecret = secret
  }
  const authItems = blob.scope.includes(SSO_AREA) ? flat.areas[SSO_AREA]?.items ?? [] : []
  const sso = resolveSsoDeploymentBindings({ items: authItems, binding, source })
  const ssoItems = authItems.filter((item) => item.spec.kind === "sso-connection")
  function validate(plan: ConfigPlan) {
    for (const item of plan.areas.find(area => area.area === AREA)?.items ?? []) {
      const secret = item.secrets?.find(s => oauthPaths.has(s.path))
      if (!secret || item.op === "skip") continue
      if (secret.decision !== "env" && (!secret.targetHasValue || item.fields.some(f => f.path.endsWith(".oauthClientId") || f.path === "credentialSets"))) {
        throw new Error("A new or changed OAuth client needs its own secret binding.")
      }
    }
  }
  return { blob: { ...blob, areas: nestConfigAreas(flat.areas) }, used, validate, sso, ssoItems }
}
