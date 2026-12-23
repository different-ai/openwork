import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { harness, type Call, type Reply } from "./harness.ts"

const CODE_PATH = "/api/auth/device/code"
const TOKEN_PATH = "/api/auth/device/token"
const DEVICE_CODE = "example-device-code"
const ACCESS_TOKEN = "example-access-token"
const USER = { id: "user_1", email: "owner@example.com", name: null }
const MINUTES = 60_000

function lastJson(lines: string[]) {
  return JSON.parse(lines.at(-1) ?? "null")
}

function pending(call: Call): Reply | undefined {
  if (call.path === TOKEN_PATH) return { status: 400, body: { error: "authorization_pending" } }
}

function assertNoCredentials(cli: ReturnType<typeof harness>) {
  const output = [...cli.out, ...cli.err].join("\n")
  assert.equal(output.includes(DEVICE_CODE), false)
  assert.equal(output.includes(ACCESS_TOKEN), false)
}

test("ordinary login still prints the device event and waits before polling", async () => {
  const cli = harness()
  cli.io.sleep = async (ms) => {
    assert.equal(ms, 1000)
    assert.deepEqual(lastJson(cli.err), {
      event: "device_authorization", verification_uri: "https://den.test/device?user_code=ABCDEFGH", user_code: "ABCD-EFGH", expires_in: 900,
    })
    assert.equal(cli.sent("POST", TOKEN_PATH).length, 0)
  }
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(cli.sent("POST", TOKEN_PATH).length, 1)
})

test("auth login --start sends just the device request and returns the code and next command", async () => {
  const cli = harness({ routes: (call) => call.path === CODE_PATH ? { body: {
    device_code: DEVICE_CODE,
    user_code: "ABCDEFGH",
    verification_uri: "https://login.example.com/device",
    verification_uri_complete: "https://login.example.com/device?user_code=ABCDEFGH",
    expires_in: 120,
    interval: 5,
  } } : undefined })
  const before = Date.now()
  assert.equal(await cli.run("auth", "login", "--start"), 0)
  const { expiresAt, ...json } = lastJson(cli.out)
  assert.equal(new Date(expiresAt).toISOString(), expiresAt)
  assert.ok(Date.parse(expiresAt) >= before + 120_000 && Date.parse(expiresAt) <= Date.now() + 120_000)
  assert.deepEqual(json, {
    verificationUri: "https://login.example.com/device",
    verificationUriComplete: "https://login.example.com/device?user_code=ABCDEFGH",
    userCode: "ABCD-EFGH",
    deviceCode: DEVICE_CODE,
    expiresIn: 120,
    interval: 5,
    profile: "default",
    baseUrl: "https://den.test",
    next: `openwork auth login --poll ${DEVICE_CODE}`,
  })
  assert.deepEqual(cli.calls.map(({ method, path }) => [method, path]), [["POST", CODE_PATH]])
  assert.deepEqual(cli.err, [])
})

test("auth login --start omits an absent complete link and shows the next step to a person", async () => {
  const routes = (call: Call) => call.path === CODE_PATH ? { body: {
    device_code: DEVICE_CODE, user_code: "ABCDEFGH", verification_uri: "https://login.example.com/device",
  } } : undefined
  const cli = harness({ interactive: true, routes })
  assert.equal(await cli.run("auth", "login", "--start"), 0)
  assert.match(cli.out.at(-1) ?? "", /https:\/\/login\.example\.com\/device[\s\S]*ABCD-EFGH[\s\S]*openwork auth login --poll example-device-code/)
  assert.equal(await cli.run("auth", "login", "--start", "--json"), 0)
  assert.equal(lastJson(cli.out).verificationUri, "https://login.example.com/device")
  assert.equal(Object.hasOwn(lastJson(cli.out), "verificationUriComplete"), false)
  assert.equal(cli.sent("POST", TOKEN_PATH).length, 0)
})

test("an already signed-in profile starts nothing unless forced, and --force starts one request without polling", async () => {
  const cli = harness()
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run("auth", "login", "--start"), 0)
  assert.equal(lastJson(cli.out).alreadySignedIn, true)
  assert.equal(cli.sent("POST", CODE_PATH).length, 1)
  assert.equal(await cli.run("auth", "login", "--start", "--force"), 0)
  assert.equal(lastJson(cli.out).deviceCode, "device")
  assert.equal(cli.sent("POST", CODE_PATH).length, 2)
  assert.equal(cli.sent("POST", TOKEN_PATH).length, 1)
})

test("an approved --poll saves and activates the selected profile without printing credentials", async () => {
  const cli = harness({ env: { OPENWORK_PROFILE: "environment" }, routes: (call) => {
    if (call.path === TOKEN_PATH) return { body: { access_token: ACCESS_TOKEN, expires_in: 120 } }
    if (call.path === "/v1/me") return { body: { user: USER, session: { token: ACCESS_TOKEN } } }
    if (call.path === "/v1/me/orgs") return { body: {
      orgs: [{ id: "organization_1", slug: "example-org", name: "Example Org", role: "owner" }], activeOrgId: "organization_1", activeOrgSlug: "example-org",
    } }
  } })
  cli.io.sleep = async () => assert.fail("approval should be checked immediately")
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, "--profile", "agent", "--base-url", "https://override.example.com"), 0)
  assert.deepEqual(lastJson(cli.out), {
    profile: "agent", user: { id: USER.id, email: USER.email }, organization: { id: "organization_1", slug: "example-org" }, baseUrl: "https://override.example.com",
  })
  assert.deepEqual(cli.calls.map(({ method, path }) => [method, path]), [["POST", TOKEN_PATH], ["GET", "/v1/me"], ["GET", "/v1/me/orgs"]])
  assert.equal(cli.calls[0]?.headers.get("origin"), "https://override.example.com")
  assert.deepEqual(cli.calls[0]?.body, { client_id: "openwork-cli", device_code: DEVICE_CODE, grant_type: "urn:ietf:params:oauth:grant-type:device_code" })
  const store = JSON.parse(readFileSync(cli.profilesPath, "utf8"))
  assert.equal(store.active, "agent")
  assert.equal(store.profiles.agent.accessToken, ACCESS_TOKEN)
  delete cli.io.env.OPENWORK_PROFILE
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.equal(lastJson(cli.out).profile, "agent")
  assertNoCredentials(cli)
})

test("--poll prefers the environment profile over active and reuses the saved profile's API URL", async () => {
  const cli = harness({ env: { OPENWORK_PROFILE: "environment" } })
  assert.equal(await cli.run("auth", "login", "--start"), 0)
  assert.equal(lastJson(cli.out).profile, "environment")
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, "--base-url", "https://profile.example.com"), 0)
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, "--profile", "active"), 0)
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE), 0)
  assert.equal(cli.sent("POST", TOKEN_PATH).at(-1)?.headers.get("origin"), "https://profile.example.com")
  assert.equal(lastJson(cli.out).profile, "environment")
})

for (const { args, requests, seconds } of [{ args: ["--wait", "0"], requests: 1, seconds: 0 }, { args: [], requests: 13, seconds: 60 }]) {
  test(`pending --poll waits at most ${seconds} seconds and sends ${requests} token requests`, async () => {
    const cli = harness({ routes: pending })
    const waits: number[] = []
    cli.io.sleep = async (ms) => { waits.push(ms) }
    assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, ...args), 1)
    assert.equal(lastJson(cli.err).error, "authorization_pending")
    assert.match(lastJson(cli.err).message, /approve.*in the browser.*same command again/i)
    assert.equal(cli.sent("POST", TOKEN_PATH).length, requests)
    assert.deepEqual(waits, Array.from({ length: requests - 1 }, () => 5000))
    assert.deepEqual(cli.out, [])
    assertNoCredentials(cli)
  })
}

test("--poll adds five seconds for each slow-down response, including HTTP 429", async () => {
  let requests = 0
  const cli = harness({ routes: (call) => {
    if (call.path !== TOKEN_PATH) return undefined
    switch (++requests) {
      case 1: return { status: 400, body: { error: "slow_down" } }
      case 2: return { status: 429, headers: { "retry-after": "20" } }
      default: return pending(call)
    }
  } })
  const waits: number[] = []
  cli.io.sleep = async (ms) => { waits.push(ms) }
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, "--wait", "45"), 1)
  assert.equal(lastJson(cli.err).error, "authorization_pending")
  assert.equal(requests, 4)
  assert.deepEqual(waits, [10000, 20000, 15000])
})

for (const [error, expected] of [["access_denied", "sign_in_denied"], ["expired_token", "sign_in_expired"], ["unrecognized", "sign_in_failed"]]) {
  test(`--poll maps ${error} to ${expected} without returning the token response`, async () => {
    const cli = harness({ routes: (call) => call.path === TOKEN_PATH ? {
      status: 400, body: { error, device_code: DEVICE_CODE, access_token: ACCESS_TOKEN, message: `${DEVICE_CODE} ${ACCESS_TOKEN}` },
    } : undefined })
    assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE), 1)
    assert.equal(lastJson(cli.err).error, expected)
    assert.equal(Object.hasOwn(lastJson(cli.err), "details"), false)
    assert.equal(cli.sent("POST", TOKEN_PATH).length, 1)
    assertNoCredentials(cli)
  })
}

test("--poll keeps secrets out of an error completing the approved sign-in", async () => {
  const cli = harness({ routes: (call) => {
    if (call.path === TOKEN_PATH) return { body: { access_token: ACCESS_TOKEN } }
    if (call.path === "/v1/me") return { status: 503, body: { error: "unavailable", device_code: DEVICE_CODE, session: { token: ACCESS_TOKEN } } }
  } })
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE), 1)
  assert.equal(lastJson(cli.err).error, "sign_in_failed")
  assertNoCredentials(cli)
})

test("invalid combinations and wait values are usage errors before any request", async () => {
  const cli = harness()
  for (const args of [["--start", "--poll", DEVICE_CODE], ["--wait", "5"], ["--poll", DEVICE_CODE, "--wait", "901"], ["--poll", DEVICE_CODE, "--wait", "1.25"], ["--poll", ""]]) {
    assert.equal(await cli.run("auth", "login", ...args), 1)
    assert.equal(lastJson(cli.err).error, "usage")
  }
  assert.deepEqual(cli.calls, [])
  assertNoCredentials(cli)
})

function securityPolicy(createdAt: string | null, options: { minutes?: number; date?: string; readOrg?: boolean } = {}) {
  return (call: Call): Reply | undefined => {
    if (call.path === "/v1/me") return {
      body: { user: USER, session: call.headers.has("x-api-key") ? null : { createdAt: createdAt ?? undefined, token: ACCESS_TOKEN } },
      headers: options.date === undefined ? undefined : { date: options.date },
    }
    if (call.path !== "/v1/org") return undefined
    if (options.readOrg === false) return { status: 403, body: { error: "forbidden" } }
    return { body: { organization: { id: call.headers.get("x-openwork-org-id"), metadata: JSON.stringify({ adminReauthMinutes: options.minutes }) } } }
  }
}

for (const { age, minutes, state } of [
  { age: 2, state: "ready" },
  { age: 20, state: "needs_sign_in" },
  { age: 20, minutes: 60, state: "ready" },
  { age: 20, minutes: 0, state: "not_required" },
  { age: null, state: "unknown" },
]) {
  test(`whoami reports ${state} with age ${age} and window ${minutes ?? "default"}`, async () => {
    const at = age === null ? null : new Date(Date.now() - age * MINUTES).toISOString()
    const cli = harness({ routes: securityPolicy(at, { minutes }) })
    assert.equal(await cli.run("auth", "login"), 0)
    assert.equal(await cli.run("auth", "whoami"), 0)
    const result = lastJson(cli.out)
    assert.deepEqual(result.signIn, { at, windowMinutes: minutes ?? 15, state })
    assert.equal(Object.hasOwn(result, "session"), false)
    assertNoCredentials(cli)
  })
}

test("an API key is not subject to the sign-in window", async () => {
  const cli = harness({ env: { OPENWORK_API_KEY: ACCESS_TOKEN }, routes: securityPolicy(null) })
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.deepEqual(lastJson(cli.out).signIn, { at: null, windowMinutes: null, state: "not_required" })
  assertNoCredentials(cli)
})

test("whoami uses the server's clock and reports an unknown window when it cannot read the organization", async () => {
  const serverNow = Date.now() - 30 * MINUTES
  const at = new Date(serverNow - 2 * MINUTES).toISOString()
  const cli = harness({ routes: securityPolicy(at, { date: new Date(serverNow).toUTCString() }) })
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.deepEqual(lastJson(cli.out).signIn, { at, windowMinutes: 15, state: "ready" })

  const withoutOrg = harness({ routes: securityPolicy(at, { readOrg: false }) })
  assert.equal(await withoutOrg.run("auth", "login"), 0)
  assert.equal(await withoutOrg.run("auth", "whoami"), 0)
  assert.deepEqual(lastJson(withoutOrg.out).signIn, { at, windowMinutes: null, state: "unknown" })
})

function assertBothWays(text: string) {
  assert.match(text, /openwork auth login --force/)
  assert.match(text, /openwork auth login --start --force/)
  assert.match(text, /openwork auth login --poll <device-code>/)
}

test("login and --start report a stale saved sign-in using the profile's organization and show both ways to renew it", async () => {
  const at = new Date(Date.now() - 20 * MINUTES).toISOString()
  const cli = harness({ interactive: true, routes: (call) => securityPolicy(at, {
    minutes: call.headers.get("x-openwork-org-id") === "organization_2" ? 15 : 60,
  })(call) })
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run("org", "use", "organization_2"), 0)
  assert.equal(await cli.run("auth", "login", "--json"), 0)
  const result = lastJson(cli.out)
  assert.equal(result.alreadySignedIn, true)
  assert.deepEqual(result.signIn, { at, windowMinutes: 15, state: "needs_sign_in" })
  assertBothWays(result.hint)
  assert.equal(await cli.run("auth", "login", "--start", "--json"), 0)
  assert.deepEqual(lastJson(cli.out), result)
  assert.equal(await cli.run("auth", "login"), 0)
  assertBothWays(cli.out.at(-1) ?? "")
  assert.equal(await cli.run("auth", "whoami"), 0)
  assert.match(cli.out.at(-1) ?? "", /Sign-in: Changes will ask you to sign in again/)
  assert.equal(cli.sent("POST", CODE_PATH).length, 1)
  assert.ok(cli.sent("GET", "/v1/org").every((call) => call.headers.get("x-openwork-org-id") === "organization_2"))
})

test("a change needing recent sign-in without a terminal says both ways to sign in again", async () => {
  const cli = harness({ routes: (call) => call.path === "/v1/members/member_2/role"
    ? { status: 403, body: { error: "reauth", reason: "fresh_auth_required" } } : undefined })
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run("members", "set-role", "member_2", "--role", "admin"), 1)
  const { error, message } = lastJson(cli.err)
  assert.equal(error, "recent_sign_in_required")
  assertBothWays(message)

  cli.io.env.OPENWORK_API_TOKEN = ACCESS_TOKEN
  assert.equal(await cli.run("members", "set-role", "member_2", "--role", "admin"), 1)
  assert.equal(lastJson(cli.err).error, "recent_sign_in_required")
  assert.match(lastJson(cli.err).message, /Unset OPENWORK_API_TOKEN/)
  assertBothWays(lastJson(cli.err).message)
  assertNoCredentials(cli)
})

test("a device code repeated as a stray argument is never echoed back", async () => {
  const cli = harness()
  assert.equal(await cli.run("auth", "login", DEVICE_CODE, "--poll", DEVICE_CODE), 1)
  assert.equal(lastJson(cli.err).error, "usage")
  assert.equal(cli.sent("POST", TOKEN_PATH).length, 0)
  assertNoCredentials(cli)
})

test("--start repeats the chosen profile and API in the next command", async () => {
  const cli = harness()
  assert.equal(await cli.run("auth", "login", "--start", "--profile", "staging", "--base-url", "https://den.test"), 0)
  const { next, deviceCode, profile, baseUrl } = lastJson(cli.out)
  assert.equal(profile, "staging")
  assert.equal(next, `openwork auth login --poll ${deviceCode} --profile staging --base-url ${baseUrl}`)
})

test("an environment credential that is asked for a recent sign-in is told to unset it first", async () => {
  const cli = harness({ env: { OPENWORK_API_KEY: "example-api-key" }, routes: (call) => call.path === "/v1/members/member_2/role"
    ? { status: 403, body: { error: "reauth", reason: "fresh_auth_required" } } : undefined })
  assert.equal(await cli.run("members", "set-role", "member_2", "--role", "admin"), 1)
  assert.equal(lastJson(cli.err).error, "recent_sign_in_required")
  assert.match(lastJson(cli.err).message, /Unset OPENWORK_API_KEY/)
  assert.equal([...cli.out, ...cli.err].join("\n").includes("example-api-key"), false)
})

test("--start and --poll refuse --dry-run instead of contacting the sign-in service", async () => {
  const cli = harness()
  assert.equal(await cli.run("auth", "login", "--start", "--dry-run"), 1)
  assert.equal(await cli.run("auth", "login", "--poll", DEVICE_CODE, "--dry-run"), 1)
  assert.equal(lastJson(cli.err).error, "usage")
  assert.equal(cli.sent("POST", CODE_PATH).length + cli.sent("POST", TOKEN_PATH).length, 0)
  assertNoCredentials(cli)
})
