import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthSessionTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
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

  async function authenticationTime(token: string) {
    const verified = await verifyMcpRequest(new Headers({ authorization: `Bearer ${token}` }), DEN_MCP_OAUTH_RESOURCE)
    assert.ok(!(verified instanceof Response))
    return verified.authTimeMs
  }

  const initial = await oauth.issue(agent, person)
  assert.equal(await authenticationTime(initial.access), authTimeMs)

  t.mock.timers.setTime(now + 29 * minute)
  const refreshed = oauth.tokens(await oauth.refresh(agent, initial.refresh))
  assert.equal(await authenticationTime(refreshed.access), authTimeMs)

  const { token: run } = await mintHeadlessRunMcpToken({ userId: person.userId, organizationId: orgId, readOnly: true })
  assert.equal(await authenticationTime(run), null)
})
