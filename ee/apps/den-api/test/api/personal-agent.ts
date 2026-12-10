/**
 * A stand-in Personal Agent for API tests: it publishes a client metadata
 * document and a key set at an HTTPS origin, and signs the client assertions it
 * sends to the token and revocation endpoints. Nothing leaves the process: the
 * two documents are answered from memory when den-api fetches them.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose"
import { field, summary, text, type Call, type Session } from "./harness.js"

type Den = {
  request: (token: string | null, method: "GET" | "POST", pathname: string, options?: { headers?: Record<string, string>; body?: unknown; rawBody?: string }) => Promise<Call>
}

export type AssertionAlgorithm = "ES256" | "PS384"

export type PersonalAgentOptions = {
  origin?: string
  algorithm?: AssertionAlgorithm
  /** Replaces fields of the published client metadata document; `undefined` removes a field. */
  metadata?: Record<string, unknown>
}

export type AssertionOverrides = {
  /** Replaces claims of the client assertion; `undefined` removes a claim. */
  claims?: Record<string, unknown>
  algorithm?: AssertionAlgorithm
}

export type PersonalAgent = Awaited<ReturnType<typeof startPersonalAgent>>

const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"

function withOverrides(base: Record<string, unknown>, overrides: Record<string, unknown> | undefined) {
  const merged = { ...base, ...overrides }
  for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key]
  return merged
}

export function pkcePair() {
  const verifier = randomBytes(32).toString("base64url")
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }
}

export async function startPersonalAgent(options: PersonalAgentOptions = {}) {
  const origin = options.origin ?? `https://agent-${randomBytes(4).toString("hex")}.example`
  const clientId = `${origin}/agent.json`
  const jwksUri = `${origin}/jwks.json`
  const redirectUri = `${origin}/oauth/callback`
  const algorithm = options.algorithm ?? "ES256"

  const keys = new Map<AssertionAlgorithm, { privateKey: CryptoKey; kid: string }>()
  const published: JWK[] = []
  for (const alg of ["ES256", "PS384"] as const) {
    const pair = await generateKeyPair(alg, { extractable: true })
    const kid = `${alg.toLowerCase()}-${randomBytes(4).toString("hex")}`
    keys.set(alg, { privateKey: pair.privateKey, kid })
    published.push({ ...await exportJWK(pair.publicKey), kid, alg, use: "sig" })
  }

  let metadata = withOverrides({
    client_id: clientId,
    client_name: "Example Agent",
    jwks_uri: jwksUri,
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "private_key_jwt",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }, options.metadata)

  const documents = () => new Map<string, unknown>([[clientId, metadata], [jwksUri, { keys: published }]])
  const fetched: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const document = documents().get(url)
    if (document === undefined) return realFetch(input, init)
    fetched.push(url)
    return new Response(JSON.stringify(document), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
  }

  async function assertion(issuer: string, overrides: AssertionOverrides = {}) {
    const key = keys.get(overrides.algorithm ?? algorithm)
    if (!key) throw new Error("no key for that algorithm")
    const now = Math.floor(Date.now() / 1000)
    const claims = withOverrides({ iss: clientId, sub: clientId, aud: issuer, iat: now, exp: now + 60, jti: randomUUID() }, overrides.claims)
    return new SignJWT(claims).setProtectedHeader({ alg: overrides.algorithm ?? algorithm, kid: key.kid, typ: "JWT" }).sign(key.privateKey)
  }

  /** Sends a form request to an OAuth endpoint, authenticated with a client assertion unless one is supplied. */
  async function post(den: Den, pathname: string, issuer: string, params: Record<string, string>, clientAssertion?: string | null) {
    const body = new URLSearchParams(params)
    const signed = clientAssertion === undefined ? await assertion(issuer) : clientAssertion
    if (signed !== null) {
      body.set("client_assertion_type", ASSERTION_TYPE)
      body.set("client_assertion", signed)
    }
    return den.request(null, "POST", pathname, { headers: { "content-type": "application/x-www-form-urlencoded" }, rawBody: body.toString() })
  }

  /**
   * The person opens the authorization URL and answers the consent screen.
   * Returns where their browser is sent, and the PKCE verifier for the exchange.
   */
  async function signIn(den: Den, person: Session, input: { scope: string; approve?: string | false; resource?: string | null; redirectUri?: string; extra?: Record<string, string> }) {
    const headers = { cookie: person.cookie }
    const pkce = pkcePair()
    const state = randomBytes(8).toString("hex")
    const authorize = new URLSearchParams({
      client_id: clientId,
      redirect_uri: input.redirectUri ?? redirectUri,
      response_type: "code",
      scope: input.scope,
      state,
      prompt: "consent",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      ...input.extra,
    })
    if (input.resource) authorize.set("resource", input.resource)
    const started = await den.request(person.token, "GET", `/api/auth/oauth2/authorize?${authorize}`, { headers })
    const location = started.headers.get("location")
    if (!location) return { started, reply: null, state, verifier: pkce.verifier }
    const consent = new URL(location)
    const answered = await den.request(person.token, "POST", "/api/auth/oauth2/consent", {
      headers,
      body: { accept: input.approve !== false, scope: input.approve === false ? input.scope : input.approve ?? input.scope, oauth_query: consent.search.slice(1) },
    })
    if (answered.status !== 200) return { started, answered, reply: null, state, verifier: pkce.verifier }
    return { started, answered, reply: new URL(text(field(answered.body, "url"), `reply to the agent (${summary(answered)})`)), state, verifier: pkce.verifier }
  }

  return {
    origin,
    clientId,
    jwksUri,
    redirectUri,
    fetched,
    assertion,
    post,
    signIn,
    republish(next: Record<string, unknown>) {
      metadata = withOverrides(metadata, next)
    },
    close() {
      globalThis.fetch = realFetch
    },
  }
}
