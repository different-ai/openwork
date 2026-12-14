import assert from "node:assert/strict"
import { test } from "node:test"
import { checkFreshPrivilegedSession, getFreshPrivilegedSessionRequiredResponse, hasFreshPrivilegedSession } from "../src/privileged-session.js"
import { adminReauthMaxAgeMs } from "../src/session-security-settings.js"

const now = new Date("2026-01-15T12:00:00.000Z")
const minute = 60_000
const windowMs = adminReauthMaxAgeMs(null)!

const sessionAt = (ageMs: number) => ({ createdAt: new Date(now.getTime() - ageMs) })

test("the default freshness window includes its boundary and excludes unknown or future times", () => {
  assert.equal(windowMs, 15 * minute)
  for (const ageMs of [minute, windowMs]) {
    assert.equal(hasFreshPrivilegedSession({ session: sessionAt(ageMs) }, now, windowMs), true)
  }
  for (const session of [sessionAt(windowMs + 1), sessionAt(30 * minute), sessionAt(-1), { createdAt: new Date(0) }, null]) {
    assert.equal(hasFreshPrivilegedSession({ session }, now, windowMs), false)
  }
})

test("freshness enforcement returns the reauthentication response for stale or missing authentication", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now })
  assert.deepEqual(checkFreshPrivilegedSession({ apiKey: null, session: sessionAt(minute) }, windowMs), { ok: true })
  for (const session of [sessionAt(30 * minute), { createdAt: new Date(0) }]) {
    assert.deepEqual(checkFreshPrivilegedSession({ apiKey: null, session }, windowMs), {
      ok: false, response: getFreshPrivilegedSessionRequiredResponse(),
    })
  }
})
