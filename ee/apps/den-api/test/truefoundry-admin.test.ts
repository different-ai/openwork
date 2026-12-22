import assert from "node:assert/strict"
import { test } from "node:test"
import { createTrueFoundryClient, planTrueFoundryCatalog, TrueFoundryError, type TrueFoundryErrorCode } from "../src/llm/truefoundry.js"

const controlPlaneUrl = "https://control.example.test"
const gatewayBaseUrl = "https://gateway.example.test/v1"
const adminKey = "fixture-admin-key"
const email = "member+tag&x=#?@example.test"
const usersPath = "/api/svc/v1/users"
const tokensPath = "/api/svc/v1/personal-access-tokens/for-user"
const registerPath = "/api/svc/v1/users/register"
const activeUser = { id: "active-user", email, active: true }
const inactiveUser = { id: "inactive-user", email: "inactive@example.test", active: false }
const users = () => Response.json({ data: [activeUser] })
const unauthorized = "TrueFoundry rejected the key."
const notAdmin = "This TrueFoundry key can't manage users. Use a virtual account token with the tenant admin role."
const unavailable = "TrueFoundry returned HTTP 402 while verifying the tenant admin key. Check your TrueFoundry plan and permissions, then try again."
const unsupported = "OpenWork couldn't verify the TrueFoundry tenant admin key. Check that your TrueFoundry version supports listing personal access tokens for another user and that the user still exists, then try again."
const noUser = "OpenWork needs an active TrueFoundry user to verify the tenant admin key. Check that the virtual account can list users, then try again."
const unexpected = "TrueFoundry returned an unexpected response while verifying the tenant admin key."
const rawDetail = `private upstream diagnostic for ${email}`
const httpError = (status: number) => status === 204 ? new Response(null, { status }) : Response.json({ message: rawDetail }, { status })
const unexpectedStatus = (status: number) => `TrueFoundry returned HTTP ${status} while verifying the tenant admin key.`

function fixture(respond: (url: URL, init?: RequestInit) => Response) {
  const calls: Array<{ url: URL, init?: RequestInit }> = []
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url, init })
    return respond(url, init)
  })
  const paths = () => calls.map(({ url, init }) => `${init?.method} ${url.pathname}`)
  return { client, calls, paths }
}

function probeError(code: TrueFoundryErrorCode, status: number | null, message: string, timedOut = false) {
  return (error: unknown) => {
    assert.ok(error instanceof TrueFoundryError)
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    assert.equal(error.message, message)
    assert.equal(error.timedOut, timedOut)
    assert.ok(!error.message.includes(email))
    assert.ok(!error.message.includes(rawDetail))
    return true
  }
}

for (const data of [[], [{ id: "existing-token", manifest: { name: "openwork-admin-check" } }]]) {
  test(`a full tenant verifies an admin with ${data.length} token metadata rows and never attempts registration`, async () => {
    const { client, calls, paths } = fixture((url) => {
      if (url.pathname === usersPath) return Response.json({ data: [null, inactiveUser, { ...activeUser, id: " " }, { ...activeUser, email: " " }, activeUser] })
      if (url.pathname === tokensPath) return Response.json({ data, pagination: { total: data.length } })
      return httpError(402)
    })
    assert.equal(await client.requireAdmin(adminKey), undefined)
    assert.deepEqual(paths(), [`GET ${usersPath}`, `GET ${tokensPath}`])
    const [lookup, probe] = calls
    assert.equal(lookup?.url.href, `${controlPlaneUrl}${usersPath}?limit=100&offset=0`)
    assert.equal(probe?.url.href, `${controlPlaneUrl}${tokensPath}?userEmail=member%2Btag%26x%3D%23%3F%40example.test&limit=1&offset=0&nameSearchQuery=openwork-admin-check`)
    assert.equal(probe?.url.searchParams.get("userEmail"), email)
    assert.ok(lookup?.init?.signal instanceof AbortSignal)
    assert.equal(probe?.init?.signal, lookup.init.signal)
    for (const { init } of calls) {
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${adminKey}`)
      assert.equal(init?.body, undefined)
    }
  })
}

test("rejects a personal access token without making requests", async () => {
  const { client, paths } = fixture(() => httpError(500))
  await assert.rejects(client.requireAdmin("tfy_pat_fixture"), probeError("personal_token", null, "This is a personal access token. Use a TrueFoundry virtual account token with the tenant admin role."))
  assert.deepEqual(paths(), [])
})

test("listing users does not prove admin access and denial stops catalog discovery", async () => {
  const { client, paths } = fixture((url) => url.pathname === usersPath ? users() : httpError(url.pathname === registerPath ? 402 : 403))
  const loadCatalog = () => assert.fail("catalog should not load")
  await assert.rejects(planTrueFoundryCatalog(client, adminKey, loadCatalog), probeError("not_admin", 403, notAdmin))
  assert.deepEqual(paths(), [`GET ${usersPath}`, `GET ${tokensPath}`])
})

const sharedFailures: Array<[number, TrueFoundryErrorCode, string]> = [
  [401, "unauthorized", unauthorized],
  [403, "not_admin", notAdmin],
  [402, "admin_check_unavailable", unavailable],
  [500, "bad_response", unexpectedStatus(500)],
]
const tokenFailures: typeof sharedFailures = [
  ...sharedFailures,
  [404, "admin_check_unavailable", unsupported],
  [405, "admin_check_unavailable", unsupported],
  [429, "bad_response", unexpectedStatus(429)],
  [204, "bad_response", unexpectedStatus(204)],
]
for (const path of [usersPath, tokensPath]) {
  for (const [status, code, message] of path === usersPath ? sharedFailures : tokenFailures) {
    test(`${path} HTTP ${status} reports ${code} without exposing upstream details`, async () => {
      const { client, paths } = fixture((url) => url.pathname === path ? httpError(status) : users())
      await assert.rejects(client.requireAdmin(adminKey), probeError(code, status, message))
      assert.deepEqual(paths(), path === usersPath ? [`GET ${usersPath}`] : [`GET ${usersPath}`, `GET ${tokensPath}`])
    })
  }
}

test("both admin requests share one 15 second timeout", async (t) => {
  const timer = new AbortController()
  const timeout = t.mock.method(AbortSignal, "timeout", () => timer.signal)
  const { client, paths } = fixture((url, init) => {
    assert.equal(init?.signal, timer.signal)
    if (url.pathname === usersPath) return users()
    timer.abort(new DOMException(rawDetail, "TimeoutError"))
    init?.signal?.throwIfAborted()
    return httpError(500)
  })
  await assert.rejects(client.requireAdmin(adminKey), probeError("unreachable", null, "OpenWork could not reach TrueFoundry. Check the address and that it accepts connections from OpenWork.", true))
  assert.deepEqual(paths(), [`GET ${usersPath}`, `GET ${tokensPath}`])
  assert.deepEqual(timeout.mock.calls.map((call) => call.arguments), [[15_000]])
})

test("the absent active field is compatible, but malformed rows before it are skipped", async () => {
  const activeWithoutField = { id: activeUser.id, email: activeUser.email }
  const { client, calls, paths } = fixture((url) => url.pathname === usersPath
    ? Response.json({ data: [{ ...inactiveUser, active: "false" }, activeWithoutField] })
    : Response.json({ data: [], pagination: { total: 0 } }))
  await client.requireAdmin(adminKey)
  assert.deepEqual(paths(), [`GET ${usersPath}`, `GET ${tokensPath}`])
  assert.equal(calls[1]?.url.searchParams.get("userEmail"), activeUser.email)
})

function paginatedUsers(rows: unknown[], offsets: number[], cap = 100) {
  return (url: URL) => {
    assert.equal(url.searchParams.get("limit"), "100")
    const offset = Number(url.searchParams.get("offset"))
    offsets.push(offset)
    return Response.json({ data: rows.slice(offset, offset + cap) })
  }
}

for (const { rows, offsets, message } of [
  { rows: [], offsets: [0], message: "TrueFoundry returned no users. OpenWork needs an active TrueFoundry user to verify the tenant admin key." },
  { rows: [inactiveUser], offsets: [0, 1], message: noUser },
  { rows: ["false", "true", 0, 1, null, {}, []].map((active) => ({ ...activeUser, active })), offsets: [0, 7], message: noUser },
  { rows: Array(1000).fill(inactiveUser).concat(activeUser), offsets: Array.from({ length: 10 }, (_, i) => i * 100), message: "OpenWork reached the TrueFoundry user page limit without finding an active user to verify the tenant admin key." },
]) {
  test(`the probe fails closed with ${rows.length} user rows`, async () => {
    const actualOffsets: number[] = []
    const { client, paths } = fixture(paginatedUsers(rows, actualOffsets))
    await assert.rejects(client.requireAdmin(adminKey), probeError("admin_check_unavailable", 200, message))
    assert.deepEqual(actualOffsets, offsets)
    assert.deepEqual(paths(), offsets.map(() => `GET ${usersPath}`))
  })
}

for (const cap of [2, 100]) {
  test(`advances by returned row count when the page holds ${cap} users`, async () => {
    const offsets: number[] = []
    const page = paginatedUsers([...Array(cap).fill(inactiveUser), activeUser], offsets, cap)
    const { client, calls, paths } = fixture((url) => url.pathname === usersPath ? page(url) : Response.json({ data: [], pagination: { total: 0 } }))
    await client.requireAdmin(adminKey)
    assert.deepEqual(offsets, [0, cap])
    assert.deepEqual(paths(), [`GET ${usersPath}`, `GET ${usersPath}`, `GET ${tokensPath}`])
    assert.equal(calls.at(-1)?.url.searchParams.get("userEmail"), email)
    assert.ok(calls.every(({ init }) => init?.signal === calls[0]?.init?.signal))
  })
}

const malformedResponses = [
  { path: usersPath, description: "invalid user list JSON", response: () => new Response(rawDetail) },
  { path: usersPath, description: "non-array user data", response: () => Response.json({ data: rawDetail }) },
  { path: tokensPath, description: "invalid token list JSON", response: () => new Response(rawDetail) },
  { path: tokensPath, description: "missing token data", response: () => Response.json({ pagination: { total: 0 } }) },
  { path: tokensPath, description: "missing token pagination", response: () => Response.json({ data: [] }) },
  ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "0"].map((total) => ({
    path: tokensPath, description: `invalid token total ${JSON.stringify(total)}`, response: () => Response.json({ data: [], pagination: { total } }),
  })),
]
for (const { path, description, response } of malformedResponses) {
  test(`rejects ${description}`, async () => {
    const { client, paths } = fixture((url) => url.pathname === path ? response() : users())
    await assert.rejects(client.requireAdmin(adminKey), probeError("bad_response", 200, unexpected))
    assert.deepEqual(paths(), path === usersPath ? [`GET ${usersPath}`] : [`GET ${usersPath}`, `GET ${tokensPath}`])
  })
}

test("registerUser classifies only seat-limit 402s and keeps the registration request unchanged", async () => {
  const seatLimit = "TrueFoundry has reached its user limit. Free a seat or upgrade your TrueFoundry plan, then sync again."
  const addDenied = "This TrueFoundry key can't add users. Use a virtual account token with the tenant admin role."
  const failures: Array<{ status: number, body: unknown, code: TrueFoundryErrorCode, message: string }> = [
    { status: 402, body: { message: "Current plan supports adding 10 users." }, code: "user_limit", message: seatLimit },
    { status: 402, body: { error: { message: "CURRENT PLAN SUPPORTS ADDING 1 USER." } }, code: "user_limit", message: seatLimit },
    { status: 402, body: { message: "Billing setup required" }, code: "bad_response", message: `TrueFoundry returned HTTP 402 for ${registerPath}: Billing setup required` },
    { status: 403, body: {}, code: "not_admin", message: addDenied },
  ]
  for (const { status, body, code, message } of failures) {
    const { client, calls, paths } = fixture(() => Response.json(body, { status }))
    await assert.rejects(client.registerUser(adminKey, ` ${email} `), probeError(code, status, message))
    assert.deepEqual(paths(), [`POST ${registerPath}`])
    assert.equal(calls[0]?.init?.body, JSON.stringify({ email, sendInviteEmail: false, skipIfUserExists: true }))
  }
  const { client, paths } = fixture(() => new Response(null, { status: 204 }))
  assert.equal(await client.registerUser(adminKey, email), undefined)
  assert.deepEqual(paths(), [`POST ${registerPath}`])
})
