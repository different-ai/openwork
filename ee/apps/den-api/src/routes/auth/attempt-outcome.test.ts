import assert from "node:assert/strict"
import test from "node:test"
import { betterAuth } from "better-auth"
import { createAuthMiddleware, getOAuthState } from "better-auth/api"
import { Hono } from "hono"
import { authResponseReason, correlateSocialCallbackAttempt, createAuthAttemptObserver, setAuthAttemptReason } from "./attempt-outcome.js"

const startId = "10fae236-49ca-40d4-a000-821890573cde"
const callbackId = "20fae236-49ca-40d4-a000-821890573cde"

function observer() {
  const logs: { message: string; fields: Readonly<Record<string, unknown>> | undefined }[] = []
  const app = new Hono()
  app.use("*", createAuthAttemptObserver((message, fields) => logs.push({ message, fields })))
  return { app, logs }
}

test("logs one allowlisted outcome and leaves the shared invalid-credentials response untouched", async () => {
  const { app, logs } = observer()
  const body = { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }
  app.post("/api/auth/sign-in/email", (c) => c.json(body, 401))
  const result = await app.request("/api/auth/sign-in/email?login=do-not-log", { method: "POST", headers: { "X-Request-Id": startId } })
  assert.equal(result.status, 401)
  assert.deepEqual(await result.json(), body)
  assert.deepEqual(logs, [{ message: "auth attempt outcome", fields: {
    endpoint: "/api/auth/sign-in/email", status: 401, reason: "invalid_credentials", attempt_id: startId,
  } }])
})

test("logs private or unstructured reasons without replacing the response or accepting junk request IDs", async () => {
  const { app, logs } = observer()
  app.post("/api/auth/sign-up/email", async (c) => {
    await Promise.resolve()
    setAuthAttemptReason("user_already_exists")
    return c.json({ token: null }, 200)
  })
  const result = await app.request("/api/auth/sign-up/email", { method: "POST", headers: { "X-Request-Id": "not-a-uuid" } })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { token: null })
  assert.equal(logs[0].fields?.reason, "account_already_exists")
  assert.match(String(logs[0].fields?.attempt_id), /^[0-9a-f-]{36}$/)
  assert.equal(await authResponseReason("/api/auth/sign-in/social", Response.json({ redirect: false })), "missing_redirect")
  assert.equal(await authResponseReason("/api/auth/email-otp/verify-email", Response.json({ code: "OTP_EXPIRED" }, { status: 400 })), "verification_code_expired")
  assert.equal(await authResponseReason("/api/auth/sign-up/email", Response.json({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, { status: 422 })), "account_already_exists")
  assert.equal(await authResponseReason("/api/auth/sign-up/email", Response.json({ code: "__proto__" }, { status: 400 })), "unknown")
})

test("real Better Auth social state correlates a provider callback refusal without exposing the ID on the redirect", async () => {
  const { app, logs } = observer()
  const origin = "http://localhost:8080"
  const auth = betterAuth({
    baseURL: origin,
    secret: "example-only-better-auth-test-secret-0123456789",
    socialProviders: { github: { clientId: "example-client", clientSecret: "example-secret" } },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/callback/:id") correlateSocialCallbackAttempt((await getOAuthState())?.den_callback_attempt_id)
      }),
    },
  })
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw))
  const start = await app.request(`${origin}/api/auth/sign-in/social`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Request-Id": startId },
    body: JSON.stringify({
      provider: "github", callbackURL: `${origin}/`, errorCallbackURL: `${origin}/`,
      additionalData: { den_callback_attempt_id: callbackId },
    }),
  })
  assert.equal(start.status, 200)
  const { url } = await start.json()
  const state = new URL(url).searchParams.get("state")
  assert.ok(state)
  const cookie = start.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ")
  const callbackUrl = new URL("/api/auth/callback/github", origin)
  callbackUrl.searchParams.set("state", state)
  callbackUrl.searchParams.set("error", "access_denied")
  callbackUrl.searchParams.set("error_description", "do-not-log")
  const callback = await app.request(callbackUrl, { headers: { cookie } })
  assert.equal(callback.status, 302)
  assert.equal(new URL(callback.headers.get("location") ?? "").searchParams.get("error"), "access_denied")
  assert.doesNotMatch(callback.headers.get("location") ?? "", new RegExp(callbackId))
  assert.deepEqual(logs, [
    { message: "auth attempt outcome", fields: { endpoint: "/api/auth/sign-in/social", status: 200, reason: "success", attempt_id: startId } },
    { message: "auth attempt outcome", fields: { endpoint: "/api/auth/callback/github", status: 302, reason: "oauth_denied", attempt_id: callbackId } },
  ])
})
