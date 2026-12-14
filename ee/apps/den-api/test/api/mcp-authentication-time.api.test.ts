import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"
import { startPersonalAgent } from "./personal-agent.js"
import { oauthFixture } from "./sign-in-revocation-helpers.js"

const agent = await startPersonalAgent()
const den = await bootDen({ env: { DEN_POPPY_CLIENT_IDS: agent.clientId } })
after(async () => { await den.close(); agent.close() })
const oauth = await oauthFixture(den)
const { db } = await import("../../src/db.js")
const { DEN_MCP_OAUTH_RESOURCE } = await import("../../src/auth.js")
const { verifyMcpRequest } = await import("../../src/mcp/auth.js")
const { mintHeadlessRunMcpToken } = await import("../../src/mcp/headless-run-token-mint.js")
const { getMcpSession, setMcpSessionLivenessDependenciesForTest } = await import("../../src/mcp/session-liveness.js")
const { setCacheDependenciesForTest } = await import("../../src/cache.js")
const { setMcpSignInLivenessDependenciesForTest } = await import("../../src/mcp/sign-in-liveness.js")

async function authenticationTime(token: string) {
  const verified = await verifyMcpRequest(new Headers({ authorization: `Bearer ${token}` }), DEN_MCP_OAUTH_RESOURCE)
  assert.ok(!(verified instanceof Response))
  return verified.authTimeMs
}

test("JWT rotation preserves the original sign-in time after the browser session expires", async (t) => {
  const person = await den.signUp("Fixture Owner")
  const { orgId } = await den.createOrg(person, "Fixture workspace")
  await oauth.active(person, orgId)
  const now = Date.now()
  const minute = 60_000
  const authTimeMs = now - minute
  const sessions = eq(AuthSessionTable.userId, normalizeDenTypeId("user", person.userId))
  t.mock.timers.enable({ apis: ["Date"], now })
  await db.update(AuthSessionTable).set({ createdAt: new Date(authTimeMs), expiresAt: new Date(now + 10 * minute) }).where(sessions)

  const initial = await oauth.issue(agent, person)
  assert.equal(await authenticationTime(initial.access), authTimeMs)

  t.mock.timers.setTime(now + 29 * minute)
  const refreshed = oauth.tokens(await oauth.refresh(agent, initial.refresh))
  assert.equal(await authenticationTime(refreshed.access), authTimeMs)

  const { token: run } = await mintHeadlessRunMcpToken({ userId: person.userId, organizationId: orgId, readOnly: true })
  assert.equal(await authenticationTime(run), null)
})

test("a session belonging to a different user does not supply or fall back to a sign-in time", async () => {
  const person = await den.signUp("Session Owner")
  const { orgId } = await den.createOrg(person, "Fixture workspace")
  await oauth.active(person, orgId)
  const authTimeMs = Date.now() - 60_000
  await db.update(AuthSessionTable).set({ createdAt: new Date(authTimeMs) })
    .where(eq(AuthSessionTable.userId, normalizeDenTypeId("user", person.userId)))
  const { access } = await oauth.issue(agent, person)
  assert.equal(await authenticationTime(access), authTimeMs)

  const restoreSignIn = setMcpSignInLivenessDependenciesForTest({ select: async () => ({ authTimeMs }) })
  let sessionMissing = true
  let sessionReads = 0
  const wrongUserId = createDenTypeId("user")
  const restoreSession = setMcpSessionLivenessDependenciesForTest({ select: async ({ normalizedSessionId }) => {
    sessionReads++
    return sessionMissing ? [] : [{ id: normalizedSessionId, userId: wrongUserId, createdAt: new Date(authTimeMs) }]
  } })
  try {
    assert.equal(await authenticationTime(access), authTimeMs, "the live sign-in can supply authentication time without a session")
    sessionMissing = false
    assert.equal(await authenticationTime(access), null)
    assert.equal(sessionReads, 2)
  } finally {
    restoreSession()
    restoreSignIn()
  }
})

test("an old cached session reloads its owner and creation time from the database", async () => {
  const person = await den.signUp("Cache Owner")
  const userId = normalizeDenTypeId("user", person.userId)
  const [session] = await db.select({ id: AuthSessionTable.id, createdAt: AuthSessionTable.createdAt, expiresAt: AuthSessionTable.expiresAt })
    .from(AuthSessionTable).where(eq(AuthSessionTable.userId, userId)).limit(1)
  assert.ok(session)
  const id = normalizeDenTypeId("session", session.id)
  let cached = JSON.stringify({ id, expiresAt: session.expiresAt })
  let fills = 0
  const restore = setCacheDependenciesForTest({ redis: {
    get: async (key) => key.includes(":session-id:") ? cached : null,
    set: async (key, value) => { assert.ok(key.includes(":session-id:")); fills++; cached = value },
    del: async () => 0,
  } })
  try {
    const expected = { id, userId, createdAt: session.createdAt, expiresAt: session.expiresAt }
    assert.deepEqual(await getMcpSession(id), expected)
    assert.equal(fills, 1)
    assert.deepEqual(await getMcpSession(id), expected)
    assert.equal(fills, 1)
  } finally {
    restore()
  }
})
