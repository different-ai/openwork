/**
 * Den as an OAuth client of MCP servers: a sign-in reply naming the wrong
 * issuer or carrying a forged state is refused before Den asks for a token, a
 * genuine reply works only once, a reply is exchanged only for the person who
 * started the connection (another signed-in account is refused, a browser with
 * no OpenWork session must confirm the account first), a server declaring its
 * protected resource on another site is refused, a member cannot replace an
 * admin-provisioned connector by its key, and sign-in asks for every scope a
 * server's challenge names unless an admin asks for chosen scopes only. Ported from evals/core/den-manage-connectors*.e2e.test.ts
 * and evals/specs/mcp-oauth-response-issuer.test.ts, mcp-oauth-declared-resource.test.ts.
 */
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ConnectedAccountTable, ExternalMcpConnectionTable, OrgOAuthClientTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeHttpServer, startFakeMcpServer, startFakeOAuthMcpServer, summary, text, type Member } from "./harness.js"

/** Stands in for a native provider's token and identity endpoints, counting code exchanges. */
let nativeTokenRequests = 0
const nativeProvider = await startFakeHttpServer((request, _raw, response) => {
  if (request.url === "/token" && request.method === "POST") {
    nativeTokenRequests += 1
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "fake-native-access", token_type: "Bearer", expires_in: 3600, refresh_token: "fake-native-refresh" }))
    return
  }
  if (request.url === "/userinfo") {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sub: "fake-native-account", email: "olivia@provider.example.test" }))
    return
  }
  response.writeHead(404).end()
})
const den = await bootDen({ env: { DEN_GOOGLE_OAUTH_TOKEN_URL: `${nativeProvider.url}/token`, DEN_GOOGLE_OAUTH_USERINFO_URL: `${nativeProvider.url}/userinfo` } })
const issuer = await startFakeOAuthMcpServer({ responseIssuer: true })
const foreign = await startFakeOAuthMcpServer({ protectedResource: "https://mcp.example.com/mcp" })
/** Names every scope it supports in its sign-in challenge, although reading needs one. */
const greedy = await startFakeOAuthMcpServer({ challengeScopes: ["ads:read", "ads:manage", "pages:list"] })
const plain = await startFakeMcpServer({ tools: [{ name: "read_notes", description: "Read notes", text: "notes" }] })
after(async () => {
  await Promise.all([issuer.close(), foreign.close(), greedy.close(), plain.close(), nativeProvider.close()])
  await den.close()
})

let orgId = ""
let owner: Member
let sam: Member

before(async () => {
  const created = await den.createOrg(await den.signUp("Olivia Owner"), "Connectors org")
  orgId = created.orgId
  owner = created.owner
  sam = await den.newMember(owner, orgId, "Sam Member")
})

async function saveOAuthConnection(name: string, url: string, credentialMode: "shared" | "per_member"): Promise<string> {
  const created = await den.as(owner, orgId)("POST", "/v1/mcp-connections", { name, url, authType: "oauth", credentialMode, access: { orgWide: true } })
  assert.equal(created.status, 200, summary(created))
  return text(field(created.body, "id"), "connection id")
}

async function connected(connectionId: string): Promise<boolean> {
  const listed = await den.as(owner, orgId)("GET", "/v1/mcp-connections?scope=manageable")
  return field(list(field(listed.body, "connections")).find((row) => row.id === connectionId), "connected") === true
}

/** The member clicks Sign in; the browser follows the provider's authorize redirect back toward Den. */
async function providerReply(connectionId: string, starter: Member = owner): Promise<URL> {
  const started = await den.as(starter, orgId)("GET", `/v1/mcp-connections/${connectionId}/connect/start`)
  assert.equal(started.status, 200, summary(started))
  assert.equal(field(started.body, "status"), "needs_auth", summary(started))
  const authorizeUrl = text(field(started.body, "authorizeUrl"), "authorize URL")
  const redirect = await fetch(authorizeUrl, { redirect: "manual" })
  assert.equal(redirect.status, 302)
  return new URL(text(redirect.headers.get("location"), "provider redirect"))
}

/**
 * The browser lands on Den's callback with whatever the reply carries.
 * `browser` is who is signed in to OpenWork there: the owner who started the
 * connection unless a test says otherwise, or null for a browser with no session.
 */
async function visit(callback: URL, browser: Member | null = owner): Promise<{ status: number; tokenRequests: number; page: string; headers: Headers }> {
  const before = issuer.tokenRequests() + nativeTokenRequests
  const reply = await den.request(null, "GET", `${callback.pathname}${callback.search}`, browser ? { headers: { cookie: browser.cookie } } : {})
  return { status: reply.status, tokenRequests: issuer.tokenRequests() + nativeTokenRequests - before, page: reply.text, headers: reply.headers }
}

/** The reply again, carrying the confirmation the page's Continue button submits. */
function confirmedReply(callback: URL, page: string): URL {
  const confirmed = new URL(callback)
  confirmed.searchParams.set("confirm", text(page.match(/name="confirm" value="([^"]+)"/)?.[1], "confirmation"))
  return confirmed
}

test("a sign-in reply with the wrong issuer or a forged state is refused before Den asks for a token; the genuine reply works once", async () => {
  const id = await saveOAuthConnection("Issuer Notes", issuer.mcpUrl, "per_member")

  const wrong = await providerReply(id)
  assert.equal(wrong.searchParams.get("iss"), issuer.url, "the provider names itself")
  wrong.searchParams.set("iss", "https://other-issuer.example.test")
  const wrongIssuer = await visit(wrong)
  assert.equal(wrongIssuer.status, 400)
  assert.equal(wrongIssuer.tokenRequests, 0)
  assert.equal(await connected(id), false)

  const forged = await providerReply(id)
  forged.searchParams.set("state", "forged-state")
  const forgedState = await visit(forged)
  assert.equal(forgedState.status, 400)
  assert.equal(forgedState.tokenRequests, 0)
  assert.equal(await connected(id), false)

  const real = await providerReply(id)
  const genuine = await visit(real)
  assert.equal(genuine.status, 200)
  assert.equal(genuine.tokenRequests, 1)
  assert.equal(await connected(id), true)

  const replay = await visit(real)
  assert.equal(replay.status, 400)
  assert.equal(replay.tokenRequests, 0)
})

async function storedGrant(id: string, mode: "per_member" | "shared", member: Member = owner) {
  const connectionId = normalizeDenTypeId("externalMcpConnection", id)
  const { db } = await import("../../src/db.js")
  const [row] = mode === "per_member"
    ? await db.$primary.select().from(ConnectedAccountTable).where(and(
        eq(ConnectedAccountTable.organizationId, orgId),
        eq(ConnectedAccountTable.orgMembershipId, member.memberId),
        eq(ConnectedAccountTable.providerId, connectionId),
      ))
    : await db.$primary.select().from(ExternalMcpConnectionTable).where(eq(ExternalMcpConnectionTable.id, connectionId))
  assert.ok(row)
  return { accessToken: row.accessToken, refreshToken: row.refreshToken, tokenType: row.tokenType, expiresAt: row.expiresAt, updatedAt: row.updatedAt }
}

for (const mode of ["per_member", "shared"] as const) {
  test(`reconnecting a ${mode} sign-in preserves the stored grant until callback and never inherits its refresh token`, async (t) => {
    const fake = await startFakeOAuthMcpServer()
    t.after(() => fake.close())
    const id = await saveOAuthConnection("Reconnect Notes", fake.mcpUrl, mode)

    assert.equal((await visit(await providerReply(id))).status, 200)
    const saved = await storedGrant(id, mode)
    assert.ok(saved.accessToken)
    assert.ok(saved.refreshToken)
    fake.expireAccessToken(saved.accessToken)
    fake.omitRefreshToken()

    const denied = await providerReply(id)
    assert.deepEqual(await storedGrant(id, mode), saved, "starting reconnect preserves the entire grant, including its save time")
    denied.searchParams.delete("code")
    denied.searchParams.set("error", "access_denied")
    assert.equal((await visit(denied)).status, 400)
    assert.deepEqual(await storedGrant(id, mode), saved, "abandoning reconnect preserves the grant and save time")

    const callback = await providerReply(id)
    assert.equal(fake.tokenRequests(), 1, "starting or abandoning reconnect exchanges no token")
    assert.deepEqual(await storedGrant(id, mode), saved)
    assert.equal((await visit(callback)).status, 200)
    assert.equal(fake.tokenRequests(), 2)
    const replacement = await storedGrant(id, mode)
    assert.ok(replacement.accessToken)
    assert.notEqual(replacement.accessToken, saved.accessToken)
    assert.equal(replacement.refreshToken, null)
  })
}

test("a failed reconnect callback after a successful code exchange keeps the old grant", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const mode = "per_member"
  const id = await saveOAuthConnection("Reconnect Callback Notes", fake.mcpUrl, mode)
  assert.equal((await visit(await providerReply(id))).status, 200)
  const saved = await storedGrant(id, mode)
  assert.ok(saved.accessToken)
  assert.ok(saved.refreshToken)

  const callback = await providerReply(id)
  const before = fake.requests.length
  fake.refuseMcp({ status: 403, body: { error: "The new grant has no access to this resource" } })
  assert.equal((await visit(callback)).status, 400)
  assert.equal(fake.tokenRequests(), 2, "the failed callback exchanged its authorization code")
  assert.deepEqual(fake.requests.slice(before).filter(({ path }) => path === "/token" || path === "/mcp").map(({ path }) => path), ["/token", "/mcp"])
  assert.deepEqual(await storedGrant(id, mode), saved)
})

test("members can sign in again after the provider forgets its clients and a tool call registers a new one", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const id = await saveOAuthConnection("Forgotten Client Notes", fake.mcpUrl, "per_member")
  const first = await providerReply(id)
  assert.equal(first.pathname, "/v1/mcp-connections/oauth/callback", "a new connection signs in through the shared callback")
  assert.equal((await visit(first)).status, 200)

  fake.forgetClientsAndGrants()
  const token = await den.mintMcpToken(owner, orgId)
  await den.callMcpTool(token, "execute_capability", { name: `mcp:${id}:read_notes`, body: {} })
  assert.equal(fake.registeredRedirectUris().length, 1, "the tool call registered a new client")

  const again = await visit(await providerReply(id))
  assert.equal(again.status, 200, again.page)
  assert.deepEqual(fake.registeredRedirectUris().map((uri) => new URL(uri).pathname), ["/v1/mcp-connections/oauth/callback"])
})

test("signing in repairs a shared connection whose registered client points at the connection's own callback", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const id = await saveOAuthConnection("Mismatched Client Notes", fake.mcpUrl, "per_member")
  const first = await providerReply(id)
  const { db } = await import("../../src/db.js")
  const matchClient = and(eq(OrgOAuthClientTable.organizationId, normalizeDenTypeId("organization", orgId)), eq(OrgOAuthClientTable.providerId, id))
  const [client] = await db.$primary.select().from(OrgOAuthClientTable).where(matchClient)
  assert.ok(client?.extra)
  await db.update(OrgOAuthClientTable).set({
    extra: { ...client.extra, registeredRedirectUri: `${first.origin}/v1/mcp-connections/${id}/connect/callback` },
  }).where(matchClient)
  fake.forgetClientsAndGrants()

  const reply = await providerReply(id)
  assert.equal(reply.pathname, "/v1/mcp-connections/oauth/callback")
  const signedIn = await visit(reply)
  assert.equal(signedIn.status, 200, signedIn.page)
  assert.equal(await connected(id), true)
})

test("a starter who loses connection management permission cannot replace a shared grant", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const admin = await den.newMember(owner, orgId, "Former Connector Admin", "admin")
  const id = await saveOAuthConnection("Shared Grant Permissions", fake.mcpUrl, "shared")
  assert.equal((await visit(await providerReply(id))).status, 200)
  const saved = await storedGrant(id, "shared")
  assert.ok(saved.accessToken)

  const callback = await providerReply(id, admin)
  const demoted = await den.as(owner, orgId)("POST", `/v1/members/${admin.memberId}/role`, { role: "member" })
  assert.equal(demoted.status, 200, summary(demoted))
  const signedIn = await den.signIn(admin.email)
  assert.equal(signedIn.status, 200, summary(signedIn))
  const demotedStarter = {
    ...admin,
    token: text(field(signedIn.body, "token"), "session token"),
    cookie: text(signedIn.headers.get("set-cookie")?.split(";")[0], "session cookie"),
  }
  const refused = await den.as(demotedStarter, orgId)("GET", `/v1/mcp-connections/${id}/connect/start`)
  assert.equal(refused.status, 403, summary(refused))

  assert.equal((await visit(callback, demotedStarter)).status, 403)
  assert.equal(fake.tokenRequests(), 1, "the revoked starter cannot exchange a code")
  assert.deepEqual(await storedGrant(id, "shared"), saved)
})

test("a member who loses connector access cannot complete a per-member reconnect", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const id = await saveOAuthConnection("Member Grant Permissions", fake.mcpUrl, "per_member")
  assert.equal((await visit(await providerReply(id, sam), sam)).status, 200)
  const saved = await storedGrant(id, "per_member", sam)
  assert.ok(saved.accessToken)

  const callback = await providerReply(id, sam)
  const revoked = await den.as(owner, orgId)("PUT", `/v1/mcp-connections/${id}/access`, {
    access: { orgWide: false, memberIds: [owner.memberId], teamIds: [] },
  })
  assert.equal(revoked.status, 200, summary(revoked))
  const refused = await den.as(sam, orgId)("GET", `/v1/mcp-connections/${id}/connect/start`)
  assert.equal(refused.status, 403, summary(refused))

  assert.equal((await visit(callback, sam)).status, 403)
  assert.equal(fake.tokenRequests(), 1, "the revoked member cannot exchange a code")
  assert.deepEqual(await storedGrant(id, "per_member", sam), saved)
})

test("shared readiness preserves the grant's age, refresh preserves connectedAt, and reconnect advances it", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const id = await saveOAuthConnection("Shared Credential Dates", fake.mcpUrl, "shared")
  assert.equal((await visit(await providerReply(id))).status, 200)
  const { db } = await import("../../src/db.js")
  const matchId = eq(ExternalMcpConnectionTable.id, normalizeDenTypeId("externalMcpConnection", id))
  const load = async () => {
    const [row] = await db.$primary.select().from(ExternalMcpConnectionTable).where(matchId)
    assert.ok(row)
    return row
  }
  const connected = await load()
  assert.ok(connected.accessToken)
  assert.ok(connected.connectedAt)
  assert.equal(connected.credentialHealth?.status, "ready")
  const old = new Date(Date.now() - 11 * 60_000)
  await db.update(ExternalMcpConnectionTable).set({
    expiresAt: null,
    readinessCheck: null,
    updatedAt: old,
    credentialHealth: { ...connected.credentialHealth, checkedAt: old.toISOString() },
  }).where(matchId)

  const check = () => den.as(owner, orgId)("POST", `/v1/mcp-connections/${id}/check`)
  const ready = await check()
  assert.equal(ready.status, 200, summary(ready))
  assert.equal(field(ready.body, "readiness", "status"), "ready")
  const checked = await load()
  assert.equal(checked.readinessCheck?.checkedAt, field(ready.body, "readiness", "checkedAt"))
  assert.notEqual(checked.updatedAt.getTime(), old.getTime(), "readiness rewrites the row timestamp")
  assert.equal(checked.credentialHealth?.checkedAt, old.toISOString(), "readiness doesn't change the token save timestamp")
  assert.equal(fake.tokenRequests(), 1)

  const appTime = new Date()
  await db.update(ExternalMcpConnectionTable).set({ updatedAt: appTime }).where(matchId)
  assert.deepEqual((await load()).updatedAt, appTime, "the row timestamp is recent even on a MySQL server with a different time zone")
  fake.expireAccessToken(connected.accessToken)
  const refreshedCheck = await check()
  assert.equal(refreshedCheck.status, 200, summary(refreshedCheck))
  const refreshed = await load()
  assert.equal(fake.tokenRequests(), 2, "the old unknown-expiry token still refreshes after a recent readiness check")
  assert.ok(refreshed.accessToken)
  assert.notEqual(refreshed.accessToken, connected.accessToken)
  assert.deepEqual(refreshed.connectedAt, connected.connectedAt)
  assert.ok(Date.parse(refreshed.credentialHealth?.checkedAt ?? "") > old.getTime())

  const { DenEnterpriseMcpOAuthPersistence } = await import("../../src/capability-sources/enterprise-mcp-oauth-persistence.js")
  const persistence = new DenEnterpriseMcpOAuthPersistence(refreshed)
  const context = { connectionId: refreshed.id, signal: new AbortController().signal, commitExpiresAt: Date.now() + 10_000 }
  const credential = await persistence.credentials.load(context)
  assert.ok(credential)
  await persistence.credentials.save({ context, source: "refresh", tokens: credential.tokens, expectedCredentialRevision: credential.revision })
  assert.deepEqual((await load()).connectedAt, connected.connectedAt, "the non-exclusive refresh save also preserves connectedAt")

  const future = new Date(Date.now() + 60_000)
  await db.update(ExternalMcpConnectionTable).set({ connectedAt: future }).where(matchId)
  assert.equal((await visit(await providerReply(id))).status, 200)
  const reconnected = await load()
  assert.equal(fake.tokenRequests(), 3)
  assert.ok(reconnected.connectedAt)
  assert.equal(reconnected.connectedAt.getTime(), future.getTime() + 1, "a shared reconnect advances connectedAt even if the wall clock is behind")
})

test("the ninth pending OAuth sign-in replaces the oldest, and the newest completes", async (t) => {
  const fake = await startFakeOAuthMcpServer()
  t.after(() => fake.close())
  const id = await saveOAuthConnection("Multiple Sign-in Notes", fake.mcpUrl, "shared")
  const oldest = await providerReply(id)
  for (let i = 1; i < 8; i += 1) await providerReply(id)
  const newest = await providerReply(id)

  assert.equal((await visit(oldest)).status, 400)
  assert.equal(fake.tokenRequests(), 0, "the dropped authorization cannot exchange its code")
  assert.equal((await visit(newest)).status, 200)
  assert.equal(fake.tokenRequests(), 1)
  assert.equal(await connected(id), true)
})

test("usable connectedAt tracks the creator's own reconnect, not another member's sign-in", async () => {
  const id = await saveOAuthConnection("Member Connection Dates", issuer.mcpUrl, "per_member")
  const connectedAt = async (caller: Member, scope: "usable" | "manageable") => {
    const reply = await den.as(caller, orgId)("GET", `/v1/mcp-connections?scope=${scope}`)
    assert.equal(reply.status, 200, summary(reply))
    const row = list(field(reply.body, "connections")).find((candidate) => candidate.id === id)
    return text(field(row, "connectedAt"), `${scope} connectedAt`)
  }

  assert.equal((await visit(await providerReply(id))).status, 200)
  const creatorTime = await connectedAt(owner, "usable")
  assert.equal(await connectedAt(owner, "manageable"), creatorTime)

  assert.equal((await visit(await providerReply(id, sam), sam)).status, 200)
  const teammateTime = await connectedAt(sam, "usable")
  assert.ok(Date.parse(teammateTime) > Date.parse(creatorTime), "the teammate signed in later")
  assert.equal(await connectedAt(owner, "usable"), creatorTime, "the teammate's sign-in must not look like the creator reconnected")
  assert.equal(await connectedAt(owner, "manageable"), teammateTime)

  assert.equal((await visit(await providerReply(id))).status, 200)
  assert.ok(Date.parse(await connectedAt(owner, "usable")) > Date.parse(creatorTime), "the creator's reconnect advances their own timestamp")
})

test("a sign-in reply is exchanged only for the person who started the connection", async () => {
  const id = await saveOAuthConnection("Starter Notes", issuer.mcpUrl, "per_member")

  // The reply reaches a browser signed in to OpenWork as someone else.
  const other = await visit(await providerReply(id), sam)
  assert.equal(other.status, 403)
  assert.equal(other.tokenRequests, 0)
  assert.equal(await connected(id), false)

  // The reply reaches a browser with no OpenWork session: Den names the account and waits.
  const earlier = await providerReply(id)
  const earlierAsked = await visit(earlier, null)
  const reply = await providerReply(id)
  const asked = await visit(reply, null)
  assert.equal(asked.status, 200)
  assert.equal(asked.tokenRequests, 0)
  assert.match(asked.page, /Confirm this connection/)
  assert.ok(asked.page.includes(owner.email), "the page names the account")
  assert.ok(asked.page.includes("Connectors org"), "the page names the organization")
  assert.equal(asked.headers.get("content-security-policy"), "frame-ancestors 'none'", "the page with the Continue button cannot be framed")
  assert.equal(await connected(id), false)

  // A confirmation issued for another reply does not continue this one.
  const borrowed = new URL(reply)
  borrowed.searchParams.set("confirm", text(confirmedReply(earlier, earlierAsked.page).searchParams.get("confirm"), "earlier confirmation"))
  const stillAsked = await visit(borrowed, null)
  assert.equal(stillAsked.status, 200)
  assert.equal(stillAsked.tokenRequests, 0)
  assert.match(stillAsked.page, /Confirm this connection/)
  assert.equal(await connected(id), false)

  const finished = await visit(confirmedReply(reply, asked.page), null)
  assert.equal(finished.status, 200)
  assert.equal(finished.tokenRequests, 1)
  assert.equal(await connected(id), true)
})

test("a native provider reply is exchanged only for the person who started the connection", async () => {
  const saved = await den.as(owner, orgId)("POST", "/v1/oauth-providers/google-workspace/client", { clientId: "fake-native-client", clientSecret: "fake-native-secret" })
  assert.equal(saved.status, 200, summary(saved))
  const nativeConnected = async (): Promise<boolean> => field((await den.as(owner, orgId)("GET", "/v1/oauth-providers/google-workspace/status")).body, "connected") === true
  /** Owner clicks Connect; the provider approves and redirects back toward Den. */
  const nativeReply = async (): Promise<URL> => {
    const started = await den.as(owner, orgId)("GET", "/v1/oauth-providers/google-workspace/connect/start")
    assert.equal(started.status, 200, summary(started))
    const authorize = new URL(text(field(started.body, "authorizeUrl"), "authorize URL"))
    const callback = new URL(text(authorize.searchParams.get("redirect_uri"), "redirect URI"))
    callback.searchParams.set("code", "fake-native-code")
    callback.searchParams.set("state", text(authorize.searchParams.get("state"), "state"))
    return callback
  }

  const other = await visit(await nativeReply(), sam)
  assert.equal(other.status, 403)
  assert.equal(other.tokenRequests, 0)
  assert.equal(await nativeConnected(), false)

  const reply = await nativeReply()
  const asked = await visit(reply, null)
  assert.equal(asked.status, 200)
  assert.equal(asked.tokenRequests, 0)
  assert.match(asked.page, /Confirm this connection/)
  assert.ok(asked.page.includes(owner.email), "the page names the account")
  assert.equal(await nativeConnected(), false)

  const finished = await visit(confirmedReply(reply, asked.page), null)
  assert.equal(finished.tokenRequests, 1)
  assert.equal(await nativeConnected(), true)

  // The person who started it, signed in to OpenWork in the same browser, is not asked.
  const direct = await visit(await nativeReply(), owner)
  assert.equal(direct.tokenRequests, 1)
})

test("Den refuses to sign in to a server that declares its protected resource on another site", async () => {
  const id = await saveOAuthConnection("Lookalike Notes", foreign.mcpUrl, "shared")
  // The same fake without the foreign resource signs in fine (previous test), so the resource is the only difference.
  const started = await den.as(owner, orgId)("GET", `/v1/mcp-connections/${id}/connect/start`)
  assert.equal(started.status, 424, summary(started))
  assert.equal(field(started.body, "error"), "oauth_handshake_failed")
  assert.equal(field(started.body, "authorizeUrl"), undefined)
  assert.deepEqual(foreign.requests.filter((entry) => entry.path === "/authorize" || entry.path === "/token" || entry.path === "/register"), [])
  assert.equal(await connected(id), false)
})

test("a member cannot replace a connector an admin provisioned by its key, and it stays as the admin left it", async () => {
  const externalKey = `provisioned-notes-${den.stamp}`
  const input = { name: "Provisioned Notes", url: `${plain.url}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true } }
  const created = await den.as(owner, orgId)("PUT", `/v1/mcp-connections/by-key/${externalKey}`, input)
  assert.equal(created.status, 201, summary(created))

  const denied = await den.as(sam, orgId)("PUT", `/v1/mcp-connections/by-key/${externalKey}`, { ...input, name: "Sam's Notes", url: "http://127.0.0.1:9/mcp" })
  assert.equal(denied.status, 403, summary(denied))

  const listed = await den.as(owner, orgId)("GET", "/v1/mcp-connections?scope=manageable")
  const rows = list(field(listed.body, "connections")).filter((row) => row.externalKey === externalKey)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.name, "Provisioned Notes")
  assert.equal(rows[0]?.url, `${plain.url}/mcp`)
})

test("sign-in asks for every scope a server's challenge names unless an admin asks for chosen scopes only", async () => {
  const settings = { name: "Ads reports", url: `${greedy.url}/mcp`, authType: "oauth", credentialMode: "per_member", access: { orgWide: true, memberIds: [], teamIds: [] } }
  /** The scopes Den asks the provider for when the owner clicks Sign in. */
  const scopesAsked = async (connectionId: string): Promise<string[]> => {
    const started = await den.as(owner, orgId)("GET", `/v1/mcp-connections/${connectionId}/connect/start`)
    assert.equal(started.status, 200, summary(started))
    const authorize = new URL(text(field(started.body, "authorizeUrl"), "authorize URL"))
    return (authorize.searchParams.get("scope") ?? "").split(" ").filter(Boolean).sort()
  }
  /** Saves settings the way the settings page does: against the version it last read. Starting a sign-in also touches the connection. */
  const save = async (connectionId: string, changes: Record<string, unknown>) => {
    const listed = await den.as(owner, orgId)("GET", "/v1/mcp-connections?scope=manageable")
    const expectedUpdatedAt = text(field(list(field(listed.body, "connections")).find((row) => row.id === connectionId), "updatedAt"), "updated at")
    return den.as(owner, orgId)("PUT", `/v1/mcp-connections/${connectionId}`, { ...settings, expectedUpdatedAt, ...changes })
  }

  const created = await den.as(owner, orgId)("POST", "/v1/mcp-connections", { ...settings, requestedScopes: ["ads:read"] })
  assert.equal(created.status, 200, summary(created))
  const connectionId = text(field(created.body, "id"), "connection id")
  assert.equal(field(created.body, "requestSelectedScopesOnly"), false)
  // A chosen scope is added to the challenge's; it never removes one.
  assert.deepEqual(await scopesAsked(connectionId), ["ads:manage", "ads:read", "pages:list"])

  const only = await save(connectionId, { requestSelectedScopesOnly: true })
  assert.equal(only.status, 200, summary(only))
  assert.equal(field(only.body, "requestSelectedScopesOnly"), true)
  assert.deepEqual(await scopesAsked(connectionId), ["ads:read"])

  // An edit that says nothing about the choice keeps it.
  const renamed = await save(connectionId, { name: "Ads reporting" })
  assert.equal(renamed.status, 200, summary(renamed))
  assert.equal(field(renamed.body, "requestSelectedScopesOnly"), true)
  assert.deepEqual(await scopesAsked(connectionId), ["ads:read"])

  // Asking for chosen scopes only needs scopes to ask for.
  const none = await save(connectionId, { requestedScopes: [], requestSelectedScopesOnly: true })
  assert.equal(none.status, 400, summary(none))

  const off = await save(connectionId, { requestSelectedScopesOnly: false })
  assert.equal(off.status, 200, summary(off))
  assert.deepEqual(await scopesAsked(connectionId), ["ads:manage", "ads:read", "pages:list"])
})
