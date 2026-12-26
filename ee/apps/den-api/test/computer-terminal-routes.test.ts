import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { mapFeatures } from "@openwork/features"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import type { RelayState } from "../src/computers/terminal-relay.js"
import type { AuthContextVariables } from "../src/session.js"

process.env.OPENWORK_DEV_MODE = "1"
process.env.DB_MODE = "mysql"
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/computer_terminal_routes_test"
process.env.DATABASE_POOL_CONNECTION_LIMIT = "1"
process.env.DATABASE_POOL_MAX_IDLE = "1"
process.env.DATABASE_REDIS_URL = ""
process.env.BETTER_AUTH_URL = "http://unit.test"
process.env.BETTER_AUTH_SECRET = "synthetic-computer-terminal-routes-test"
process.env.DEN_DB_ENCRYPTION_KEY = "synthetic-computer-terminal-routes-key"
const { computerTerminalResponses, registerComputerTerminalRoutes } = await import("../src/routes/computer-terminals.js")

const path = "/v1/computer-terminals"
const code = "a".repeat(32)
const otherCode = "b".repeat(32)
const organizationId = createDenTypeId("organization")
const owner = { organizationId, memberId: createDenTypeId("member"), userId: createDenTypeId("user") }
const colleague = { organizationId, memberId: createDenTypeId("member"), userId: createDenTypeId("user") }
const elsewhere = { ...owner, organizationId: createDenTypeId("organization"), memberId: createDenTypeId("member") }
const runner = { ...owner, runnerId: "test-installation" }
const desktop = { id: createDenTypeId("remoteDevice"), label: "My desktop", platform: "linux" as const }
const silent = { ...desktop, id: createDenTypeId("remoteDevice"), label: "Inactive desktop" }
const shared = { ...desktop, id: createDenTypeId("remoteDevice"), label: "Shared computer" }
const hostBody = { code, ack: 0 }
const clientBody = { computerId: desktop.id, code, after: 0 }
const now = new Date()
const contextOf = (actor: typeof owner) => ({
  organization: {
    id: actor.organizationId, name: "Test organization", slug: "test", logo: null,
    allowedEmailDomains: [], metadata: null, createdAt: now, updatedAt: now,
  },
  currentMember: {
    id: actor.memberId, userId: actor.userId, role: "member", directRole: "member",
    adminTeams: [], createdAt: now, joinedAt: now, isOwner: false, openworkWeb: false,
  },
  features: mapFeatures(() => true),
})

function setup() {
  const app = new Hono<{ Variables: AuthContextVariables }>()
  const states = new Map<string, RelayState>()
  const accessedKeys: string[] = []
  const flagActors: typeof owner[] = []
  const flags = { computers: true, computerTerminals: true }
  let memberChecks = 0
  let policyAllows = true
  let connected = true
  let storeAvailable = true
  const memberByCredential = new Map([["member", owner], ["colleague", colleague], ["elsewhere", elsewhere]])

  app.use("*", computerTerminalResponses)
  app.use("*", async (c, next) => {
    const credential = c.req.header("Authorization")
    const member = memberByCredential.get(credential ?? "")
    const actor = member ?? (credential === "agent" || credential === "api-key" ? owner : undefined)
    const signInSessionId = member ? createDenTypeId("session") : null
    c.set("signInSessionId", signInSessionId)
    c.set("user", actor ? {
      id: actor.userId, name: "Test member", email: "member@example.test", emailVerified: true,
      image: null, createdAt: now, updatedAt: now,
    } : null)
    c.set("session", actor && credential !== "api-key" ? {
      id: signInSessionId ?? "mcp_internal", userId: actor.userId, token: "test-session", activeOrganizationId: actor.organizationId,
      activeTeamId: null, expiresAt: new Date(now.getTime() + 60_000), ipAddress: null,
      userAgent: null, createdAt: now, updatedAt: now,
    } : null)
    c.set("apiKey", credential === "api-key" ? {
      id: createDenTypeId("apiKey"), configId: "test", referenceId: owner.userId, metadata: null,
      type: "standard", configScopes: [], configAreas: null,
    } : null)
    await next()
  })
  const activity: string[] = []
  registerComputerTerminalRoutes(app, {
    async activity(actor, deviceId, action) {
      assert.equal(actor.memberId, owner.memberId)
      assert.equal(deviceId, desktop.id)
      activity.push(action)
    },
    async resolveMember(c, next) {
      memberChecks++
      const actor = memberByCredential.get(c.req.header("Authorization") ?? "") ?? owner
      c.set("organizationContext", contextOf(actor))
      await next()
    },
    async authorizeRunner(c, next) {
      if (c.req.header("Authorization") !== "runner") return c.json({ error: "unauthorized" }, 401)
      c.set("computerRunner", runner)
      await next()
    },
    async flags(actor) {
      flagActors.push(actor)
      return flags
    },
    async policy() { return policyAllows },
    async runnerDevice(identity, sync) {
      assert.deepEqual(identity, runner)
      assert.equal(sync, true)
      return connected ? desktop : null
    },
    async ownedDevices(actor, id) {
      if (actor.organizationId !== organizationId || actor.memberId !== owner.memberId || !connected) return []
      return [desktop, silent].filter((device) => id === undefined || device.id === id)
    },
    store: {
      async read(key) {
        accessedKeys.push(key)
        if (!storeAvailable) throw new Error("private backend details")
        return states.get(key) ?? null
      },
      async update(key, change) {
        accessedKeys.push(key)
        if (!storeAvailable) throw new Error("private backend details")
        const { state, response } = change(states.get(key) ?? null)
        if (state) states.set(key, state)
        else states.delete(key)
        return response
      },
    },
  })
  const list = (credential = "member") => app.request(path, { headers: { Authorization: credential } })
  const post = (route: "host" | "client", credential: string, payload: unknown, contentType = "application/json") =>
    app.request(`${path}/${route}`, {
      method: "POST", headers: { Authorization: credential, "Content-Type": contentType },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    })
  const host = (payload = hostBody) => post("host", "runner", payload)
  const client = (payload = clientBody, credential = "member") => post("client", credential, payload)
  return {
    app, states, accessedKeys, flagActors, flags, list, post, host, client, activity,
    memberChecks: () => memberChecks,
    denyPolicy: () => { policyAllows = false },
    disconnect: () => { connected = false },
    loseStore: () => { storeAvailable = false },
  }
}

async function expectError(response: Response, status: number) {
  assert.equal(response.status, status)
  assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/)
  assert.equal(response.headers.get("Cache-Control"), "no-store")
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ["error", "message"])
  assert.equal(typeof body.error, "string")
  assert.equal(typeof body.message, "string")
  return body
}

void test("a member session is required for list and client, and a runner token is required for host", async () => {
  const app = setup()
  for (const credential of ["agent", "api-key", "runner", "anonymous"]) {
    const status = credential === "agent" || credential === "api-key" ? 403 : 401
    await expectError(await app.list(credential), status)
    await expectError(await app.client(clientBody, credential), status)
  }
  await expectError(await app.post("host", "member", hostBody), 401)
  assert.equal(app.memberChecks(), 0)
  assert.deepEqual(app.accessedKeys, [])
})

void test("both effective member flags and organization policy gate every terminal route", async () => {
  for (const disabled of ["computers", "computerTerminals", "policy"] as const) {
    const app = setup()
    if (disabled === "policy") app.denyPolicy()
    else app.flags[disabled] = false
    const status = disabled === "policy" ? 403 : 404
    await expectError(await app.list(), status)
    await expectError(await app.client(), status)
    await expectError(await app.host(), status)
    assert.equal(app.flagActors.length, 3)
    assert.ok(app.flagActors.every((actor) => actor.userId === owner.userId && actor.organizationId === organizationId))
    assert.deepEqual(app.accessedKeys, [])
  }
})

void test("only the signed-in owner can see and exchange data with a live personal share", async () => {
  const app = setup()
  const key = `${organizationId}:${owner.memberId}:${desktop.id}`
  const started = await app.host()
  assert.equal(started.status, 200)
  assert.deepEqual(await started.json(), { computerId: desktop.id, commands: [], attached: false })
  assert.deepEqual([...app.states.keys()], [key])
  assert.deepEqual(await (await app.list()).json(), { computers: [desktop] })

  app.accessedKeys.length = 0
  for (const credential of ["colleague", "elsewhere"]) {
    assert.deepEqual(await (await app.list(credential)).json(), { computers: [] })
    await expectError(await app.client(clientBody, credential), 403)
  }
  await expectError(await app.client({ ...clientBody, computerId: shared.id }), 403)
  assert.deepEqual(app.accessedKeys, [])
  await expectError(await app.client({ ...clientBody, code: otherCode }), 403)
  await expectError(await app.host({ code: otherCode, ack: 0 }), 403)

  const opened = await app.post("client", "member", { ...clientBody, action: "open" })
  assert.deepEqual(await opened.json(), { output: [], attached: true })
  assert.deepEqual(await (await app.host()).json(), {
    computerId: desktop.id, commands: [{ seq: 1, type: "open" }], attached: true,
  })
  assert.equal((await app.post("host", "runner", { code, ack: 1, output: { seq: 1, data: "ready" } })).status, 200)
  assert.deepEqual(await (await app.client()).json(), { output: [{ seq: 1, data: "ready" }], attached: true })

  assert.equal((await app.post("host", "runner", { ...hostBody, stop: true })).status, 200)
  assert.deepEqual(app.activity, ["open", "stop"])
  assert.deepEqual(await (await app.list()).json(), { computers: [] })
  await expectError(await app.client(), 410)
})

void test("an expired or disconnected computer cannot be listed or reached", async () => {
  const app = setup()
  assert.equal((await app.host()).status, 200)
  for (const state of app.states.values()) state.expiresAt = 0
  assert.deepEqual(await (await app.list()).json(), { computers: [] })
  await expectError(await app.client(), 410)

  assert.equal((await app.host()).status, 200)
  app.disconnect()
  app.accessedKeys.length = 0
  assert.deepEqual(await (await app.list()).json(), { computers: [] })
  await expectError(await app.host(), 403)
  await expectError(await app.client(), 403)
  assert.deepEqual(app.accessedKeys, [])
})

void test("malformed and oversize bodies never reach the relay or leak request content", async () => {
  const app = setup()
  for (const response of await Promise.all([
    app.post("host", "runner", `{"code":"${code}"`),
    app.post("host", "runner", { ...hostBody, output: { seq: 1, data: "a".repeat(128 * 1024) } }),
    app.post("client", "member", { ...clientBody, [code]: true }),
    app.post("client", "member", clientBody, "text/plain"),
    app.app.request(`${path}?code=${code}`, { headers: { Authorization: "member" } }),
  ])) {
    const body = await expectError(response, 400)
    assert.ok(!body.message.includes(code))
  }
  assert.deepEqual(app.accessedKeys, [])
})

void test("a failed relay store is unavailable without exposing its errors", async () => {
  const app = setup()
  app.loseStore()
  for (const response of await Promise.all([app.list(), app.host(), app.client()])) {
    const body = await expectError(response, 503)
    assert.ok(!body.message.includes("private backend details"))
  }
})

void test("terminal endpoints are absent from the OpenAPI tool discovery document", async () => {
  const { app } = setup()
  const document = await generateSpecs(app)
  assert.equal(document.paths?.[path]?.get, undefined)
  assert.equal(document.paths?.[`${path}/host`]?.post, undefined)
  assert.equal(document.paths?.[`${path}/client`]?.post, undefined)
})
