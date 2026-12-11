import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test, type TestContext } from "node:test"
import { WORKBOT_DIFFERENTLY_SCOPES, type WorkbotDifferentlyRunnerConnection } from "@openwork/types/den/workbot-differently"
import { loadConfig, type DifferentlyComputerConfig } from "../src/config.js"
import { differentlyConnections } from "../src/differently-connections.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { Store } from "../src/store.js"
import { differentlyPolicy, routeWorkbotComputers } from "../src/workbot-computers.js"

const base = {
  HEADLESS_API_TOKEN: "a".repeat(32),
  HEADLESS_MODEL_PROTOCOL: "openai",
  HEADLESS_MODEL_BASE_URL: "https://models.example",
  HEADLESS_MODEL: "example",
}
const den = { denApiUrl: "https://den.example", callbackToken: "b".repeat(32) }
const lifecycle = { idlePauseMs: 120_000, keepDays: 21 }
const first: WorkbotDifferentlyRunnerConnection = {
  url: "https://differently.example", projectId: "prj_example", template: "workbot", apiKey: "fake-key", portMode: "native",
}
const second: WorkbotDifferentlyRunnerConnection = {
  url: "https://other.example", projectId: "prj_other", template: "desktop", apiKey: "fake-other-key", portMode: "gateway",
}
const backend = (organizationId: string, { url, projectId }: WorkbotDifferentlyRunnerConnection) =>
  "differently:" + createHash("sha256").update(JSON.stringify([organizationId, url, projectId])).digest("hex")

function fakeComputer(image: string, hooks: {
  has?(id: string): boolean
  run?(id: string): Promise<void>
  delete?(id: string): void
} = {}) {
  return {
    prompt: image, tools: [], toolNames: new Set<string>(), image, desktopTools: [],
    has: async (id: string) => hooks.has?.(id) ?? false,
    known: () => false, prewarm: () => {}, release: () => {},
    delete: async (id: string) => { hooks.delete?.(id) },
    pauseIdle: async () => {},
    run: async (id: string) => { await hooks.run?.(id); return { output: image } },
    pickUp: async () => null,
    previewSavedFile: async () => {},
    desktopRun: async () => ({ output: image }),
    desktopViewer: async () => ({ state: "paused" as const }),
    desktopAction: async () => ({ ok: true }),
    browserDemonstration: async () => { throw new Error("Unused in this test") },
  }
}

function setup(t: TestContext, options: { legacy?: boolean; enforceAllocation?: boolean } = {}) {
  const store = new Store(nodeSqlite(":memory:"))
  t.after(() => store.close())
  const runLegacy: string[] = []
  const legacy = options.legacy === false ? undefined : fakeComputer("legacy", {
    has: id => id === "hs_wb_existing_legacy",
    run: async id => { runLegacy.push(id) },
  })
  const defaults = fakeComputer("defaults")
  const answers = new Map<string, () => Response | Promise<Response>>()
  const projects = new Map<string, string>()
  const lookups: string[] = []
  const verified: string[] = []
  const builds: { config: DifferentlyComputerConfig; policy: ReturnType<typeof differentlyPolicy> }[] = []
  const sandboxes = new Set<string>()
  const deleted: string[] = []
  let now = 0
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const auth = new Headers(init?.headers).get("Authorization")
    assert.equal(init?.redirect, "error")
    assert.ok(init.signal)
    if (url.origin === den.denApiUrl) {
      const prefix = "/v1/headless/workbot-differently/"
      assert.ok(url.pathname.startsWith(prefix))
      assert.equal(auth, `Bearer ${den.callbackToken}`)
      const organizationId = url.pathname.slice(prefix.length)
      lookups.push(organizationId)
      return answers.get(organizationId)?.() ?? Response.json({ enabled: true })
    }
    assert.equal(url.pathname, "/v1/me")
    const check = `${url.origin} ${auth}`
    verified.push(check)
    const projectId = projects.get(check)
    return Response.json({ projectId, scopes: WORKBOT_DIFFERENTLY_SCOPES })
  }
  const save = (organizationId: string, connection: WorkbotDifferentlyRunnerConnection, enabled = true, portable = false) => {
    projects.set(`${connection.url} Bearer ${connection.apiKey}`, connection.projectId)
    answers.set(organizationId, () => Response.json({ enabled, portable, connection }))
  }
  const registry = () => differentlyConnections({
    den, lifecycle, fetch: send, now: () => now,
    create(config, policy) {
      builds.push({ config, policy })
      const image = `${config.projectId}:${config.template}`
      return {
        verifyTemplate: async () => {},
        computer: fakeComputer(image, {
          run: async id => {
            const sandbox = `${policy.backend}:${id}`
            if (!options.enforceAllocation || sandboxes.has(sandbox)) return
            await policy.allowCreate()
            sandboxes.add(sandbox)
          },
          delete: id => {
            const sandbox = `${policy.backend}:${id}`
            if (sandboxes.delete(sandbox)) deleted.push(id)
          },
        }),
      }
    },
  })
  const connections = registry()
  const session = (label: string, organizationId?: string, config?: Pick<Parameters<Store["putSession"]>[1], "profile" | "owner">) => {
    const id = `hs_wb_${label}`
    store.putSession(id, { computer: true, owner: "wb:example", differentlyOrganizationId: organizationId, ...config })
    return id
  }
  const route = (registry = connections) => routeWorkbotComputers({ store, legacy, connections: registry, defaults })
  const run = async (computer: ReturnType<typeof route>, id: string) => (await computer.run(id, "bash", {})).output
  return {
    store, legacy, defaults, answers, lookups, verified, builds, deleted, sandboxes, runLegacy,
    save, registry, connections, route, session, run, advance: (ms: number) => { now += ms },
  }
}

test("Den callback settings alone are enough for per-organization connections, and the grant key stays required with them", () => {
  const withoutDen = loadConfig(base)
  assert.equal(withoutDen.denCallback, undefined)
  assert.equal(withoutDen.differently, undefined)
  assert.equal(withoutDen.selfResume, undefined)
  assert.deepEqual(withoutDen.computerLifecycle, { idlePauseMs: 300_000, keepDays: 14 })
  const callback = { HEADLESS_DEN_API_URL: `${den.denApiUrl}/`, HEADLESS_DEN_CALLBACK_TOKEN: den.callbackToken }
  const withDen = loadConfig({
    ...base, ...callback, HEADLESS_GRANT_KEY: "g".repeat(32),
    HEADLESS_COMPUTER_PAUSE_SECONDS: "120", HEADLESS_COMPUTER_KEEP_DAYS: "21",
  })
  assert.deepEqual(withDen.denCallback, den)
  assert.deepEqual(withDen.computerLifecycle, lifecycle)
  assert.equal(withDen.differently, undefined)
  assert.equal(withDen.selfResume?.denApiUrl, den.denApiUrl)
  assert.equal(withDen.computer, undefined)
  assert.throws(() => loadConfig({ ...base, ...callback }), /HEADLESS_GRANT_KEY/)
})

test("organizations use their own backend while absent connections stay unbound", async t => {
  const world = setup(t)
  world.save("org_example", first)
  world.save("org_other", second)
  const a = world.session("first", "org_example")
  const b = world.session("second", "org_other")
  const c = world.session("absent", "org_absent")
  const d = world.session("without_org")
  const old = world.session("existing_legacy", "org_example")
  const agentChat = world.session("agent_chat", "org_agent", { profile: "agent_chat", owner: "wb:example" })
  const otherOwner = world.session("other_owner", "org_unrelated", { owner: "example" })
  const computer = world.route()
  assert.equal(computer.image, "legacy")
  assert.deepEqual(world.lookups, [])
  assert.equal(await world.run(computer, a), "prj_example:workbot")
  assert.equal(await world.run(computer, b), "prj_other:desktop")
  assert.equal(await world.run(computer, c), "legacy")
  assert.equal(await world.run(computer, d), "legacy")
  assert.equal(await world.run(computer, old), "legacy")
  assert.equal(await world.run(computer, agentChat), "legacy")
  assert.equal(await world.run(computer, otherOwner), "legacy")
  assert.deepEqual(world.lookups, ["org_example", "org_other", "org_absent"])
  assert.deepEqual([a, b, c, d, old].map(id => world.store.workbotComputerBinding(id)), [backend("org_example", first), backend("org_other", second), null, null, "legacy"])
  assert.deepEqual(world.builds.map(({ config }) => [config.organizationId, config.gateway, config.idlePauseMs, config.keepDays, config.seed]), [
    ["org_example", false, 120_000, 21, undefined], ["org_other", true, 120_000, 21, undefined],
  ])
})

test("concurrent conversations share an organization lookup and positive and negative answers expire after thirty seconds", async t => {
  const world = setup(t)
  const gate = Promise.withResolvers<void>()
  world.save("org_example", first)
  const answer = world.answers.get("org_example")
  assert.ok(answer)
  world.answers.set("org_example", async () => { await gate.promise; return answer() })
  const computer = world.route()
  const a = world.session("first", "org_example")
  const b = world.session("second", "org_example")
  const c = world.session("absent", "org_absent")
  const pending = Promise.all([world.run(computer, a), world.run(computer, b), world.run(computer, c)])
  assert.deepEqual(world.lookups, ["org_example", "org_absent"])
  gate.resolve()
  assert.deepEqual(await pending, ["prj_example:workbot", "prj_example:workbot", "legacy"])
  assert.equal(world.verified.length, 1)
  world.advance(29_999)
  await world.run(computer, a)
  await world.run(computer, c)
  assert.deepEqual(world.lookups, ["org_example", "org_absent"])
  world.advance(1)
  await world.run(computer, a)
  await world.run(computer, c)
  assert.deepEqual(world.lookups, ["org_example", "org_absent", "org_example", "org_absent"])
  assert.equal(world.builds.length, 1)
  assert.equal(world.verified.length, 1)
})

test("rotating the key or template rebuilds and verifies a connection without changing its binding", async t => {
  const world = setup(t)
  world.save("org_example", first)
  const id = world.session("bound", "org_example")
  const computer = world.route()
  await world.run(computer, id)
  const original = backend("org_example", first)
  assert.equal(world.store.workbotComputerBinding(id), original)
  const rotated = { ...first, apiKey: "fake-rotated-key" }
  world.save("org_example", rotated)
  world.advance(30_000)
  await world.run(computer, id)
  assert.equal(world.store.workbotComputerBinding(id), original)
  world.save("org_example", { ...rotated, template: "updated" })
  world.advance(30_000)
  assert.equal(await world.run(computer, id), "prj_example:updated")
  assert.equal(world.store.workbotComputerBinding(id), original)
  assert.deepEqual(world.verified, [
    "https://differently.example Bearer fake-key", "https://differently.example Bearer fake-rotated-key", "https://differently.example Bearer fake-rotated-key",
  ])
  assert.equal(world.builds.length, 3)
})

test("changing the address or project never moves an old binding to a different backend or legacy", async t => {
  const world = setup(t)
  world.save("org_example", first)
  world.save("org_other", second)
  const a = world.session("address_change", "org_example")
  const b = world.session("project_change", "org_other")
  const computer = world.route()
  await world.run(computer, a)
  await world.run(computer, b)
  world.save("org_example", { ...first, url: "https://changed.example" })
  world.save("org_other", { ...second, projectId: "prj_changed" })
  world.advance(30_000)
  for (const id of [a, b]) {
    await assert.rejects(world.run(computer, id), { code: "differently_connection" })
    assert.equal(computer.available?.(id), false)
    await assert.rejects(computer.delete(id), { code: "differently_connection" })
  }
  assert.equal(world.verified.length, 2)
  assert.deepEqual(world.runLegacy, [])
  assert.equal(world.store.workbotComputerBinding(a), backend("org_example", first))
  assert.equal(world.store.workbotComputerBinding(b), backend("org_other", second))
})

test("the environment pilot takes precedence without a Den connection lookup for its organization", async t => {
  const world = setup(t)
  world.save("org_example", second)
  world.save("org_other", second)
  const pilotComputer = fakeComputer("pilot")
  const pilot = {
    computer: pilotComputer, organizationId: "org_example", backend: backend("org_example", first),
    enabled: async () => true, verifyProject: async () => {}, verifyTemplate: async () => {},
  }
  const a = world.session("pilot", "org_example")
  const b = world.session("saved", "org_other")
  const computer = routeWorkbotComputers({ store: world.store, legacy: world.legacy, pilot, connections: world.connections })
  assert.equal(computer.prompt, world.legacy?.prompt)
  assert.equal(computer.tools, world.legacy?.tools)
  assert.equal(computer.toolNames, world.legacy?.toolNames)
  assert.equal(computer.image, world.legacy?.image)
  assert.equal(computer.desktopTools, pilotComputer.desktopTools)
  assert.equal(await world.run(computer, a), "pilot")
  assert.equal(await world.run(computer, b), "prj_other:desktop")
  assert.deepEqual(world.lookups, ["org_other"])
  assert.equal(world.store.workbotComputerBinding(a), pilot.backend)
  world.save("org_example", first)
  assert.equal(await world.run(world.route(), a), "prj_example:workbot")
  assert.equal(world.store.workbotComputerBinding(a), pilot.backend)
})

test("old Den, malformed connections, HTTP errors and network errors leave new conversations unbound", async t => {
  const world = setup(t)
  const cases = [
    () => Response.json({ enabled: true }),
    () => Response.json({ enabled: true, portable: true }),
    () => Response.json({ enabled: true, portable: true, connection: { ...first, portMode: "unknown" } }),
    () => Response.json({ enabled: true, portable: true, connection: { ...first, url: "http://differently.example" } }),
    () => Response.json({ enabled: true, portable: true, connection: { ...first, url: "not a URL" } }),
    () => new Response(null, { status: 503 }),
    () => { throw new Error("Den unreachable") },
  ]
  const computer = world.route()
  for (const [index, reply] of cases.entries()) {
    const organizationId = `org_example${index}`
    world.answers.set(organizationId, reply)
    const id = world.session(`example${index}`, organizationId)
    assert.equal(await world.run(computer, id), "legacy")
    assert.equal(await world.run(computer, id), "legacy")
    assert.equal(world.store.workbotComputerBinding(id), null)
  }
  assert.equal(world.lookups.length, cases.length)
  assert.deepEqual(world.builds, [])
})

test("a lookup outage only uses the last successful connection for already bound conversations", async t => {
  const world = setup(t)
  world.save("org_example", first)
  const bound = world.session("bound", "org_example")
  const lost = world.session("lost", "org_unknown")
  const unbound = world.session("unbound", "org_example")
  const computer = world.route()
  await world.run(computer, bound)
  world.store.bindWorkbotComputer(lost, backend("org_unknown", first))
  world.answers.set("org_example", () => { throw new Error("Den unreachable") })
  world.answers.set("org_unknown", () => new Response(null, { status: 503 }))
  world.advance(30_000)
  assert.equal(await world.run(computer, bound), "prj_example:workbot")
  assert.equal(computer.available?.(bound), true)
  assert.equal(await world.run(computer, unbound), "legacy")
  assert.equal(world.store.workbotComputerBinding(unbound), null)
  assert.equal(computer.available?.(lost), true)
  await assert.rejects(world.run(computer, lost), { code: "differently_connection" })
  assert.equal(computer.available?.(lost), true)
  assert.deepEqual(world.lookups, ["org_example", "org_example", "org_unknown"])
  world.answers.delete("org_example")
  world.advance(30_000)
  await assert.rejects(world.run(computer, bound), { code: "differently_connection" })
  assert.equal(computer.available?.(bound), false)
})

test("disabling the feature stops allocation but permits bound computers to reopen and delete after restart", async t => {
  const world = setup(t, { enforceAllocation: true })
  world.save("org_example", first)
  const bound = world.session("bound", "org_example")
  const unallocated = world.session("bound_unallocated", "org_example")
  const disabled = world.session("disabled", "org_example")
  const noConnection = world.session("no_connection", "org_absent")
  const computer = world.route()
  await world.run(computer, bound)
  assert.equal(world.sandboxes.size, 1)
  world.store.bindWorkbotComputer(unallocated, backend("org_example", first))
  world.save("org_example", first, false)
  world.answers.set("org_absent", () => Response.json({ enabled: false, portable: false }))
  await assert.rejects(world.run(computer, unallocated), { code: "differently_disabled" })
  const restarted = world.route(world.registry())
  assert.equal(await world.run(restarted, disabled), "legacy")
  assert.equal(world.store.workbotComputerBinding(disabled), "legacy")
  assert.equal(await world.run(restarted, noConnection), "legacy")
  assert.equal(world.store.workbotComputerBinding(noConnection), null)
  assert.equal(await world.run(restarted, bound), "prj_example:workbot")
  await assert.rejects(world.run(restarted, unallocated), { code: "differently_disabled" })
  await restarted.delete(bound)
  assert.deepEqual(world.deleted, [bound])
  assert.equal(world.sandboxes.size, 0)
})

test("portable and allocation checks stay fresh and scoped to the runtime organization and connection", async t => {
  const world = setup(t)
  world.save("org_example", first, true, true)
  world.save("org_other", second, true, false)
  await world.connections.resolve("org_example")
  await world.connections.resolve("org_other")
  const [a, b] = world.builds
  assert.ok(a && b)
  assert.equal(await a.policy.portable(), true)
  assert.equal(await b.policy.portable(), false)
  world.save("org_example", first, false, true)
  world.save("org_other", second, true, true)
  assert.equal(await a.policy.portable(), false)
  assert.equal(await b.policy.portable(), true)
  await assert.rejects(a.policy.allowCreate(), { code: "differently_disabled" })
  world.save("org_example", { ...first, apiKey: "fake-changed-key" }, true, true)
  assert.equal(await a.policy.portable(), false)
  await assert.rejects(a.policy.allowCreate(), { code: "differently_disabled" })
  world.answers.set("org_other", () => { throw new Error("Den unreachable") })
  await assert.rejects(b.policy.allowCreate(), { code: "differently_disabled" })
})

test("without legacy, available is synchronous and uses defaults while the organization connection loads", async t => {
  const world = setup(t, { legacy: false })
  world.save("org_other", second)
  const a = world.session("saved", "org_other")
  const b = world.session("absent", "org_absent")
  const c = world.session("without_org")
  const d = world.session("bound_legacy", "org_other")
  world.store.bindWorkbotComputer(d, "legacy")
  const computer = world.route()
  assert.equal(computer.image, "defaults")
  assert.equal(computer.prompt, world.defaults.prompt)
  assert.deepEqual([a, b, c, d].map(id => computer.available?.(id)), [true, true, false, false])
  assert.deepEqual(world.lookups, [])
  assert.equal(await world.run(computer, a), "prj_other:desktop")
  await assert.rejects(world.run(computer, b), { code: "differently_connection" })
  assert.deepEqual([a, b, c, d].map(id => computer.available?.(id)), [true, false, false, false])
})

test("without Den callbacks a session with an organization stays on legacy without binding", async t => {
  const world = setup(t)
  const id = world.session("without_callback", "org_example")
  const computer = routeWorkbotComputers({ store: world.store, legacy: world.legacy })
  assert.equal(computer.available?.(id), true)
  assert.equal(await world.run(computer, id), "legacy")
  assert.equal(world.store.workbotComputerBinding(id), null)
  assert.deepEqual(world.lookups, [])
})
