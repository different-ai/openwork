import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { release, tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import cliPackage from "../package.json" with { type: "json" }
import { ApiError } from "../src/api.ts"
import type { Session } from "../src/config.ts"
import { processIo, type Io } from "../src/io.ts"
import { registerComputerHost, registerTerminalHost } from "../src/terminal/register.ts"

const ORG = "org_test"
const COMPUTER = "device_test"
const SESSION: Session = {
  baseUrl: "https://den.test/api/den/", auth: { kind: "token", value: "member-test-token" },
  orgId: null, requestedOrg: null, source: "profile", profile: "default",
}
const ORG_CONTEXT = { organization: { id: ORG }, features: { computers: true, computerTerminals: true, windowsLocalSandbox: true } }
const HOST_BODY = { code: "a".repeat(32), ack: 0, output: { seq: 1, data: "test shell output" } }
const HOST_REPLY = { computerId: COMPUTER, commands: [], attached: false }
const PRESENCE = { device: { id: COMPUTER }, reportAfterSeconds: 300 }

function testIo(t: TestContext) {
  const configDir = mkdtempSync(join(tmpdir(), "openwork-terminal-"))
  t.after(() => rmSync(configDir, { recursive: true, force: true }))
  return { configDir, io: { ...processIo(), env: { OPENWORK_CONFIG_DIR: configDir } } satisfies Io }
}

type RequestLog = { method: string; url: URL; headers: Headers; body: unknown; signal: AbortSignal | null | undefined }

function mockDen(t: TestContext, reply?: (call: RequestLog) => Response | Promise<Response> | undefined) {
  const { io, configDir } = testIo(t)
  const calls: RequestLog[] = []
  let tokenNumber = 0
  io.fetch = async (input, init) => {
    const call: RequestLog = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      signal: init?.signal,
    }
    calls.push(call)
    const response = await reply?.(call)
    if (response) return response
    switch (call.url.pathname) {
      case "/api/den/v1/org": return Response.json(ORG_CONTEXT)
      case "/api/den/v1/session-runners/token": return Response.json({ token: `runner-${++tokenNumber}`, expiresAt: Date.now() + 600_000 })
      case "/api/den/v1/remote-devices/this-computer": return Response.json(PRESENCE)
      case "/api/den/v1/computer-terminals/host": return Response.json(HOST_REPLY)
      default: throw new Error("Unexpected terminal request")
    }
  }
  return { io, calls, configDir }
}

function httpStatus(status: number) {
  return (error: unknown) => error instanceof ApiError && error.status === status
}

function desktop(suffix: string, label: string) {
  return { id: `rdv_${suffix.repeat(26)}`, label, kind: "desktop", provider: "openwork_desktop", access: "mine", disconnectedAt: null }
}

test("a chat target registers sandbox commands, rechecks the rollout, and never starts a native shell", async t => {
  let enabled = true
  const source = desktop("1", "My Mac")
  const { io, calls } = mockDen(t, call => {
    if (call.url.pathname.endsWith("/remote-devices")) return Response.json({ devices: [source] })
    if (call.url.pathname.endsWith("/org") && !enabled) return Response.json({ ...ORG_CONTEXT, features: { computers: true } })
    if (call.url.pathname.endsWith("/desktop-config")) return Response.json({})
  })
  const host = await registerComputerHost(io, SESSION, "Studio", "target", { from: "My Mac", confirm: async () => true })
  assert.equal(host.sourceId, source.id)
  const signal = new AbortController().signal
  assert.equal((await host.refresh(signal)).token, "runner-1")
  assert.deepEqual(await host.verify(signal), {})
  assert.deepEqual(calls.find(call => call.method === "POST")?.body, {
    runnerId: readFileSync(join(io.env.OPENWORK_CONFIG_DIR!, "terminal-install-id"), "utf8").trim(),
    protocolVersion: 1, supportedExecutionTargets: ["desktop"], capabilities: ["computer_shell_v1"],
    appVersion: cliPackage.version, platform: process.platform, concurrency: 1,
  })
  enabled = false
  await assert.rejects(host.verify(signal), { code: "target_disabled" })
  assert.ok(!calls.some(call => call.url.pathname.includes("computer-terminals")))
})

test("ambiguous or declined desktop authorization never enrolls a chat target", async t => {
  const devices = [desktop("1", "Laptop"), desktop("2", "Laptop")]
  const { io, calls } = mockDen(t, call => call.url.pathname.endsWith("/remote-devices") ? Response.json({ devices }) : undefined)
  await assert.rejects(registerComputerHost(io, SESSION, "Studio", "target", { from: "Laptop", confirm: async () => assert.fail() }), /exact name/)
  await assert.rejects(registerComputerHost(io, SESSION, "Studio", "target", { from: devices[0]!.id, confirm: async () => false }), /not started/)
  assert.ok(calls.every(call => call.method === "GET"))
})

test("native chat registration resolves exact IDs but refuses ambiguous, shared, disconnected and invalid sources", async t => {
  const source = desktop("1", "Laptop")
  const other = desktop("2", "Laptop")
  const shared = { ...desktop("3", "Shared"), access: "shared" }
  const invalidLabel = desktop("7", "Bad\u001bLabel")
  const devices = [
    source, other, shared, desktop("4", shared.id),
    { ...desktop("5", "VM"), kind: "vm" },
    { ...desktop("6", "Disconnected"), disconnectedAt: "2026-01-01T00:00:00.000Z" },
    invalidLabel, desktop("8", "Invalid ID"),
  ]
  const { io, calls, configDir } = mockDen(t, call => call.url.pathname.endsWith("/remote-devices") ? Response.json({ devices }) : undefined)
  for (const from of ["Laptop", "Shared", shared.id, "VM", "Disconnected", invalidLabel.id, "Invalid ID", "Unknown"]) {
    await assert.rejects(registerTerminalHost(io, SESSION, "Studio", { from, confirm: async () => assert.fail() }), { code: "unknown_source" })
  }
  assert.ok(calls.every(call => call.method === "GET"))
  assert.deepEqual(readdirSync(configDir), [])
  const host = await registerTerminalHost(io, SESSION, "Studio", {
    from: source.id,
    confirm: async (name, id) => {
      assert.equal(name, source.label)
      assert.equal(id, source.id)
      return true
    },
  })
  assert.equal(host.sourceId, source.id)
  assert.deepEqual(calls.find(call => call.url.pathname.endsWith("/token"))?.body,
    { runnerId: readFileSync(join(configDir, "terminal-install-id"), "utf8").trim(), protocolVersion: 1, supportedExecutionTargets: ["desktop"],
      capabilities: [], appVersion: cliPackage.version, platform: process.platform, concurrency: 1 })
  const signal = new AbortController().signal
  const chat = { sourceId: source.id, grantId: "01234567-89ab-4def-8abc-0123456789ab" }
  await assert.rejects(host.request({ ...HOST_BODY, chat: { ...chat, sourceId: other.id } }, signal), httpStatus(403))
  assert.ok(!calls.some(call => call.url.pathname.endsWith("/host")))
  await host.request({ ...HOST_BODY, chat }, signal)
  assert.deepEqual(calls.at(-1)?.body, { ...HOST_BODY, chat })
})

test("native chat registration refuses the hosting computer as the source", async t => {
  const thisComputer = desktop("1", "Studio")
  const { io, calls } = mockDen(t, call => {
    if (call.url.pathname.endsWith("/remote-devices")) return Response.json({ devices: [thisComputer] })
    if (call.url.pathname.endsWith("/this-computer")) return Response.json({ ...PRESENCE, device: { id: thisComputer.id } })
  })
  await assert.rejects(registerTerminalHost(io, SESSION, "Studio", { from: "Studio", confirm: async () => true }), { code: "invalid_source" })
  assert.ok(!calls.some(call => call.url.pathname.endsWith("/host")))
})

test("checks scoped features, registers the same installation for runner auth and presence, and sends the code only to the host route", async t => {
  const { io, calls, configDir } = mockDen(t)
  const { request, sourceId } = await registerTerminalHost(io, SESSION, "  Workshop  ")
  assert.equal(sourceId, undefined)
  await assert.rejects(request({ ...HOST_BODY, chat: { sourceId: desktop("1", "Laptop").id } }, new AbortController().signal), httpStatus(403))
  assert.deepEqual(await request(HOST_BODY, new AbortController().signal), HOST_REPLY)

  assert.deepEqual(calls.map(call => [call.method, call.url.pathname, call.url.search]), [
    ["GET", "/api/den/v1/org", "?view=settings"],
    ["POST", "/api/den/v1/session-runners/token", ""],
    ["PUT", "/api/den/v1/remote-devices/this-computer", ""],
    ["POST", "/api/den/v1/computer-terminals/host", ""],
  ])
  const [features, mint, report, host] = calls
  assert(features && mint && report && host)
  assert.equal(features.headers.get("authorization"), "Bearer member-test-token")
  assert.equal(features.headers.get("x-openwork-org-id"), null)
  for (const call of [mint, report]) {
    assert.equal(call.headers.get("authorization"), "Bearer member-test-token")
    assert.equal(call.headers.get("x-openwork-org-id"), ORG)
  }
  const path = join(configDir, "terminal-install-id")
  const id = readFileSync(path, "utf8").trim()
  assert.deepEqual(readdirSync(configDir), ["terminal-install-id"])
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600)
  const metadata = { appVersion: cliPackage.version, platform: process.platform }
  assert.deepEqual(mint.body, {
    ...metadata, runnerId: id, protocolVersion: 1, supportedExecutionTargets: ["desktop"], capabilities: [], concurrency: 1,
  })
  assert.deepEqual(report.body, { ...metadata, installId: id, label: "Workshop", osVersion: release(), arch: process.arch })
  assert.equal(host.headers.get("authorization"), "Bearer runner-1")
  assert.equal(host.headers.get("x-openwork-org-id"), null)
  assert.deepEqual(host.body, HOST_BODY)

  await registerTerminalHost(io, SESSION, "Renamed workshop")
  assert.deepEqual(calls[5]?.body, mint.body)
})

test("requires both member flags and the requested organization before writing anything", async t => {
  for (const flag of ["computers", "computerTerminals"] as const) {
    const { io, calls, configDir } = mockDen(t, () => Response.json({
      ...ORG_CONTEXT, features: { ...ORG_CONTEXT.features, [flag]: false },
    }))
    await assert.rejects(registerTerminalHost(io, SESSION, "Workshop"), httpStatus(404))
    assert.deepEqual(calls.map(call => call.method), ["GET"])
    assert.deepEqual(readdirSync(configDir), [])
  }
  const { io, calls } = mockDen(t)
  await assert.rejects(registerTerminalHost(io, { ...SESSION, orgId: "org_other" }, "Workshop"), httpStatus(200))
  assert.deepEqual(calls.map(call => call.method), ["GET"])
})

test("refreshes presence, renews proactively in the original organization, and skips both for a stop", async t => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const { io, calls } = mockDen(t)
  const { request } = await registerTerminalHost(io, SESSION, "Workshop")
  const signal = new AbortController().signal
  calls.length = 0

  now += 300_000
  await request(HOST_BODY, signal)
  assert.deepEqual(calls.map(call => call.method), ["PUT", "POST"])
  assert.equal(calls[1]?.headers.get("authorization"), "Bearer runner-1")

  calls.length = 0
  now += 240_000
  await request(HOST_BODY, signal)
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "POST"])
  assert.deepEqual(calls.slice(0, 2).map(call => call.headers.get("x-openwork-org-id")), [ORG, ORG])
  assert.equal(calls[2]?.headers.get("authorization"), "Bearer runner-2")

  calls.length = 0
  now += 540_000
  await request({ ...HOST_BODY, stop: true }, signal)
  assert.deepEqual(calls.map(call => call.url.pathname), ["/api/den/v1/computer-terminals/host"])
})

test("refuses to re-register after the terminal flag is disabled", async t => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  let terminalEnabled = true
  const { io, calls } = mockDen(t, call => call.url.pathname.endsWith("/org") ? Response.json({
    ...ORG_CONTEXT, features: { ...ORG_CONTEXT.features, computerTerminals: terminalEnabled },
  }) : undefined)
  const { request } = await registerTerminalHost(io, SESSION, "Workshop")

  calls.length = 0
  terminalEnabled = false
  now += 540_000
  await assert.rejects(request(HOST_BODY, new AbortController().signal), httpStatus(404))
  assert.deepEqual(calls.map(call => call.method), ["GET"])
})

test("rejects insecure URLs, URL credentials, and API keys before fetching", async t => {
  const { io, calls } = mockDen(t)
  for (const baseUrl of ["http://den.test", "ftp://127.0.0.1", "https://someone:private@den.test", "https://den.test/?key=private", "https://den.test/#private"]) {
    await assert.rejects(registerTerminalHost(io, { ...SESSION, baseUrl }, "Workshop"), { code: "invalid_api_url" })
  }
  await assert.rejects(registerTerminalHost(io, { ...SESSION, auth: { kind: "apiKey", value: "test-key" } }, "Workshop"), { code: "not_signed_in" })
  assert.deepEqual(calls, [])
})

test("does not follow redirects on runner minting or a host exchange", async t => {
  const { io } = testIo(t)
  const paths: Array<string | undefined> = []
  let redirectPath = "/v1/session-runners/token"
  const server = createServer((req, res) => {
    req.resume()
    paths.push(req.url)
    if (req.url === redirectPath) {
      res.writeHead(307, { location: "/redirected" }).end()
      return
    }
    const response = req.url === "/v1/org?view=settings" ? ORG_CONTEXT
      : req.url === "/v1/session-runners/token" ? { token: "runner-1", expiresAt: Date.now() + 600_000 }
      : PRESENCE
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(response))
  })
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert(address && typeof address === "object")
  const session = { ...SESSION, baseUrl: `http://127.0.0.1:${address.port}` }

  await assert.rejects(registerTerminalHost(io, session, "Workshop"), httpStatus(307))
  assert.deepEqual(paths, ["/v1/org?view=settings", redirectPath])
  redirectPath = "/v1/computer-terminals/host"
  const { request } = await registerTerminalHost(io, session, "Workshop")
  await assert.rejects(request(HOST_BODY, new AbortController().signal), httpStatus(307))
  assert.equal(paths.at(-1), redirectPath)
  assert(!paths.includes("/redirected"))
})

test("keeps HTTP status without surfacing the response body and fails closed on malformed JSON", async t => {
  let status = 403
  const { io } = mockDen(t, call => call.url.pathname.endsWith("/host") ? new Response("private test payload", { status }) : undefined)
  const { request } = await registerTerminalHost(io, SESSION, "Workshop")
  for (const responseStatus of [403, 200]) {
    status = responseStatus
    await assert.rejects(request(HOST_BODY, new AbortController().signal), (error: unknown) => {
      assert(error instanceof ApiError)
      assert.equal(error.status, status)
      assert.doesNotMatch(`${error.message} ${JSON.stringify(error.details)}`, /private test payload/)
      return true
    })
  }
})

test("cancels an in-flight host exchange when the host aborts", async t => {
  let resolveStarted!: (signal: AbortSignal) => void
  const started = new Promise<AbortSignal>(resolve => { resolveStarted = resolve })
  const { io } = mockDen(t, call => {
    if (!call.url.pathname.endsWith("/host")) return
    assert(call.signal)
    const signal = call.signal
    resolveStarted(signal)
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  })
  const { request } = await registerTerminalHost(io, SESSION, "Workshop")
  const controller = new AbortController()
  const finished = assert.rejects(request(HOST_BODY, controller.signal), { name: "AbortError" })
  const signal = await started
  controller.abort()
  await finished
  assert.equal(signal.aborted, true)
})
