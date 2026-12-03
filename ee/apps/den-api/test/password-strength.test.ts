import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/password_strength_test"
process.env.BETTER_AUTH_URL ??= "http://localhost"
process.env.BETTER_AUTH_SECRET ??= "synthetic-password-strength-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-password-strength-test-encryption-key"

function signUp(password: string, name?: string) {
  return new Request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password, name }),
  })
}

test("loads the strength checker on demand and shares it across signups", async (t) => {
  const { client } = await import("../src/db.js")
  t.after(async () => { if ("end" in client) await client.end() })
  const { getWeakPasswordResponse } = await import("../src/auth-protection.js")
  assert.equal(await getWeakPasswordResponse(new Request("http://localhost/api/auth/get-session")), null)
  assert.equal(await getWeakPasswordResponse(signUp("")), null)

  const require = createRequire(import.meta.url)
  for (const name of ["@zxcvbn-ts/core", "@zxcvbn-ts/language-common", "@zxcvbn-ts/language-en"]) {
    assert.ok(!require.cache[require.resolve(name)], `${name} loaded before scoring`)
  }

  const { ZxcvbnFactory } = await import("@zxcvbn-ts/core")
  const check = t.mock.method(ZxcvbnFactory.prototype, "check")
  const password = "QuartzFold7!"
  const [weak, strong] = await Promise.all([
    getWeakPasswordResponse(signUp(password, password)),
    getWeakPasswordResponse(signUp(password)),
  ])
  assert.equal(weak?.status, 400)
  assert.deepEqual(await weak?.json(), {
    error: "password_too_weak",
    message: "There should not be any personal or page related data.",
    feedback: {
      warning: "There should not be any personal or page related data.",
      suggestions: ["Add more words that are less common."],
    },
  })
  assert.equal(strong, null)
  assert.equal((await getWeakPasswordResponse(signUp("Password1!")))?.status, 400)
  assert.equal(check.mock.callCount(), 3)
  assert.equal(new Set(check.mock.calls.map((call) => call.this)).size, 1)
})
