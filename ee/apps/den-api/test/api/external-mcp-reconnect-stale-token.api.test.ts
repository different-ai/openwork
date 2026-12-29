import assert from "node:assert/strict"
import { createServer } from "node:http"
import { test, type TestContext } from "node:test"
import { SdkHttpError } from "@modelcontextprotocol/client"
import {
  EnterpriseMcpClientError,
  EnterpriseMcpOAuthContractError,
  createEnterpriseMcpClient,
  type EnterpriseMcpDiagnosticEvent,
  type EnterpriseMcpOAuthCredential,
  type EnterpriseMcpOAuthPersistence,
} from "@openwork/mcp-enterprise-client"
import {
  ExternalMcpDiagnosticTracker,
  createExternalMcpDiagnosticFetch,
} from "../../src/capability-sources/external-mcp-diagnostics.js"

const STORED_TOKEN = "stored-access"
const REFRESH_TOKEN = "stored-refresh"
const NEW_TOKEN = "new-access"
const REDIRECT_URI = "http://127.0.0.1/callback"
const AUTHORIZATION_ID = "new-authorization"
const STALE_RESPONSE = { error: "API token has expired or the request contains an invalid API token" }
const INSUFFICIENT_SCOPE = 'Bearer error="insufficient_scope", scope="notes:read"'
const CUSTOM_RESOURCE_METADATA = "/provider/oauth-resource"
const NOW = Date.now()
const TEN_MINUTES = 10 * 60_000

type Options = {
  storedTokenAccepted?: boolean
  deadTokenStatus?: 401 | 403
  anonymousForbidden?: boolean
  anonymousToolsForbidden?: boolean
  customResourceChallenge?: boolean
  mismatchedIssuer?: "metadata" | "discovery"
  hideDiscovery?: boolean
  expiresAt?: number
  savedAt?: number | null
  hasRefreshToken?: boolean
  rejectRefresh?: boolean
  forbidRefreshedAccount?: boolean
  insufficientScope?: boolean
  refuseToolAfterInitialize?: boolean
}

async function fixture(t: TestContext, options: Options = {}) {
  const wire: string[] = []
  const discoveryRequests: string[] = []
  const refreshTokens: Array<string | null> = []
  const server = createServer(async (request, response) => {
    const origin = `http://${request.headers.host}`
    const path = request.url ?? ""
    const json = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(payload))
    }
    if (path.startsWith("/.well-known/") || path === CUSTOM_RESOURCE_METADATA) discoveryRequests.push(path)
    if (path.startsWith("/.well-known/") && options.hideDiscovery) return void response.writeHead(404).end()
    if (options.customResourceChallenge ? path === CUSTOM_RESOURCE_METADATA : path.startsWith("/.well-known/oauth-protected-resource")) {
      json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
      return
    }
    if (path.startsWith("/.well-known/oauth-authorization-server")) {
      json(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
      })
      return
    }
    let raw = ""
    for await (const chunk of request) raw += String(chunk)
    if (path === "/token" && request.method === "POST") {
      const form = new URLSearchParams(raw)
      wire.push(form.get("grant_type") ?? "no grant type")
      refreshTokens.push(form.get("refresh_token"))
      if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== REFRESH_TOKEN || options.rejectRefresh) {
        json(400, { error: "invalid_grant" })
      } else {
        json(200, { access_token: NEW_TOKEN, token_type: "Bearer" })
      }
      return
    }
    if (path !== "/mcp" || request.method !== "POST") {
      response.writeHead(path === "/mcp" ? 405 : 404).end()
      return
    }
    const { method, id, params } = JSON.parse(raw) as { method: string; id?: number; params?: { protocolVersion?: string } }
    const token = request.headers.authorization?.replace(/^Bearer /, "")
    wire.push(`${method}:${token ?? "anonymous"}`)
    if (!token) {
      if (options.customResourceChallenge) return json(403, { error: "Sign-in required" }, { "www-authenticate": `Bearer resource_metadata="${origin}${CUSTOM_RESOURCE_METADATA}"` })
      if (options.anonymousForbidden || (options.anonymousToolsForbidden && method === "tools/list")) return json(403, { error: "Sign-in required" })
      if (!options.anonymousToolsForbidden) return void response.writeHead(401).end()
    }
    if (options.insufficientScope) return json(403, { error: "insufficient_scope" }, { "www-authenticate": INSUFFICIENT_SCOPE })
    if (token === STORED_TOKEN && !options.storedTokenAccepted) return json(options.deadTokenStatus ?? 403, STALE_RESPONSE)
    if (token === NEW_TOKEN && options.forbidRefreshedAccount) return json(403, { error: "Account is not allowed to use this resource" })
    if (method === "tools/call" && options.refuseToolAfterInitialize) return json(403, STALE_RESPONSE)
    if (id === undefined) return void response.writeHead(202).end()
    if (method === "initialize") {
      json(200, { jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-oauth-mcp", version: "1" } } })
    } else if (method === "tools/list") {
      json(200, { jsonrpc: "2.0", id, result: { tools: [{ name: "read_notes", inputSchema: { type: "object" } }] } })
    } else {
      json(200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } })
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  }))
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const origin = `http://127.0.0.1:${address.port}`
  const endpoint = `${origin}/mcp`

  const previous: EnterpriseMcpOAuthCredential = {
    tokens: { access_token: STORED_TOKEN, token_type: "Bearer", ...(options.hasRefreshToken === false ? {} : { refresh_token: REFRESH_TOKEN }) },
    expiresAt: options.expiresAt,
    savedAt: options.savedAt === null ? undefined : options.savedAt ?? NOW - TEN_MINUTES,
    revision: "1",
  }
  let credential: EnterpriseMcpOAuthCredential | undefined = structuredClone(previous)
  const state = { get credential() { return credential }, loads: 0, saves: 0, invalidations: 0, authorizations: [] as string[] }
  const persistence: EnterpriseMcpOAuthPersistence = {
    clientRegistrations: {
      load: async () => ({ clientInformation: { client_id: "client" }, revision: "1", source: "pre-registered" }),
      save: async () => { throw new Error("unexpected client registration") },
      invalidate: async () => { throw new Error("unexpected client registration invalidation") },
    },
    credentials: {
      load: async () => { state.loads += 1; return state.credential },
      save: async ({ tokens, expiresAt, source, expectedCredentialRevision }) => {
        assert.equal(source, "refresh")
        assert.equal(expectedCredentialRevision, state.credential?.revision)
        state.saves += 1
        credential = { tokens, expiresAt, savedAt: NOW, revision: "2" }
      },
      invalidate: async () => { state.invalidations += 1; credential = undefined },
    },
    authorizations: {
      begin: async ({ id }) => { state.authorizations.push(id) },
      load: async () => undefined,
      invalidate: async () => undefined,
    },
    ...(options.mismatchedIssuer === "discovery" ? {
      discovery: {
        load: async () => ({ authorizationServerUrl: origin }),
        save: async () => undefined,
        invalidate: async () => undefined,
      },
    } : {}),
  }
  const tracker = new ExternalMcpDiagnosticTracker("reference", { authType: "oauth", credentialMode: "per_member" })
  const events: EnterpriseMcpDiagnosticEvent[] = []
  const client = createEnterpriseMcpClient({
    diagnosticSink: (event) => { events.push(event) },
    fetch: createExternalMcpDiagnosticFetch({ fetch: globalThis.fetch, endpoint, tracker }),
    operationTimeoutMs: 10_000,
    clock: { now: () => NOW },
  })
  const input = {
    connection: {
      id: "connection",
      serverUrl: endpoint,
      authorization: {
        type: "oauth" as const,
        persistence,
        ...(options.mismatchedIssuer ? { configuration: { applicationType: "web" as const, authorizationServerIssuer: `${origin}/selected-issuer` } } : {}),
      },
    },
    redirectUri: REDIRECT_URI,
  }
  return { client, input, origin, wire, refreshTokens, state, previous, tracker, events, discoveryRequests }
}

async function expect403(promise: Promise<unknown>, tracker: ExternalMcpDiagnosticTracker, code?: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof EnterpriseMcpClientError)
    const { diagnostic } = tracker.error(error.cause)
    assert.equal(diagnostic.httpStatus, 403)
    if (code) assert.equal(diagnostic.code, code)
    return true
  })
}

for (const storedTokenAccepted of [false, true]) {
  test(`explicit reconnect starts a fresh authorization with a ${storedTokenAccepted ? "valid" : "dead"} stored token`, async (t) => {
    const { client, input, origin, state, previous, wire, refreshTokens } = await fixture(t, { storedTokenAccepted })
    const result = await client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true })

    assert.equal(result.status, "needs_auth")
    const url = new URL(result.authorizeUrl)
    assert.equal(`${url.origin}${url.pathname}`, `${origin}/authorize`)
    assert.equal(url.searchParams.get("state"), AUTHORIZATION_ID)
    assert.equal(url.searchParams.get("redirect_uri"), REDIRECT_URI)
    assert.deepEqual(state.authorizations, [AUTHORIZATION_ID])
    assert.deepEqual(state.credential, previous)
    assert.equal(state.loads, 0)
    assert.equal(state.saves, 0)
    assert.equal(state.invalidations, 0)
    assert.ok(wire.every((entry) => entry.endsWith(":anonymous")), "no stored token was sent")
    assert.deepEqual(refreshTokens, [])
  })
}

test("reconnect opens authorization after an anonymous plain 403 when the issuer can be discovered", async (t) => {
  const { client, input, origin, wire, state, previous } = await fixture(t, { anonymousForbidden: true })
  const result = await client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true })
  assert.equal(result.status, "needs_auth")
  const url = new URL(result.authorizeUrl)
  assert.equal(`${url.origin}${url.pathname}`, `${origin}/authorize`)
  assert.equal(url.searchParams.get("state"), AUTHORIZATION_ID)
  assert.ok(wire.includes("server/discover:anonymous"))
  assert.deepEqual(state.credential, previous)
  assert.equal(state.loads, 0)
  assert.equal(state.saves, 0)
  assert.equal(state.invalidations, 0)
})

test("reconnect opens authorization when anonymous initialization works but tools/list returns plain 403", async (t) => {
  const { client, input, origin, wire, state, previous } = await fixture(t, { anonymousToolsForbidden: true })
  const result = await client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true })
  assert.equal(result.status, "needs_auth")
  const url = new URL(result.authorizeUrl)
  assert.equal(`${url.origin}${url.pathname}`, `${origin}/authorize`)
  assert.deepEqual(wire, ["server/discover:anonymous", "initialize:anonymous", "notifications/initialized:anonymous", "tools/list:anonymous"])
  assert.deepEqual(state.credential, previous)
  assert.equal(state.loads, 0)
  assert.equal(state.saves, 0)
  assert.equal(state.invalidations, 0)
})

test("reconnect follows a non-default resource_metadata challenge from the anonymous 403", async (t) => {
  const { client, input, origin, discoveryRequests, state, previous } = await fixture(t, { customResourceChallenge: true })
  const result = await client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true })
  assert.equal(result.status, "needs_auth")
  const url = new URL(result.authorizeUrl)
  assert.equal(`${url.origin}${url.pathname}`, `${origin}/authorize`)
  assert.ok(discoveryRequests.includes(CUSTOM_RESOURCE_METADATA))
  assert.deepEqual(state.credential, previous)
  assert.equal(state.loads, 0)
  assert.equal(state.saves, 0)
  assert.equal(state.invalidations, 0)
})

for (const mismatchedIssuer of ["metadata", "discovery"] as const) {
  test(`reconnect preserves the ${mismatchedIssuer} issuer mismatch found after an anonymous 403`, async (t) => {
    const { client, input, wire, state, previous } = await fixture(t, { anonymousForbidden: true, mismatchedIssuer })
    await assert.rejects(client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true }), (error: unknown) => {
      assert.ok(error instanceof EnterpriseMcpClientError)
      assert.ok(error.cause instanceof EnterpriseMcpOAuthContractError, String(error.cause))
      assert.equal(error.cause.code, "MCP_OAUTH_ISSUER_MISMATCH")
      return true
    })
    assert.deepEqual(wire, ["server/discover:anonymous"])
    assert.deepEqual(state.authorizations, [])
    assert.deepEqual(state.credential, previous)
    assert.equal(state.loads, 0)
    assert.equal(state.saves, 0)
    assert.equal(state.invalidations, 0)
  })
}

test("reconnect surfaces the original anonymous 403 when no issuer can be discovered", async (t) => {
  const { client, input, events, state, previous, wire } = await fixture(t, { anonymousForbidden: true, hideDiscovery: true })
  await assert.rejects(client.connect({ ...input, authorizationId: AUTHORIZATION_ID, reauthorize: true }), (error: unknown) => {
    assert.ok(error instanceof EnterpriseMcpClientError)
    assert.ok(error.cause instanceof SdkHttpError)
    assert.equal(error.cause.data.status, 403)
    assert.ok(error.requestPhase === "mcp-discovery" || error.requestPhase === "mcp-initialize")
    return true
  })
  const failed = events.findLast((event) => event.kind === "operation" && event.outcome === "failed")
  assert.ok(failed?.kind === "operation")
  assert.equal(failed.httpStatus, 403)
  assert.ok(wire.includes("server/discover:anonymous"))
  assert.deepEqual(state.authorizations, [])
  assert.deepEqual(state.credential, previous)
  assert.equal(state.loads, 0)
  assert.equal(state.saves, 0)
  assert.equal(state.invalidations, 0)
})

test("a connect without explicit reconnect still surfaces the dead token's plain 403", async (t) => {
  const { client, input, tracker, wire, refreshTokens, state } = await fixture(t)
  await expect403(client.connect({ ...input, authorizationId: AUTHORIZATION_ID }), tracker)
  assert.deepEqual(wire, [`server/discover:${STORED_TOKEN}`])
  assert.deepEqual(refreshTokens, [])
  assert.deepEqual(state.authorizations, [])
})

for (const { label, options } of [
  { label: "unknown expiry and a grant saved ten minutes ago", options: { savedAt: NOW - TEN_MINUTES } },
  { label: "past expiry even on a recently saved grant", options: { expiresAt: NOW - 60_000, savedAt: NOW } },
  { label: "expiry five seconds away, within the expiration skew", options: { expiresAt: NOW + 5_000, savedAt: NOW } },
]) {
  test(`runtime refreshes and retries a plain first 403 with ${label}`, async (t) => {
    const { client, input, wire, refreshTokens, state } = await fixture(t, options)
    const tools = await client.listTools(input)

    assert.deepEqual(tools.map((tool) => tool.name), ["read_notes"])
    assert.deepEqual(wire.slice(0, 3), [`server/discover:${STORED_TOKEN}`, "refresh_token", `server/discover:${NEW_TOKEN}`])
    assert.ok(wire.includes(`tools/list:${NEW_TOKEN}`))
    assert.deepEqual(refreshTokens, [REFRESH_TOKEN])
    assert.equal(state.saves, 1)
    assert.equal(state.credential?.tokens.access_token, NEW_TOKEN)
  })
}

for (const { label, options } of [
  { label: "expiry is one hour away", options: { expiresAt: NOW + 3_600_000 } },
  { label: "expiry is unknown and the grant was saved less than ten minutes ago", options: { savedAt: NOW - TEN_MINUTES + 1 } },
  { label: "both expiry and save time are unknown", options: { savedAt: null } },
  { label: "there is no refresh token", options: { hasRefreshToken: false } },
  { label: "the provider reports insufficient_scope", options: { insufficientScope: true } },
]) {
  test(`runtime surfaces the first 403 without refreshing when ${label}`, async (t) => {
    const { client, input, tracker, wire, refreshTokens, state } = await fixture(t, options)
    await expect403(client.listTools(input), tracker, options.insufficientScope ? "MCP_OAUTH_INSUFFICIENT_SCOPE" : undefined)
    assert.deepEqual(wire, [`server/discover:${STORED_TOKEN}`])
    assert.deepEqual(refreshTokens, [])
    assert.equal(state.saves, 0)
  })
}

test("runtime does not refresh a plain 403 after the MCP session initialized successfully", async (t) => {
  const { client, input, tracker, wire, refreshTokens, state } = await fixture(t, { storedTokenAccepted: true, refuseToolAfterInitialize: true })
  await expect403(client.callTool({ ...input, toolName: "read_notes", arguments: {} }), tracker)
  assert.ok(wire.includes(`initialize:${STORED_TOKEN}`))
  assert.equal(wire.at(-1), `tools/call:${STORED_TOKEN}`)
  assert.deepEqual(refreshTokens, [])
  assert.equal(state.saves, 0)
})

test("invalid_grant after a plain 403 behaves the same as after a native 401", async (t) => {
  const run = async (deadTokenStatus: 401 | 403) => {
    const { client, input, tracker, wire, refreshTokens, state } = await fixture(t, { rejectRefresh: true, deadTokenStatus })
    let code: string | undefined
    await assert.rejects(client.listTools(input), (error: unknown) => {
      assert.ok(error instanceof EnterpriseMcpClientError)
      code = tracker.error(error.cause).diagnostic.code
      return true
    })
    assert.ok(code, `HTTP ${deadTokenStatus} reports a diagnostic code`)
    assert.deepEqual(wire, [`server/discover:${STORED_TOKEN}`, "refresh_token"], `HTTP ${deadTokenStatus} makes no MCP retry`)
    assert.deepEqual(refreshTokens, [REFRESH_TOKEN], `HTTP ${deadTokenStatus} attempts exactly one refresh`)
    assert.equal(state.saves, 0)
    assert.deepEqual(state.authorizations, [])
    return { code, invalidations: state.invalidations, credential: state.credential }
  }

  const [native, fallback] = await Promise.all([run(401), run(403)])
  assert.deepEqual(fallback, native)
})

test("runtime surfaces a forbidden account's second 403 without refreshing again in this or the next session", async (t) => {
  const { client, input, tracker, wire, refreshTokens, state } = await fixture(t, { forbidRefreshedAccount: true })
  await expect403(client.listTools(input), tracker)
  const firstSession = [`server/discover:${STORED_TOKEN}`, "refresh_token", `server/discover:${NEW_TOKEN}`]
  assert.deepEqual(wire, firstSession)
  assert.deepEqual(refreshTokens, [REFRESH_TOKEN])
  assert.equal(state.saves, 1)
  assert.equal(state.credential?.expiresAt, undefined)
  assert.equal(state.credential?.tokens.refresh_token, REFRESH_TOKEN)

  await expect403(client.listTools(input), tracker)
  assert.deepEqual(wire, [...firstSession, `server/discover:${NEW_TOKEN}`])
  assert.deepEqual(refreshTokens, [REFRESH_TOKEN])
  assert.equal(state.saves, 1)
})
