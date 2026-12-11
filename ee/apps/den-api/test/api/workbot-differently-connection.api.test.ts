import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import {
  WORKBOT_DIFFERENTLY_CAPABILITIES,
  WORKBOT_DIFFERENTLY_SCOPES,
  workbotDifferentlyConnectionViewSchema,
  type WorkbotDifferentlyProblem,
} from "@openwork/types/den/workbot-differently"
import { bootDen, field, list, startFakeHttpServer, text, type Call, type Method } from "./harness.js"

const makeKey = () => randomBytes(24).toString("hex")
const apiKey = makeKey()
const callbackToken = makeKey()
const path = "/v1/org/workbot-settings/differently"
const testPath = `${path}/test`
const runnerPath = (organizationId: string) => `/v1/headless/workbot-differently/${organizationId}`
const den = await bootDen({ env: {
  DEN_HEADLESS_RUNNER_TOKEN: makeKey(), DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callbackToken, LINEAR_API_KEY: "",
} })
const { client } = await import("../../src/db.js")
const { normalizeWorkbotDifferentlyAddress, testWorkbotDifferentlyConnection } = await import("../../src/workbot/differently-connection.js")
after(() => den.close())

const projectId = "project_example"
const template = "example"
const identity = { projectId, operator: false, scopes: WORKBOT_DIFFERENTLY_SCOPES }
const templateItem = { name: template, pools: ["primary", "secondary"], images: { primary: "example" } }
const pool = { pool: "primary", enabled: true, health: "healthy", capabilities: WORKBOT_DIFFERENTLY_CAPABILITIES }

async function fakeDifferently(problem: WorkbotDifferentlyProblem | "invalid_identity" | "redirect" | null = null) {
  const calls: Array<{ path: string | undefined; bearerCorrect: boolean }> = []
  const server = await startFakeHttpServer((request, _body, response) => {
    const bearerCorrect = request.headers.authorization === `Bearer ${apiKey}`
    calls.push({ path: request.url, bearerCorrect })
    assert.equal(bearerCorrect, true, "the fake server received the selected bearer")
    assert.equal(request.method, "GET")
    const reply = (data: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(data))
    }
    if (request.url === "/v1/me") {
      switch (problem) {
        case "unreachable": request.socket.destroy(); return
        case "redirect": response.writeHead(307, { location: "/v1/templates" }).end(); return
        case "key_rejected": reply({ error: "unauthorized" }, 401); return
        case "invalid_identity": reply({ projectId, scopes: "not an array" }); return
        case "operator_key": reply({ ...identity, operator: true }); return
        case "wrong_project": reply({ ...identity, projectId: "project_other" }); return
        case "missing_scopes": reply({ ...identity, scopes: ["sandboxes:read", "sandboxes:write"] }); return
      }
      reply(identity)
      return
    }
    if (request.url === "/v1/templates") {
      reply({ items: problem === "template_not_found" ? [{ ...templateItem, name: "other" }] : [templateItem] })
      return
    }
    if (request.url === "/v1/capabilities") {
      const unsuitable = [
        { ...pool, enabled: false }, { ...pool, health: "unhealthy" }, { ...pool, pool: "other" },
        { ...pool, pool: "secondary" }, { ...pool, capabilities: ["exec", "files"] },
      ]
      reply({ items: problem === "no_ready_pool" ? unsuitable : [...unsuitable, pool] })
      return
    }
    reply({}, 404)
  })
  return { ...server, calls }
}

function settings(url: string) {
  return { url, projectId, template }
}

function status(call: Call, expected: number, label?: string) {
  assert.equal(call.status, expected, label ?? "the route returned the expected status")
  assert.equal(call.headers.get("Cache-Control"), "no-store")
}

function noKey(call: Call) {
  assert.equal(call.text.includes(apiKey), false, "the admin response does not include the key")
  assert.equal(field(call.body, "connection", "apiKey") === undefined, true, "the admin response has no key field")
}

async function setEnabled(organizationId: string, enabled: boolean) {
  assert.equal((await den.setFeature(organizationId, "workbotDifferently", enabled)).status, 200)
}

async function workspace(name: string) {
  const org = await den.createOrg(await den.signUp(`${name} Owner`), name)
  await setEnabled(org.orgId, true)
  return { ...org, call: den.as(org.owner, org.orgId) }
}

async function rawConnection(organizationId: string) {
  if (!("getConnection" in client)) throw new Error("Expected the test MySQL pool.")
  const [rows] = await client.query("SELECT encrypted_api_key FROM workbot_differently_connection WHERE organization_id = ?", [organizationId])
  return list(rows)[0]
}

const adminRoutes: readonly { method: Method; path: string; body: boolean }[] = [
  { method: "GET", path, body: false }, { method: "PUT", path, body: true },
  { method: "POST", path: testPath, body: true }, { method: "DELETE", path, body: false },
]

function checkOutcome(problem: WorkbotDifferentlyProblem | null, passed: number) {
  return {
    ok: problem === null, reachable: passed >= 1, keyAccepted: passed >= 2, projectKey: passed >= 3,
    projectMatches: passed >= 4, hasScopes: passed >= 5, templateFound: passed >= 6, poolReady: passed >= 7, problem,
  }
}

const basic = settings("https://differently.example")

test("only members with read or manage permissions can use the connection routes", async (t) => {
  const org = await workspace("Permissions")
  const fake = await fakeDifferently()
  t.after(fake.close)
  const input = { ...settings(fake.url), apiKey }
  const roles = [
    { name: "Neither", permission: null, read: false, manage: false },
    { name: "Read only", permission: "inference.view", read: true, manage: false },
    { name: "Manage only", permission: "inference.manage", read: true, manage: true },
  ]
  for (const role of roles) {
    const member = await den.newMember(org.owner, org.orgId, role.name)
    if (role.permission) {
      const teamId = await den.createTeam(org.owner, org.orgId, role.name, [member.memberId])
      assert.equal((await org.call("POST", "/v1/permissions/sets", {
        teamId, permissions: [{ key: role.permission, status: "allow" }],
      })).status, 201)
    }
    for (const route of adminRoutes) {
      const call = await den.as(member, org.orgId)(route.method, route.path, route.body ? input : undefined)
      status(call, (route.method === "GET" ? role.read : role.manage) ? 200 : 403, `${role.name} ${route.method}`)
      noKey(call)
      if (role.manage && route.method === "POST") assert.deepEqual(call.body, checkOutcome(null, 7))
    }
  }
  assert.deepEqual(fake.calls, ["/v1/me", "/v1/templates", "/v1/capabilities"].map((path) => ({ path, bearerCorrect: true })))
})

test("organization API keys cannot use the browser connection routes", async () => {
  const org = await workspace("Session required")
  const minted = await org.call("POST", "/v1/api-keys", { name: "Example script key" })
  assert.equal(minted.status, 201)
  const headers = { "x-api-key": text(field(minted.body, "key"), "the script key") }
  for (const route of adminRoutes) {
    const body = route.body ? { ...settings("http://differently.example"), apiKey } : undefined
    const refused = await den.request(null, route.method, route.path, { headers, body })
    assert.equal(refused.status === 403 || field(refused.body, "error") === "secure_entry_required", true, route.method)
    noKey(refused)
  }
  assert.equal(await rawConnection(org.orgId), undefined)
})

test("every admin route is hidden behind the feature, before permission checks", async () => {
  const org = await workspace("Feature")
  const member = await den.newMember(org.owner, org.orgId, "No permission")
  status(await org.call("PUT", path, { ...basic, apiKey }), 200)
  await setEnabled(org.orgId, false)
  for (const call of [org.call, den.as(member, org.orgId)]) {
    for (const route of adminRoutes) {
      const refused = await call(route.method, route.path, route.body ? { ...basic, apiKey } : undefined)
      status(refused, 404)
      noKey(refused)
      assert.deepEqual(refused.body, { error: "feature_disabled", feature: "workbotDifferently" })
    }
  }
  assert.ok(await rawConnection(org.orgId), "turning off the feature does not delete saved settings")
})

test("admin responses never carry the key, and MySQL stores ciphertext", async (t) => {
  const org = await workspace("Secrets")
  const fake = await fakeDifferently()
  t.after(fake.close)
  const input = { ...settings(fake.url), apiKey }
  const save = await org.call("PUT", path, input)
  const read = await org.call("GET", path)
  const check = await org.call("POST", testPath, input)
  for (const call of [save, read, check]) {
    status(call, 200)
    noKey(call)
  }
  for (const call of [save, read]) {
    const parsed = workbotDifferentlyConnectionViewSchema.parse(call.body)
    assert.equal(parsed.connection?.hasApiKey, true)
    assert.equal(parsed.connection?.portMode, "native")
    assert.equal(parsed.connection?.contractCommit, null)
  }
  const stored = (await rawConnection(org.orgId))?.encrypted_api_key
  assert.equal(typeof stored === "string" && stored !== apiKey && !stored.includes(apiKey), true, "MySQL does not store the plaintext key")
  assert.equal(typeof stored === "string" && stored.startsWith("enc:v1:"), true)
  for (const attempt of [1, 2]) {
    const removed = await org.call("DELETE", path)
    status(removed, 200, `delete attempt ${attempt}`)
    noKey(removed)
    assert.deepEqual(removed.body, { connection: null })
  }
  assert.equal(await rawConnection(org.orgId), undefined)
  assert.equal((await den.auditStorageText()).includes(apiKey), false, "audit storage does not contain the key")
})

test("only the same normalized address can keep or use an existing key", async (t) => {
  const org = await workspace("Address changes")
  const fake = await fakeDifferently()
  t.after(fake.close)
  const input = settings(fake.url)
  const first = await org.call("PUT", path, input)
  status(first, 400)
  assert.equal(field(first.body, "error"), "api_key_required")
  const saved = await org.call("PUT", path, { ...input, url: `${fake.url}///`, apiKey })
  status(saved, 200)
  assert.equal(field(saved.body, "connection", "url"), fake.url)
  const updated = await org.call("PUT", path, { ...input, portMode: "gateway", template: "other", projectId: "project_other" })
  status(updated, 200)
  assert.equal(field(updated.body, "connection", "portMode"), "gateway")
  assert.equal(field(updated.body, "connection", "template"), "other")
  assert.equal(field(updated.body, "connection", "projectId"), "project_other")
  const checked = await org.call("POST", testPath, { ...input, url: `${fake.url}/` })
  status(checked, 200)
  noKey(checked)
  assert.deepEqual(checked.body, checkOutcome(null, 7), "test uses the requested values and the saved key")
  for (const route of [{ method: "PUT", path }, { method: "POST", path: testPath }] as const) {
    const wrong = await org.call(route.method, route.path, { ...input, url: `${fake.url}/elsewhere` })
    status(wrong, 400)
    assert.equal(field(wrong.body, "error"), "api_key_required")
    assert.equal(typeof field(wrong.body, "message"), "string")
    noKey(wrong)
    const invalid = await org.call(route.method, route.path, { ...input, [apiKey]: true, apiKey })
    status(invalid, 400)
    assert.equal(field(invalid.body, "error"), "invalid_request")
    noKey(invalid)
  }
  assert.equal(fake.calls.length, 3, "a different address never receives the stored key")
})

test("the hosted address guard rejects unsafe URLs before calling the outbound fetch", async () => {
  let sends = 0
  const options = { allowPrivateAddresses: false, fetch: async () => { sends += 1; return new Response() } }
  const blocked = [
    "http://differently.example", "http://127.0.0.1", "https://user:password@differently.example",
    "https://differently.example?query=1", "https://differently.example#fragment", "https://differently.example/?",
    "https://differently.example/#", "https://127.0.0.1", "https://10.0.0.1", "https://169.254.169.254",
    "https://[::1]", "https://[::ffff:127.0.0.1]", "https://0x7f000001",
  ]
  for (const url of blocked) {
    assert.equal(await normalizeWorkbotDifferentlyAddress(url, false), null, url)
    const tested = await testWorkbotDifferentlyConnection(createDenTypeId("organization"), { ...settings(url), apiKey }, options)
    assert.equal(JSON.stringify(tested).includes(apiKey), false)
    assert.deepEqual(tested, { result: checkOutcome("address_not_allowed", 0) }, url)
  }
  assert.equal(sends, 0)
  assert.equal(await normalizeWorkbotDifferentlyAddress("https://8.8.8.8/example///", false), "https://8.8.8.8/example")
  assert.equal(await normalizeWorkbotDifferentlyAddress("http://differently.example", true), null, "HTTP remains loopback only in development")
  assert.equal(await normalizeWorkbotDifferentlyAddress("http://127.0.0.1/", true), "http://127.0.0.1")
})

test("the admin test reports the first failure and never follows a redirect", async (t) => {
  const org = await workspace("Diagnostics")
  const cases = [
    { simulated: null, problem: null, passed: 7, calls: 3 },
    { simulated: "key_rejected", problem: "key_rejected", passed: 1, calls: 1 },
    { simulated: "invalid_identity", problem: "key_rejected", passed: 1, calls: 1 },
    { simulated: "operator_key", problem: "operator_key", passed: 2, calls: 1 },
    { simulated: "wrong_project", problem: "wrong_project", passed: 3, calls: 1 },
    { simulated: "missing_scopes", problem: "missing_scopes", passed: 4, calls: 1 },
    { simulated: "template_not_found", problem: "template_not_found", passed: 5, calls: 2 },
    { simulated: "no_ready_pool", problem: "no_ready_pool", passed: 6, calls: 3 },
    { simulated: "unreachable", problem: "unreachable", passed: 0, calls: 1 },
    { simulated: "redirect", problem: "unreachable", passed: 0, calls: 1 },
  ] as const
  for (const example of cases) {
    const server = await fakeDifferently(example.simulated)
    t.after(server.close)
    const tested = await org.call("POST", testPath, { ...settings(server.url), apiKey })
    status(tested, 200, example.simulated ?? "success")
    noKey(tested)
    assert.deepEqual(tested.body, checkOutcome(example.problem, example.passed), example.simulated ?? "success")
    assert.deepEqual(server.calls, ["/v1/me", "/v1/templates", "/v1/capabilities"].slice(0, example.calls).map((path) => ({ path, bearerCorrect: true })))
  }
  assert.equal(cases.length, 10)
  const limited = await org.call("POST", testPath, { ...settings("http://differently.example"), apiKey })
  status(limited, 429)
  assert.equal(field(limited.body, "error"), "rate_limited")
  const retry = field(limited.body, "retryAfterSeconds")
  assert.ok(typeof retry === "number" && retry > 0 && retry <= 300)
  assert.equal(limited.headers.get("Retry-After"), String(retry))
  noKey(limited)
  const another = await workspace("Separate test limit")
  const blocked = { ...settings("http://differently.example"), apiKey }
  const refused = await another.call("POST", testPath, blocked)
  status(refused, 200)
  noKey(refused)
  assert.deepEqual(refused.body, checkOutcome("address_not_allowed", 0))
  const unsaved = await another.call("PUT", path, blocked)
  status(unsaved, 400)
  assert.equal(field(unsaved.body, "error"), "address_not_allowed")
  assert.equal(typeof field(unsaved.body, "message"), "string")
  noKey(unsaved)
})

test("runner callbacks have the old shape until saved, then carry only the requested organization's key", async () => {
  const org = await workspace("Runner")
  const other = await workspace("Other runner")
  const policy = (orgId = org.orgId) => den.request(callbackToken, "GET", runnerPath(orgId))
  const noAuth = await den.request(null, "GET", runnerPath(org.orgId))
  assert.equal(noAuth.status, 401)
  assert.deepEqual(noAuth.body, { error: "unauthorized" })
  const empty = await policy()
  status(empty, 200)
  assert.deepEqual(empty.body, { enabled: true, portable: true })
  status(await org.call("PUT", path, { ...basic, apiKey, portMode: "gateway" }), 200)
  const noCommit = await policy()
  status(noCommit, 200)
  assert.equal(field(noCommit.body, "connection", "apiKey") === apiKey, true)
  assert.equal(field(noCommit.body, "connection", "contractCommit"), undefined)
  const contractCommit = "a".repeat(40)
  status(await org.call("PUT", path, { ...basic, portMode: "gateway", contractCommit }), 200)
  for (const enabled of [true, false]) {
    await setEnabled(org.orgId, enabled)
    const result = await policy()
    status(result, 200)
    assert.equal(field(result.body, "connection", "apiKey") === apiKey, true, "the callback carries the selected key")
    assert.deepEqual({
      enabled: field(result.body, "enabled"), portable: field(result.body, "portable"),
      url: field(result.body, "connection", "url"), projectId: field(result.body, "connection", "projectId"),
      template: field(result.body, "connection", "template"), portMode: field(result.body, "connection", "portMode"),
      contractCommit: field(result.body, "connection", "contractCommit"),
    }, { enabled, portable: enabled, ...basic, portMode: "gateway", contractCommit })
  }
  const separate = await policy(other.orgId)
  status(separate, 200)
  assert.equal(separate.text.includes(apiKey), false)
  assert.deepEqual(separate.body, { enabled: true, portable: true })
  const otherKey = makeKey()
  status(await other.call("PUT", path, { ...basic, apiKey: otherKey }), 200)
  const separateSaved = await policy(other.orgId)
  status(separateSaved, 200)
  assert.equal(field(separateSaved.body, "connection", "apiKey") === otherKey, true)
  assert.equal(separateSaved.text.includes(apiKey), false)
  assert.equal((await policy()).text.includes(otherKey), false)
  await setEnabled(org.orgId, true)
  status(await org.call("DELETE", path), 200)
  const removed = await policy()
  status(removed, 200)
  assert.equal(removed.text.includes(apiKey), false)
  assert.deepEqual(removed.body, { enabled: true, portable: true })
})

test("organization admins cannot read or overwrite another organization's connection", async () => {
  const a = await workspace("Organization A")
  const b = await workspace("Organization B")
  status(await a.call("PUT", path, { ...basic, apiKey }), 200)
  const before = await rawConnection(a.orgId)
  assert.ok(before)
  const spoofed = den.as(b.owner, a.orgId)
  const otherInput = { ...settings("https://127.0.0.1:1"), template: "other", apiKey: makeKey() }
  for (const route of adminRoutes) {
    const response = await spoofed(route.method, route.path, route.body ? otherInput : undefined)
    noKey(response)
    status(response, 404)
    assert.deepEqual(response.body, { error: "organization_not_found" })
    assert.equal((await rawConnection(a.orgId))?.encrypted_api_key === before.encrypted_api_key, true)
  }
  const read = await a.call("GET", path)
  status(read, 200)
  noKey(read)
  assert.equal(field(read.body, "connection", "template"), template)
  const bRead = await b.call("GET", path)
  status(bRead, 200)
  noKey(bRead)
  assert.deepEqual(bRead.body, { connection: null })
})

test("deleting an organization also deletes its encrypted connection row", async () => {
  const org = await workspace("Organization deletion")
  status(await org.call("PUT", path, { ...basic, apiKey }), 200)
  assert.ok(await rawConnection(org.orgId))
  assert.equal((await org.call("DELETE", "/v1/org")).status, 200)
  assert.equal(await rawConnection(org.orgId), undefined)
})
