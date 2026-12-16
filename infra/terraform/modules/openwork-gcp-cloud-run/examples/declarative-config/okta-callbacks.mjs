import { createPrivateKey, randomUUID, sign } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"

function requireValue(value, message) {
  if (!value) throw new Error(message)
  return value
}

async function request(url, options = {}) {
  const result = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) })
  if (!result.ok) throw new Error(`${options.method ?? "GET"} ${new URL(url).pathname}: HTTP ${result.status}`)
  return result.json()
}

async function authorize(origin, env) {
  const url = `${origin}/oauth2/v1/token`
  const client = requireValue(env.OKTA_API_CLIENT_ID, "Missing Okta service client ID")
  const kid = requireValue(env.OKTA_API_PRIVATE_KEY_ID, "Missing Okta signing key ID")
  const raw = requireValue(env.OKTA_API_PRIVATE_KEY, "Missing Okta signing key").trim()
  const key = createPrivateKey(raw.startsWith("{") ? { key: JSON.parse(raw), format: "jwk" } : raw.replaceAll("\\n", "\n"))
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString("base64url")
  const now = Math.floor(Date.now() / 1000)
  const data = `${encode({ alg: "RS256", kid })}.${encode({ iss: client, sub: client, aud: url, iat: now, exp: now + 120, jti: randomUUID() })}`
  const response = await request(url, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials", scope: "okta.apps.manage",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: `${data}.${sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")}`,
    }),
  })
  return requireValue(response.access_token, "Okta did not issue a management token")
}

export async function register(env, get = request, token = authorize) {
  const { DEN_WEB_URL: web, DEN_API_URL: api, OKTA_ORIGIN: origin, SSO_CLIENT_ID: sso, MODEL_CLIENT_ID: model } = env
  requireValue(/^https:\/\/[a-z0-9-]+\.(okta|oktapreview|okta-emea)\.com$/.test(origin) && origin === env.OKTA_ORG_URL, "Okta tenant must match the CI trust setting")
  requireValue(web === env.APPROVED_DEN_ORIGIN && /^https:\/\/[a-z0-9.-]+$/.test(web) && api === `https://api.${new URL(web).hostname}`, "Unapproved Den origin")
  requireValue(sso !== model && [sso, model].every(id => /^0oa[a-zA-Z0-9]{17}$/.test(id)), "Expected two distinct Okta app IDs")
  const slug = requireValue(env.DEN_ORG_SLUG, "Missing organization slug")
  const options = await get(`${web}/api/auth/sso-options?organizationSlug=${encodeURIComponent(slug)}`)
  const id = options.providers?.[0]?.providerId
  requireValue(options.providers?.length === 1 && /^[\w-]+$/.test(id ?? ""), "Expected one enabled SSO connection")
  const start = await get(`${web}/api/auth/sign-in/sso`, {
    method: "POST", headers: { origin: web, "content-type": "application/json" },
    body: JSON.stringify({ providerId: id, callbackURL: `${web}/` }),
  })
  const login = new URL(start.url)
  const callback = `${web}/api/auth/sso/callback/${id}`
  requireValue(login.origin === origin && login.pathname === "/oauth2/v1/authorize" &&
    login.searchParams.get("client_id") === sso && login.searchParams.get("redirect_uri") === callback,
  "Organization authorization endpoint, client or callback mismatch")
  const headers = { authorization: `Bearer ${await token(origin, env)}`, "content-type": "application/json" }
  for (const [client, uri] of [[sso, callback], [model, `${api}/v1/inference-providers/oauth/callback`]]) {
    const url = `${origin}/api/v1/apps/${client}`
    const app = await get(url, { headers })
    const redirects = app.settings?.oauthClient?.redirect_uris
    requireValue(app.id === client && app.status === "ACTIVE" && Array.isArray(redirects), "Expected an active OIDC client")
    if (redirects.includes(uri)) continue
    // Do not send masked credentials back to Okta in an app update.
    const { name, label, signOnMode, settings } = app
    redirects.push(uri)
    await get(url, { method: "PUT", headers, body: JSON.stringify({ name, label, signOnMode, settings }) })
    const saved = await get(url, { headers })
    requireValue(redirects.every(value => saved.settings.oauthClient.redirect_uris.includes(value)), "Okta redirect verification failed")
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    // Only retry the public readiness check. Never replay an uncertain PUT.
    for (let attempt = 0; attempt < 60; attempt++) {
      if (process.env.DEN_WEB_URL !== process.env.APPROVED_DEN_ORIGIN) break
      try {
        await request(`${process.env.DEN_WEB_URL}/api/runtime-config`)
        break
      } catch {
        if (attempt === 59) throw new Error("Den TLS or runtime configuration not ready; check DNS")
        await delay(10000)
      }
    }
    await register(process.env)
    console.log("Verified both Okta callbacks.")
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Invalid JSON in response or signing key" : error.message)
    process.exitCode = 1
  }
}
