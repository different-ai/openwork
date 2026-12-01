import assert from "node:assert/strict"
import { test } from "node:test"
import type { PluginContext, RpcDefinition, RpcHandler } from "../opencode.ts"
import { GRAPH_RPC } from "./contract.ts"
import { registerOrgGraph } from "./server.ts"
import { API, fakeOrg, orgBody } from "./test-org.ts"

interface Harness {
  readonly ctx: PluginContext
  readonly registered: { definition: RpcDefinition; handlers: Readonly<Record<string, RpcHandler>> }[]
  disposed: number
  signedIn: boolean
  token: string
}

function harness(options: { readonly rpc?: "missing" | "failing" } = {}): Harness {
  const state: Harness = {
    registered: [],
    disposed: 0,
    signedIn: true,
    token: "den_session_token_1",
    ctx: {
      integration: {
        connection: {
          active: async () => (state.signedIn ? { id: "con_1" } : undefined),
          resolve: async () => ({ type: "oauth", access: state.token, refresh: "", expires: 0, metadata: { apiBaseUrl: API, orgId: "org_acme" } }),
        },
      },
      ...(options.rpc === "missing"
        ? {}
        : {
            rpc: {
              register: async (definition: RpcDefinition, handlers: Readonly<Record<string, RpcHandler>>) => {
                if (options.rpc === "failing") throw new Error("rpc unavailable")
                state.registered.push({ definition, handlers })
                return { dispose: async () => void state.disposed++ }
              },
            },
          }),
    } as unknown as PluginContext,
  }
  return state
}

async function start(host: Harness, den = fakeOrg(), clock = { now: 1_000 }) {
  const dispose = await registerOrgGraph(host.ctx, { fetch: den.fetch, apiBaseUrl: () => API, now: () => clock.now })
  const handlers = host.registered[0]?.handlers
  const call = async (method: "status" | "snapshot") => {
    const handler = handlers?.[method]
    assert.ok(handler)
    return (await handler({})) as { status: string; snapshot?: { org: { name: string } }; partial?: string[]; message?: string }
  }
  return { dispose, call, den, clock }
}

test("an OpenCode without plugin calls is left alone", async () => {
  const dispose = await registerOrgGraph(harness({ rpc: "missing" }).ctx, { fetch: fakeOrg().fetch, apiBaseUrl: () => API, now: () => 0 })
  await dispose()

  const failing = harness({ rpc: "failing" })
  const quiet = await registerOrgGraph(failing.ctx, { fetch: fakeOrg().fetch, apiBaseUrl: () => API, now: () => 0 })
  await quiet()
  assert.equal(failing.registered.length, 0)
})

test("the map is published under one contract and removed on shutdown", async () => {
  const host = harness()
  const { dispose } = await start(host)
  assert.equal(host.registered.length, 1)
  assert.equal(host.registered[0]?.definition, GRAPH_RPC)
  assert.deepEqual(Object.keys(host.registered[0]?.handlers ?? {}).sort(), ["snapshot", "status"])
  await dispose()
  assert.equal(host.disposed, 1)
})

test("signed out: nothing is requested and nothing is shown", async () => {
  const host = harness()
  host.signedIn = false
  const { call, den } = await start(host)
  assert.deepEqual(await call("status"), { status: "signed_out" })
  assert.deepEqual(await call("snapshot"), { status: "signed_out" })
  assert.deepEqual(den.calls, [])
})

test("turned off: only the organization is read and no map data is returned", async () => {
  const host = harness()
  const { call, den } = await start(host, fakeOrg(orgBody({ enabled: false })))
  assert.deepEqual(await call("snapshot"), { status: "off" })
  assert.deepEqual(await call("status"), { status: "off" })
  assert.deepEqual(den.calls, ["GET /v1/org"])
})

test("turned on: the snapshot is returned and the answer is remembered for a minute", async () => {
  const host = harness()
  const { call, den, clock } = await start(host)
  assert.deepEqual(await call("status"), { status: "ready" })
  assert.deepEqual(await call("status"), { status: "ready" })
  assert.deepEqual(den.calls, ["GET /v1/org"])

  clock.now += 61_000
  den.org = orgBody({ enabled: false })
  assert.deepEqual(await call("status"), { status: "off" })

  den.org = orgBody()
  const loaded = await call("snapshot")
  assert.equal(loaded.status, "ready")
  assert.equal(loaded.snapshot?.org.name, "Acme Corp")
  assert.deepEqual(loaded.partial, [])
  assert.deepEqual(await call("status"), { status: "ready" })
})

test("opening the map is reported as a use once per account, and never while it is off", async () => {
  const host = harness()
  const { call, den } = await start(host)
  await call("status")
  assert.deepEqual(den.bodies, [])
  await call("snapshot")
  await call("snapshot")
  const reports = () => den.calls.filter((entry) => entry === "POST /v1/org/feature-usage").length
  assert.equal(reports(), 1)
  assert.deepEqual(den.bodies, [JSON.stringify({ features: ["orgGraph"] })])
  assert.ok(den.calls.every((entry) => entry.startsWith("GET ") || entry === "POST /v1/org/feature-usage"))

  host.token = "den_session_token_2"
  await call("snapshot")
  assert.equal(reports(), 2)

  const off = harness()
  const quiet = await start(off, fakeOrg(orgBody({ enabled: false })))
  await quiet.call("snapshot")
  assert.deepEqual(quiet.den.bodies, [])
})

test("another account never reuses the previous account's answer", async () => {
  const host = harness()
  const { call, den } = await start(host)
  assert.deepEqual(await call("status"), { status: "ready" })
  host.token = "den_session_token_2"
  den.org = orgBody({ enabled: false })
  assert.deepEqual(await call("status"), { status: "off" })
})

test("an expired sign-in reads as signed out, any other failure as a plain error", async () => {
  const expired = harness()
  const first = await start(expired)
  first.den.overrides = { "/v1/org": 401 }
  assert.deepEqual(await first.call("status"), { status: "signed_out" })
  assert.deepEqual(await first.call("snapshot"), { status: "signed_out" })

  const broken = harness()
  const second = await start(broken)
  second.den.overrides = { "/v1/org": 500 }
  assert.deepEqual(await second.call("status"), { status: "error" })
  const failed = await second.call("snapshot")
  assert.equal(failed.status, "error")
  assert.equal(failed.message, "OpenWork could not load your organization. Try again in a moment.")
  assert.equal(JSON.stringify(failed).includes("forced"), false)
})

test("a part that fails is reported beside the rest of the map", async () => {
  const host = harness()
  const { call, den } = await start(host)
  den.overrides = { "/v1/org/computers?page=1&instancePage=1": 500 }
  const loaded = await call("snapshot")
  assert.equal(loaded.status, "ready")
  assert.deepEqual(loaded.partial, ["computers"])
})
