import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  SANDBOX_LINK_CAPABILITIES,
  SANDBOX_LINK_SCOPES,
  sandboxLinkViewSchema,
  sandboxRunnerDecisionSchema,
  type SandboxRunnerUse,
  type SandboxLinkProblem,
} from "@openwork/types/den/sandbox-link"
import { bootDen, field, list, startFakeHttpServer, text, type Call, type Method } from "./harness.js"

const makeKey = () => randomBytes(24).toString("hex")
const apiKey = makeKey()
const callbackToken = makeKey()
const path = "/v1/org/sandbox-link"
const testPath = `${path}/test`
const legacyRunnerPath = (organizationId: string) => `/v1/headless/workbot-differently/${organizationId}`
const runnerPath = (organizationId: string, use: string) => `/v1/headless/sandbox-link/${organizationId}?use=${use}`
const den = await bootDen({ env: {
  DEN_HEADLESS_RUNNER_TOKEN: makeKey(), DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callbackToken, LINEAR_API_KEY: "",
} })
const { client } = await import("../../src/db.js")
const { normalizeSandboxLinkAddress } = await import("../../src/sandbox-link/address.js")
const { testSandboxLinkConnection } = await import("../../src/sandbox-link/test-connection.js")
const { resolveSandboxLink } = await import("../../src/sandbox-link/resolver.js")
const { saveConfigSandboxLink, removeConfigSandboxLink } = await import("../../src/sandbox-link/store.js")
after(() => den.close())

const projectId = "project_example"
const template = "example"
const identity = { projectId, operator: false, scopes: SANDBOX_LINK_SCOPES }
const templateItem = { name: template, pools: ["primary", "secondary"], images: { primary: "example" } }
const pool = { pool: "primary", enabled: true, health: "healthy", capabilities: SANDBOX_LINK_CAPABILITIES }

async function fakeDifferently(problem: SandboxLinkProblem | "invalid_identity" | "redirect" | null = null) {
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
  assert.equal(field(call.body, "link", "apiKey") === undefined, true, "the admin response has no key field")
}

async function setSandboxLinkEnabled(organizationId: string, enabled: boolean) {
  assert.equal((await den.setFeature(organizationId, "sandboxLink", enabled)).status, 200)
}

async function workspace(name: string) {
  const org = await den.createOrg(await den.signUp(`${name} Owner`), name)
  await setSandboxLinkEnabled(org.orgId, true)
  return { ...org, call: den.as(org.owner, org.orgId) }
}

async function rawLink(organizationId: string) {
  if (!("getConnection" in client)) throw new Error("Expected the test MySQL pool.")
  const [rows] = await client.query("SELECT encrypted_api_key FROM organization_sandbox_link WHERE organization_id = ?", [organizationId])
  return list(rows)[0]
}

const adminRoutes: readonly { method: Method; path: string; body: boolean }[] = [
  { method: "GET", path, body: false }, { method: "PUT", path, body: true },
  { method: "POST", path: testPath, body: true }, { method: "DELETE", path, body: false },
]

function checkOutcome(problem: SandboxLinkProblem | null, passed: number) {
  return {
    ok: problem === null, reachable: passed >= 1, keyAccepted: passed >= 2, projectKey: passed >= 3,
    projectMatches: passed >= 4, hasScopes: passed >= 5, templateFound: passed >= 6, poolReady: passed >= 7, problem,
  }
}

const basic = settings("https://differently.example")
const unsupported = [
  { use: "cloud_computer", backend: "builtin", reason: "not_supported", missing: ["volumes", "detached_exec", "lifecycle_auto_pause"] },
  { use: "registered_tool", backend: "builtin", reason: "not_supported", missing: ["cloud_computer", "differently_executor"] },
]
const unconfiguredView = {
  link: null, source: "none", managedBy: null, editable: true,
  uses: [
    { use: "workbot_computer", backend: "builtin", reason: "not_configured", missing: [] },
    { use: "agent_computer", backend: "builtin", reason: "not_configured", missing: [] },
    ...unsupported,
  ],
}

test("only members with read or manage permissions can use the connection routes", async (t) => {
  const org = await workspace("Permissions")
  const fake = await fakeDifferently()
  t.after(fake.close)
  const input = { ...settings(fake.url), apiKey }
  const roles = [
    { name: "Neither", permission: null, read: false, manage: false },
    { name: "Read only", permission: "computers.view", read: true, manage: false },
    { name: "Manage only", permission: "organization.update", read: false, manage: true },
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
  assert.equal(await rawLink(org.orgId), undefined)
})

test("every admin route is hidden behind the feature, before permission checks", async () => {
  const org = await workspace("Feature")
  const member = await den.newMember(org.owner, org.orgId, "No permission")
  status(await org.call("PUT", path, { ...basic, apiKey }), 200)
  await setSandboxLinkEnabled(org.orgId, false)
  for (const call of [org.call, den.as(member, org.orgId)]) {
    for (const route of adminRoutes) {
      const refused = await call(route.method, route.path, route.body ? { ...basic, apiKey } : undefined)
      status(refused, 404)
      noKey(refused)
      assert.deepEqual(refused.body, { error: "feature_disabled", feature: "sandboxLink" })
    }
  }
  assert.ok(await rawLink(org.orgId), "turning off the feature does not delete saved settings")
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
    const parsed = sandboxLinkViewSchema.parse(call.body)
    assert.equal(parsed.source, "organization")
    assert.equal(parsed.managedBy, "admin")
    assert.equal(parsed.editable, true)
    assert.equal(parsed.link?.hasApiKey, true)
    assert.equal(parsed.link?.portMode, "native")
    assert.equal(parsed.link?.contractCommit, null)
  }
  const stored = (await rawLink(org.orgId))?.encrypted_api_key
  assert.equal(typeof stored === "string" && stored !== apiKey && !stored.includes(apiKey), true, "MySQL does not store the plaintext key")
  assert.equal(typeof stored === "string" && stored.startsWith("enc:v1:"), true)
  for (const attempt of [1, 2]) {
    const removed = await org.call("DELETE", path)
    status(removed, 200, `delete attempt ${attempt}`)
    noKey(removed)
    assert.deepEqual(removed.body, unconfiguredView)
  }
  assert.equal(await rawLink(org.orgId), undefined)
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
  assert.equal(field(saved.body, "link", "url"), fake.url)
  const updated = await org.call("PUT", path, { ...input, portMode: "gateway", template: "other", projectId: "project_other" })
  status(updated, 200)
  assert.equal(field(updated.body, "link", "portMode"), "gateway")
  assert.equal(field(updated.body, "link", "template"), "other")
  assert.equal(field(updated.body, "link", "projectId"), "project_other")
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
    assert.equal(await normalizeSandboxLinkAddress(url, false), null, url)
    const tested = await testSandboxLinkConnection(createDenTypeId("organization"), { ...settings(url), apiKey }, options)
    assert.equal(JSON.stringify(tested).includes(apiKey), false)
    assert.deepEqual(tested, { result: checkOutcome("address_not_allowed", 0) }, url)
  }
  assert.equal(sends, 0)
  assert.equal(await normalizeSandboxLinkAddress("https://8.8.8.8/example///", false), "https://8.8.8.8/example")
  assert.equal(await normalizeSandboxLinkAddress("http://differently.example", true), null, "HTTP remains loopback only in development")
  assert.equal(await normalizeSandboxLinkAddress("http://127.0.0.1/", true), "http://127.0.0.1")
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

test("runner callbacks resolve each use and return only the selected organization's key", async () => {
  const org = await workspace("Runner")
  const other = await workspace("Other runner")
  const setWorkbot = async (enabled: boolean) => {
    assert.equal((await den.setFeature(org.orgId, "workbotDifferently", enabled)).status, 200)
  }
  await setWorkbot(true)
  const read = (use: SandboxRunnerUse, orgId = org.orgId) => den.request(callbackToken, "GET", runnerPath(orgId, use))
  const legacy = () => den.request(callbackToken, "GET", legacyRunnerPath(org.orgId))
  const noAuth = await den.request(null, "GET", runnerPath(org.orgId, "agent_computer"))
  status(noAuth, 401)
  assert.deepEqual(noAuth.body, { error: "unauthorized" })
  for (const bad of [runnerPath(org.orgId, "cloud_computer"), runnerPath(org.orgId, "wrong"), runnerPath("org_invalid", "agent_computer"), runnerPath(org.orgId, "")]) {
    const refused = await den.request(callbackToken, "GET", bad)
    status(refused, 400)
    assert.deepEqual(refused.body, { error: "invalid_request" })
  }
  const nothing = (use: SandboxRunnerUse, enabled: boolean) => ({
    use, backend: "builtin", source: "none", enabled, portable: use === "workbot_computer" && enabled, reason: "not_configured",
  })
  assert.deepEqual((await read("workbot_computer")).body, nothing("workbot_computer", true))
  assert.deepEqual((await read("agent_computer")).body, nothing("agent_computer", true))
  assert.deepEqual((await legacy()).body, { enabled: true, portable: true })
  status(await org.call("PUT", path, { ...basic, apiKey, portMode: "gateway" }), 200)
  const noCommit = await read("agent_computer")
  status(noCommit, 200)
  assert.equal(field(noCommit.body, "link", "apiKey") === apiKey, true)
  assert.equal(field(noCommit.body, "link", "contractCommit"), undefined)
  const contractCommit = "a".repeat(40)
  status(await org.call("PUT", path, { ...basic, portMode: "gateway", contractCommit }), 200)
  for (const workbotEnabled of [true, false]) {
    const agentEnabled = !workbotEnabled
    await setWorkbot(workbotEnabled)
    await setSandboxLinkEnabled(org.orgId, agentEnabled)
    for (const use of ["workbot_computer", "agent_computer"] as const) {
      const call = await read(use)
      status(call, 200)
      const { link, ...decision } = sandboxRunnerDecisionSchema.parse(call.body)
      assert.equal(link?.apiKey === apiKey, true, "the callback carries the selected key")
      const enabled = use === "workbot_computer" ? workbotEnabled : agentEnabled
      assert.deepEqual(decision, {
        use, enabled, portable: use === "workbot_computer" && workbotEnabled,
        source: "organization", backend: enabled ? "differently" : "builtin", reason: enabled ? null : "feature_off",
      })
      assert.equal(link?.url, basic.url)
      assert.equal(link?.projectId, basic.projectId)
      assert.equal(link?.template, basic.template)
      assert.equal(link?.portMode, "gateway")
      assert.equal(link?.contractCommit, contractCommit)
    }
    const previous = await legacy()
    status(previous, 200)
    assert.deepEqual(previous.body, { enabled: workbotEnabled, portable: workbotEnabled })
  }
  const separate = await read("agent_computer", other.orgId)
  status(separate, 200)
  assert.equal(separate.text.includes(apiKey), false)
  assert.deepEqual(separate.body, nothing("agent_computer", true))
  await setSandboxLinkEnabled(other.orgId, false)
  assert.deepEqual((await read("agent_computer", other.orgId)).body, nothing("agent_computer", false))
  await setSandboxLinkEnabled(other.orgId, true)
  const otherKey = makeKey()
  status(await other.call("PUT", path, { ...basic, apiKey: otherKey }), 200)
  const separateSaved = await read("agent_computer", other.orgId)
  status(separateSaved, 200)
  assert.equal(field(separateSaved.body, "link", "apiKey") === otherKey, true)
  assert.equal(separateSaved.text.includes(apiKey), false)
  assert.equal((await read("agent_computer")).text.includes(otherKey), false)
  const decision = await resolveSandboxLink(org.orgId, "agent_computer")
  assert.equal(decision.link, undefined)
  assert.equal(decision.managedBy, "admin")
  for (const use of ["cloud_computer", "registered_tool"] as const) {
    const unused = await resolveSandboxLink(org.orgId, use, { includeSecret: true })
    assert.equal(unused.backend, "builtin")
    assert.equal(unused.reason, "not_supported")
    assert.equal(unused.link, undefined)
    assert.deepEqual(unused.missing, unsupported.find((entry) => entry.use === use)?.missing)
  }
  const currentView = sandboxLinkViewSchema.parse((await org.call("GET", path)).body)
  assert.deepEqual(currentView.uses, [
    { use: "workbot_computer", backend: "builtin", reason: "feature_off", missing: [] },
    { use: "agent_computer", backend: "differently", reason: null, missing: [] },
    ...unsupported,
  ])
  status(await org.call("DELETE", path), 200)
  const removed = await read("agent_computer")
  status(removed, 200)
  assert.equal(removed.text.includes(apiKey), false)
  assert.deepEqual(removed.body, nothing("agent_computer", true))
  assert.equal((await den.auditStorageText()).includes(apiKey), false, "runner audit storage does not contain the key")
})

test("a config-managed link is read-only through the admin routes", async () => {
  const org = await workspace("Configuration")
  const id = normalizeDenTypeId("organization", org.orgId)
  assert.deepEqual(await saveConfigSandboxLink(id, { ...basic, apiKey }), { ok: true })
  const first = await rawLink(id)
  assert.ok(first)
  assert.deepEqual(await saveConfigSandboxLink(id, { ...basic, url: `${basic.url}/`, template: "config template" }), { ok: true })
  assert.equal((await rawLink(id))?.encrypted_api_key === first.encrypted_api_key, true)
  assert.deepEqual(await saveConfigSandboxLink(id, { ...basic, url: `${basic.url}/other` }), { error: "api_key_required" })
  const call = await org.call("GET", path)
  status(call, 200)
  noKey(call)
  const view = sandboxLinkViewSchema.parse(call.body)
  assert.equal(view.editable, false)
  assert.equal(view.managedBy, "config")
  assert.equal(view.source, "organization")
  assert.equal(view.link?.template, "config template")
  for (const response of [
    await org.call("PUT", path, { ...basic, apiKey: makeKey() }), await org.call("PUT", path, basic), await org.call("DELETE", path),
  ]) {
    status(response, 409)
    noKey(response)
    assert.equal(field(response.body, "error"), "managed_by_config")
    assert.equal(typeof field(response.body, "message"), "string")
  }
  assert.equal((await rawLink(id))?.encrypted_api_key === first.encrypted_api_key, true)
  await removeConfigSandboxLink(id)
  assert.equal(await rawLink(id), undefined)
  assert.deepEqual((await org.call("GET", path)).body, unconfiguredView)
})

test("organization admins cannot read or overwrite another organization's connection", async () => {
  const a = await workspace("Organization A")
  const b = await workspace("Organization B")
  status(await a.call("PUT", path, { ...basic, apiKey }), 200)
  const before = await rawLink(a.orgId)
  assert.ok(before)
  const spoofed = den.as(b.owner, a.orgId)
  const otherInput = { ...settings("https://127.0.0.1:1"), template: "other", apiKey: makeKey() }
  for (const route of adminRoutes) {
    const response = await spoofed(route.method, route.path, route.body ? otherInput : undefined)
    noKey(response)
    status(response, 404)
    assert.deepEqual(response.body, { error: "organization_not_found" })
    assert.equal((await rawLink(a.orgId))?.encrypted_api_key === before.encrypted_api_key, true)
  }
  const read = await a.call("GET", path)
  status(read, 200)
  noKey(read)
  assert.equal(field(read.body, "link", "template"), template)
  const bRead = await b.call("GET", path)
  status(bRead, 200)
  noKey(bRead)
  assert.deepEqual(bRead.body, unconfiguredView)
})

test("deleting an organization also deletes its encrypted connection row", async () => {
  const org = await workspace("Organization deletion")
  status(await org.call("PUT", path, { ...basic, apiKey }), 200)
  assert.ok(await rawLink(org.orgId))
  assert.equal((await org.call("DELETE", "/v1/org")).status, 200)
  assert.equal(await rawLink(org.orgId), undefined)
})
