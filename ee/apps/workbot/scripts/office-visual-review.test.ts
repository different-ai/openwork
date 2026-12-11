import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { createAuth, type AppEnv } from "../src/server/auth.js"
import { loadConfig } from "../src/server/config.js"
import { createDen, denSessionSchema } from "../src/server/den.js"
import { registerWorkbotRoutes } from "../src/server/routes.js"

test("Workbot exposes visual review only for an enabled member with an explicit Den flag", async () => {
  const origin = "http://localhost:3090"
  const config = loadConfig({ WORKBOT_PUBLIC_URL: origin, WORKBOT_DEN_API_URL: "http://localhost:3091", WORKBOT_DEN_WEB_URL: "http://localhost:3093", WORKBOT_RUNNER_URL: "http://localhost:3092", WORKBOT_RUNNER_TOKEN: "r".repeat(32), WORKBOT_SESSION_SECRET: "s".repeat(32) })
  const den = createDen({ apiUrl: config.denApiUrl, publicUrl: origin })
  const app = new Hono<AppEnv>()
  const reports: string[] = []
  den.reportOfficeVisualReview = async (token) => {
    reports.push(token)
    return { status: 204, payload: null }
  }
  let features: Record<string, unknown> = {}
  registerWorkbotRoutes(app, { config, den, sameOrigin: createAuth({ config, den }).sameOrigin, member: async (c, next) => {
    const who = denSessionSchema.parse({ user: { id: "user_example", name: null, email: "member@example.test" }, organization: { id: "org_example", name: "Example", brandAppName: null }, memberId: "member_example", enabled: true, canSchedule: false, ...features })
    c.set("member", { session: { id: "session_example", userId: who.user.id, organizationId: who.organization.id, tokens: { accessToken: "fixture-token", expiresAt: Date.now() + 60000 }, createdAt: Date.now() }, accessToken: "fixture-token", den: who })
    await next()
  } })
  for (const [session, expected] of [[{}, false], [{ officeVisualReview: "true" }, false], [{ officeVisualReview: true }, true], [{ officeVisualReview: false }, false], [{ enabled: false, officeVisualReview: true }, false]] as const) {
    features = session
    const response = await app.request(`${origin}/v1/workbot/me`, { headers: { origin } })
    assert.equal(response.status, 200)
    const body = await response.json() as { officeVisualReview?: boolean }
    assert.equal(body.officeVisualReview, expected)
    const report = await app.request(`${origin}/v1/workbot/office-visual-review/usage`, { method: "POST", headers: { origin } })
    assert.equal(report.status, expected ? 204 : 404)
  }
  assert.deepEqual(reports, ["fixture-token"])
})
