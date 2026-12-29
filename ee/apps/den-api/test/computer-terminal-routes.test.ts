import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { mapFeatures } from "@openwork/features"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { findAuditRouteDeclaration } from "../src/audit/routes/index.js"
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
const source = { ...desktop, id: createDenTypeId("remoteDevice"), label: "Chat source" }
const otherSource = { ...source, id: createDenTypeId("remoteDevice"), label: "Other chat source" }
const colleagueSource = { ...source, id: createDenTypeId("remoteDevice") }
const elsewhereSource = { ...source, id: createDenTypeId("remoteDevice") }
const sourceRunner = { ...owner, runnerId: "source-installation" }
const otherSourceRunner = { ...owner, runnerId: "other-source-installation" }
const colleagueRunner = { ...colleague, runnerId: "colleague-installation" }
const elsewhereRunner = { ...elsewhere, runnerId: "elsewhere-installation" }
const missingRunner = { ...owner, runnerId: "unregistered-installation" }
const hostBody = { code, ack: 0 }
const clientBody = { computerId: desktop.id, code, after: 0 }
const grantId = randomUUID()
const chatGrant = { sourceId: source.id, grantId }
const chatHostBody = { ...hostBody, chat: chatGrant }
const chatJob = { id: randomUUID(), command: "printf ready", workdir: "/private-project", timeoutMs: 30_000 }
const chatIds = { computerId: desktop.id, grantId, id: chatJob.id }
const chatRun = { ...chatIds, ...chatJob, action: "run" }
const chatPoll = { ...chatIds, action: "poll" }
const chatCancel = { ...chatIds, action: "cancel" }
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
  let sandboxRequired = false
  let connected = true
  let storeAvailable = true
  const disconnectedDevices = new Set<string>()
  const memberByCredential = new Map([["member", owner], ["colleague", colleague], ["elsewhere", elsewhere]])
  const runnerByCredential = new Map([
    ["runner", runner], ["source-runner", sourceRunner], ["other-source-runner", otherSourceRunner],
    ["colleague-runner", colleagueRunner], ["elsewhere-runner", elsewhereRunner], ["missing-runner", missingRunner],
  ])
  const runnerDevices = new Map([
    [runner.runnerId, desktop], [sourceRunner.runnerId, source], [otherSourceRunner.runnerId, otherSource],
    [colleagueRunner.runnerId, colleagueSource], [elsewhereRunner.runnerId, elsewhereSource],
  ])
  const ownedByMember = new Map([
    [owner.memberId, { organizationId, devices: [desktop, silent, source, otherSource] }],
    [colleague.memberId, { organizationId, devices: [colleagueSource] }],
    [elsewhere.memberId, { organizationId: elsewhere.organizationId, devices: [elsewhereSource] }],
  ])
  const runnerLookups: { runnerId: string; sync: boolean }[] = []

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
  const machineToken = "c".repeat(64)
  let pending = false
  let paired = false
  registerComputerTerminalRoutes(app, {
    enrollment: {
      async issue() { pending = true; return { code, computerId: desktop.id } },
      async lookup(purpose, secret) {
        if (purpose === "pair" ? !pending || secret !== code : !paired || secret !== machineToken) return null
        return { ...owner, deviceId: desktop.id, label: desktop.label, sourceId: source.id }
      },
      async redeem() {
        if (!pending) return null
        pending = false
        paired = true
        return { token: machineToken, computerId: desktop.id, label: desktop.label, sourceId: source.id,
          memberId: owner.memberId, organizationId, renewWhileRunning: false }
      },
      async heartbeat(_grant, _token, stop) { if (stop) paired = false },
    },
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
      const identity = runnerByCredential.get(c.req.header("Authorization") ?? "")
      if (!identity) return c.json({ error: "unauthorized" }, 401)
      c.set("computerRunner", identity)
      await next()
    },
    async flags(actor) {
      flagActors.push(actor)
      return flags
    },
    async policy() { return policyAllows },
    async chatPolicy() { return !sandboxRequired },
    async runnerDevice({ runnerId }, sync) {
      runnerLookups.push({ runnerId, sync })
      return connected ? runnerDevices.get(runnerId) ?? null : null
    },
    async ownedDevices(actor, ids) {
      const scope = ownedByMember.get(actor.memberId)
      if (!connected || scope?.organizationId !== actor.organizationId) return []
      return scope.devices.filter(({ id }) => !disconnectedDevices.has(id) && (ids === undefined || ids.includes(id)))
        .map(device => ({ ...device, lastSeenAt: null }))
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
  const post = (route: "host" | "client" | "chat" | "pair" | "enroll" | "machine", credential: string | null, payload: unknown, contentType = "application/json") =>
    app.request(`${path}/${route}`, {
      method: "POST", headers: { ...(credential === null ? {} : { Authorization: credential }), "Content-Type": contentType },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    })
  const host = (payload: unknown = hostBody) => post("host", "runner", payload)
  const client = (payload = clientBody, credential = "member") => post("client", credential, payload)
  const chatList = (credential: string | null = "source-runner") => app.request(`${path}/chat`, {
    headers: credential === null ? {} : { Authorization: credential },
  })
  const chat = (payload: unknown = chatRun, credential: string | null = "source-runner") => post("chat", credential, payload)
  return {
    app, states, accessedKeys, flagActors, flags, list, post, host, client, activity, chatList, chat, runnerLookups,
    memberChecks: () => memberChecks,
    denyPolicy: () => { policyAllows = false },
    requireSandbox: () => { sandboxRequired = true },
    disconnect: () => { connected = false },
    disconnectDevice: (id: string) => { disconnectedDevices.add(id) },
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

void test("one-use enrollment hosts only its own terminal and approved source; disconnect revokes it", async () => {
  const app = setup()
  const input = { label: desktop.label, sourceId: source.id }
  for (const credential of ["api-key", "agent", "colleague"]) await expectError(await app.post("pair", credential, input), 403)
  const pair = await app.post("pair", "member", input)
  assert.equal(pair.status, 200)
  assert.equal(pair.headers.get("Cache-Control"), "no-store")
  const ticket = await pair.json()
  assert.equal(ticket.computerId, desktop.id)
  const status = async (who = "member") => (await app.app.request(path, { headers: { Authorization: who, "X-OpenWork-Pairing-Device": ticket.computerId } })).json()
  assert.deepEqual(await status(), { connected: false })
  const auth = `Pair ${ticket.code}`
  const body = { platform: "win32" }
  const response = await app.post("enroll", auth, body)
  assert.equal(response.status, 200)
  const enrollment = await response.json()
  assert.equal(enrollment.sourceName, source.label)
  const machine = `Machine ${enrollment.token}`
  await expectError(await app.post("enroll", auth, body), 401)
  await expectError(await app.post("machine", auth, hostBody), 401)
  await expectError(await app.post("machine", "member", hostBody), 401)
  await expectError(await app.list(machine), 401)
  await expectError(await app.client(clientBody, machine), 401)
  await expectError(await app.chatList(machine), 401)
  await expectError(await app.post("host", machine, hostBody), 401)
  await expectError(await app.post("machine", machine, { ...hostBody, chat: { ...chatGrant, sourceId: otherSource.id } }), 403)
  assert.equal((await app.post("machine", machine, chatHostBody)).status, 200)
  assert.deepEqual(await status(), { connected: true, computerId: desktop.id, sourceId: source.id })
  assert.deepEqual(await status("colleague"), { connected: false })
  assert.equal((await app.client()).status, 200)
  await expectError(await app.client(clientBody, "colleague"), 403)
  app.flags.computerTerminals = false
  await expectError(await app.post("machine", machine, hostBody), 404)
  app.flags.computerTerminals = true
  app.disconnectDevice(desktop.id)
  assert.deepEqual(await status(), { connected: false })
  await expectError(await app.post("machine", machine, hostBody), 403)
})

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

  for (const credential of ["colleague", "elsewhere"]) {
    assert.deepEqual(await (await app.list(credential)).json(), { computers: [] })
  }
  app.accessedKeys.length = 0
  for (const credential of ["colleague", "elsewhere"]) {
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
    app.app.request(`${path}/chat?code=${code}`, { headers: { Authorization: "source-runner" } }),
    app.chat({ ...chatRun, code }),
    app.chat({ ...chatRun, command: code.repeat(4_097) }),
    app.chat({ ...chatRun, command: "x".repeat(96_001) }),
    app.chat({ ...chatRun, workdir: "x".repeat(1_025) }),
    app.chat({ ...chatRun, workdir: "  " }),
    app.chat({ ...chatRun, workdir: "/fixture/\nfolder" }),
    app.chat({ ...chatRun, sourceId: otherSource.id }),
  ])) {
    const body = await expectError(response, 400)
    assert.ok(!body.message.includes(code))
  }
  assert.deepEqual(app.accessedKeys, [])
})

void test("a failed relay store is unavailable without exposing its errors", async () => {
  const app = setup()
  app.loseStore()
  for (const response of await Promise.all([app.list(), app.host(), app.client(), app.chatList(), app.chat()])) {
    const body = await expectError(response, 503)
    assert.ok(!body.message.includes("private backend details"))
  }
})

void test("chat terminal discovery and actions require a runner token", async () => {
  const app = setup()
  for (const credential of [null, "member", "agent", "api-key"]) {
    await expectError(await app.chatList(credential), 401)
    for (const action of [chatRun, chatPoll, chatCancel]) {
      await expectError(await app.chat(action, credential), 401)
    }
  }
  assert.equal(app.memberChecks(), 0)
  assert.deepEqual(app.accessedKeys, [])
})

void test("chat discovery, actions and host opt-in honor both feature flags and native terminal policy", async () => {
  for (const disabled of ["computers", "computerTerminals", "policy"] as const) {
    const app = setup()
    assert.equal((await app.host(chatHostBody)).status, 200)
    assert.equal((await app.chat()).status, 200)
    app.accessedKeys.length = 0
    if (disabled === "policy") app.denyPolicy()
    else app.flags[disabled] = false
    const status = disabled === "policy" ? 403 : 404
    const deniedList = await expectError(await app.chatList(), status)
    if (status === 404) assert.equal(deniedList.error, "feature_disabled")
    for (const action of [chatRun, chatPoll, chatCancel]) {
      await expectError(await app.chat(action), status)
    }
    await expectError(await app.host(chatHostBody), status)
    assert.ok(app.flagActors.every((actor) => actor.userId === owner.userId && actor.organizationId === organizationId))
    assert.deepEqual(app.accessedKeys, [])
  }
})

void test("an organization's agent sandbox requirement blocks native chat while preserving the interactive viewer", async () => {
  const app = setup()
  assert.equal((await app.host(chatHostBody)).status, 200)
  assert.equal((await app.chat()).status, 200)
  app.requireSandbox()
  app.accessedKeys.length = 0
  await expectError(await app.chatList(), 403)
  for (const action of [chatRun, chatPoll, chatCancel]) await expectError(await app.chat(action), 403)
  await expectError(await app.host(chatHostBody), 403)
  assert.deepEqual(app.accessedKeys, [])
  assert.equal((await app.host()).status, 200)
  assert.equal((await app.client()).status, 200)
})

void test("a viewer-only share remains available to the viewer but not to chat", async () => {
  const app = setup()
  assert.equal((await app.host()).status, 200)
  assert.deepEqual(await (await app.list()).json(), { computers: [desktop] })
  assert.deepEqual(await (await app.chatList()).json(), { computers: [] })
  await expectError(await app.chat(), 410)
  assert.deepEqual(await (await app.host()).json(), { computerId: desktop.id, commands: [], attached: false })
})

void test("native chat only discovers and dispatches to an active grant for the caller's runner device", async () => {
  const app = setup()
  const start = await app.host(chatHostBody)
  assert.equal(start.status, 200)
  assert.deepEqual(await start.json(), { computerId: desktop.id, commands: [], attached: false, chatJob: null })
  const listed = await app.chatList()
  assert.equal(listed.headers.get("Cache-Control"), "no-store")
  assert.deepEqual(await listed.json(), { computers: [{ ...desktop, grantId }] })
  assert.deepEqual(await (await app.list()).json(), { computers: [desktop] })
  assert.deepEqual(app.runnerLookups, [{ runnerId: runner.runnerId, sync: true }, { runnerId: sourceRunner.runnerId, sync: false }])

  for (const credential of ["runner", "other-source-runner", "colleague-runner", "elsewhere-runner"]) {
    assert.deepEqual(await (await app.chatList(credential)).json(), { computers: [] })
    for (const action of [chatRun, chatPoll, chatCancel]) await expectError(await app.chat(action, credential), 403)
  }
  await expectError(await app.chatList("missing-runner"), 403)
  await expectError(await app.chat(chatRun, "missing-runner"), 403)
  await expectError(await app.chat({ ...chatRun, computerId: shared.id }), 403)
  await expectError(await app.chat({ ...chatRun, grantId: randomUUID() }), 410)
  await expectError(await app.host({ ...chatHostBody, code: otherCode }), 403)
  assert.deepEqual(app.activity, ["chat_grant"])
})

void test("the host must nominate a different, connected desktop owned by the same member", async () => {
  const app = setup()
  app.disconnectDevice(otherSource.id)
  for (const sourceId of [desktop.id, shared.id, colleagueSource.id, elsewhereSource.id, otherSource.id]) {
    await expectError(await app.host({ ...hostBody, chat: { sourceId, grantId } }), 403)
  }
  assert.deepEqual(app.accessedKeys, [])
  assert.deepEqual(app.activity, [])
})

void test("chat dispatch, result and cancellation stay separate from the interactive terminal", async () => {
  const app = setup()
  assert.equal((await app.host(chatHostBody)).status, 200)
  const open = { ...clientBody, action: "open" }
  assert.equal((await app.client(open)).status, 200)

  const run = await app.chat()
  assert.equal(run.headers.get("Cache-Control"), "no-store")
  assert.deepEqual(await run.json(), { state: "running" })
  assert.deepEqual(await (await app.chat()).json(), { state: "running" })
  const offered = await (await app.host(chatHostBody)).json()
  assert.deepEqual(offered, {
    computerId: desktop.id, attached: true, commands: [{ seq: 1, type: "open" }],
    chatJob: { ...chatJob, ...chatGrant, expiresAt: offered.chatJob.expiresAt },
  })
  assert.ok(offered.chatJob.expiresAt > Date.now())

  const chatOutput = "chat fixture result"
  const terminalOutput = { seq: 1, data: "interactive fixture output" }
  const result = { id: chatJob.id, output: chatOutput, truncated: true, exitCode: 7 }
  const completed = await (await app.host({ code, ack: 1, output: terminalOutput, chat: { ...chatGrant, result } })).json()
  assert.deepEqual(completed, { computerId: desktop.id, attached: true, commands: [], chatJob: null })
  await expectError(await app.chat(chatPoll, "other-source-runner"), 403)
  assert.deepEqual(await (await app.chat(chatPoll)).json(), { state: "done", output: chatOutput, truncated: true, exitCode: 7 })
  assert.deepEqual(await (await app.client()).json(), { attached: true, output: [terminalOutput] })

  const nextId = randomUUID()
  const cancelNext = { ...chatCancel, id: nextId }
  assert.equal((await app.chat({ ...chatRun, id: nextId })).status, 200)
  assert.deepEqual(await (await app.chat(cancelNext)).json(), { state: "cancelled" })
  assert.deepEqual(await (await app.chat(cancelNext)).json(), { state: "cancelled" })
  assert.equal((await (await app.host(chatHostBody)).json()).chatJob, null)
  assert.deepEqual(app.activity, ["chat_grant", "open", "chat_run", "chat_run", "chat_cancel"])
})

void test("revoked, stopped or expired native chat grants cannot be discovered, used, or polled", async () => {
  for (const end of ["revoke", "stop", "expire"] as const) {
    const app = setup()
    assert.equal((await app.host(chatHostBody)).status, 200)
    assert.equal((await app.chat()).status, 200)
    if (end === "revoke") assert.equal((await app.host()).status, 200)
    if (end === "stop") assert.equal((await app.host({ ...hostBody, stop: true })).status, 200)
    if (end === "expire") for (const state of app.states.values()) state.expiresAt = 0
    assert.deepEqual(await (await app.chatList()).json(), { computers: [] })
    for (const action of [chatRun, chatPoll, chatCancel]) await expectError(await app.chat(action), 410)
    if (end === "revoke") {
      assert.equal((await app.client()).status, 200)
      await expectError(await app.host(chatHostBody), 410)
      assert.deepEqual(app.activity, ["chat_grant", "chat_run", "chat_revoke"])
    }
  }
})

void test("source and target standing are rechecked before any job exchange", async () => {
  for (const disconnected of [source.id, desktop.id]) {
    const app = setup()
    assert.equal((await app.host(chatHostBody)).status, 200)
    assert.equal((await app.chat()).status, 200)
    app.disconnectDevice(disconnected)
    app.accessedKeys.length = 0
    if (disconnected === source.id) await expectError(await app.chatList(), 403)
    else assert.deepEqual(await (await app.chatList()).json(), { computers: [] })
    app.accessedKeys.length = 0
    for (const action of [chatRun, chatPoll, chatCancel]) await expectError(await app.chat(action), 403)
    await expectError(await app.host(chatHostBody), 403)
    assert.deepEqual(app.accessedKeys, [])
  }
})

void test("terminal endpoints are absent from the OpenAPI tool discovery document", async () => {
  const { app } = setup()
  const document = await generateSpecs(app)
  assert.equal(document.paths?.[path]?.get, undefined)
  assert.equal(document.paths?.[`${path}/host`]?.post, undefined)
  assert.equal(document.paths?.[`${path}/client`]?.post, undefined)
  assert.equal(document.paths?.[`${path}/chat`]?.get, undefined)
  assert.equal(document.paths?.[`${path}/chat`]?.post, undefined)
})

void test("native terminal chat has runner-attributed Den audit declarations without request parameters", () => {
  for (const method of ["GET", "POST"]) {
    const route = findAuditRouteDeclaration(method, `${path}/chat`)
    assert.equal(route?.attribution, "handler")
    assert.equal(route?.resource.type, "remote_device")
    assert.equal(route?.resource.idParam, null)
  }
})
