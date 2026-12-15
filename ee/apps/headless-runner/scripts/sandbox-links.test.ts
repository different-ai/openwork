import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test, type TestContext } from "node:test"
import { SANDBOX_LINK_SCOPES, type SandboxRunnerLink, type SandboxRunnerUse } from "@openwork/types/den/sandbox-link"
import { loadConfig, type DifferentlyComputerConfig } from "../src/config.js"
import { nodeSqlite } from "../src/node-sqlite.js"
import { differentlyPolicy, sandboxLinks, sessionSandboxScope } from "../src/sandbox-links.js"
import { routeSessionComputers } from "../src/session-computers.js"
import { Store } from "../src/store.js"

const base = {
  HEADLESS_API_TOKEN: "a".repeat(32),
  HEADLESS_MODEL_PROTOCOL: "openai",
  HEADLESS_MODEL_BASE_URL: "https://models.example",
  HEADLESS_MODEL: "example",
}
const den = { denApiUrl: "https://den.example", callbackToken: "b".repeat(32) }
const lifecycle = { idlePauseMs: 120_000, keepDays: 21 }
const workbot = "workbot_computer"
const agent = "agent_computer"
const lookupKey = (organizationId: string, use: SandboxRunnerUse = workbot) => `${organizationId}/${use}`
const decision = (use: SandboxRunnerUse, options: { link?: unknown; enabled?: boolean; portable?: boolean } = {}) => {
  const { link, enabled = Boolean(link), portable = false } = options
  return Response.json({
    use, backend: link && enabled ? "differently" : "builtin", enabled, portable,
    source: link ? "organization" : "none", reason: link ? enabled ? null : "feature_off" : "not_configured", link,
  })
}
const first: SandboxRunnerLink = {
  url: "https://differently.example", projectId: "prj_example", template: "workbot", apiKey: "fake-key", portMode: "native",
}
const second: SandboxRunnerLink = {
  url: "https://other.example", projectId: "prj_other", template: "desktop", apiKey: "fake-other-key", portMode: "gateway",
}
const backend = (organizationId: string, { url, projectId }: SandboxRunnerLink) =>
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
  const legacyAnswers = new Map<string, () => Response>()
  const projects = new Map<string, string>()
  const lookups: string[] = []
  const legacyLookups: string[] = []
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
      assert.equal(auth, `Bearer ${den.callbackToken}`)
      assert.equal(init?.method ?? "GET", "GET")
      const legacyPrefix = "/v1/headless/workbot-differently/"
      if (url.pathname.startsWith(legacyPrefix)) {
        assert.equal(url.search, "")
        const organizationId = url.pathname.slice(legacyPrefix.length)
        legacyLookups.push(organizationId)
        return legacyAnswers.get(organizationId)?.() ?? new Response(null, { status: 404 })
      }
      const prefix = "/v1/headless/sandbox-link/"
      assert.ok(url.pathname.startsWith(prefix))
      const use = url.searchParams.get("use")
      assert.ok(use === workbot || use === agent)
      assert.equal(url.search, `?use=${use}`)
      const key = lookupKey(url.pathname.slice(prefix.length), use)
      lookups.push(key)
      return answers.get(key)?.() ?? decision(use)
    }
    assert.equal(url.pathname, "/v1/me")
    const check = `${url.origin} ${auth}`
    verified.push(check)
    const projectId = projects.get(check)
    return Response.json({ projectId, scopes: SANDBOX_LINK_SCOPES })
  }
  const save = (organizationId: string, link: SandboxRunnerLink, enabled = true, portable = false, use: SandboxRunnerUse = workbot) => {
    projects.set(`${link.url} Bearer ${link.apiKey}`, link.projectId)
    answers.set(lookupKey(organizationId, use), () => decision(use, { enabled, portable, link }))
  }
  const registry = () => sandboxLinks({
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
            await policy.allowCreate(sessionSandboxScope(store.getSession(id)).use)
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
  const links = registry()
  const session = (label: string, organizationId?: string, config?: Pick<Parameters<Store["putSession"]>[1], "profile" | "owner">) => {
    const id = `hs_wb_${label}`
    store.putSession(id, { computer: true, owner: "wb:example", differentlyOrganizationId: organizationId, ...config })
    return id
  }
  const route = (registry = links) => routeSessionComputers({ store, legacy, links: registry, defaults })
  const run = async (computer: ReturnType<typeof route>, id: string) => (await computer.run(id, "bash", {})).output
  return {
    store, legacy, defaults, answers, legacyAnswers, lookups, legacyLookups, verified, builds, deleted, sandboxes, runLegacy, send,
    save, registry, links, route, session, run, advance: (ms: number) => { now += ms },
  }
}

test("Den callback settings alone are enough for per-organization links, and the grant key stays required with them", () => {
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

test("organizations use their own backend while absent links stay unbound", async t => {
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
  assert.deepEqual(world.lookups, [lookupKey("org_example"), lookupKey("org_other"), lookupKey("org_absent"), lookupKey("org_unrelated", agent)])
  assert.deepEqual([a, b, c, d, old].map(id => world.store.workbotComputerBinding(id)), [backend("org_example", first), backend("org_other", second), null, null, "legacy"])
  assert.deepEqual(world.builds.map(({ config }) => [config.organizationId, config.gateway, config.idlePauseMs, config.keepDays, config.seed]), [
    ["org_example", false, 120_000, 21, undefined], ["org_other", true, 120_000, 21, undefined],
  ])
})

test("lookups are single flight and positive and negative answers expire after thirty seconds per organization and use", async t => {
  const world = setup(t)
  const gate = Promise.withResolvers<void>()
  world.save("org_example", first)
  world.save("org_example", first, true, false, agent)
  const answer = world.answers.get(lookupKey("org_example"))
  assert.ok(answer)
  world.answers.set(lookupKey("org_example"), async () => { await gate.promise; return answer() })
  const computer = world.route()
  const a = world.session("first", "org_example")
  const b = world.session("second", "org_example")
  const c = world.session("absent", "org_absent")
  const d = world.session("agent1", "org_example", { owner: undefined })
  const e = world.session("agent2", "org_example", { owner: undefined })
  const pending = Promise.all([world.run(computer, a), world.run(computer, b), world.run(computer, c)])
  const agentLookups = lookupKey("org_example", agent)
  const workbotLookups = [lookupKey("org_example"), lookupKey("org_absent")]
  assert.deepEqual(world.lookups, workbotLookups)
  assert.deepEqual(await Promise.all([world.run(computer, d), world.run(computer, e)]), ["prj_example:workbot", "prj_example:workbot"])
  assert.deepEqual(world.lookups, [...workbotLookups, agentLookups])
  world.advance(5_000)
  gate.resolve()
  assert.deepEqual(await pending, ["prj_example:workbot", "prj_example:workbot", "legacy"])
  assert.equal(world.verified.length, 1)
  world.advance(24_999)
  await world.run(computer, a)
  await world.run(computer, c)
  await world.run(computer, d)
  assert.deepEqual(world.lookups, [...workbotLookups, agentLookups])
  world.advance(1)
  await world.run(computer, a)
  await world.run(computer, c)
  await world.run(computer, d)
  assert.deepEqual(world.lookups, [...workbotLookups, agentLookups, lookupKey("org_absent"), agentLookups])
  world.advance(5_000)
  await world.run(computer, a)
  assert.deepEqual(world.lookups, [...workbotLookups, agentLookups, lookupKey("org_absent"), agentLookups, lookupKey("org_example")])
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

test("the environment pilot takes precedence without a Den link lookup for its Workbot use", async t => {
  const world = setup(t)
  world.save("org_example", second)
  world.save("org_example", second, true, false, agent)
  world.save("org_other", second)
  const pilotComputer = fakeComputer("pilot")
  const pilot = {
    computer: pilotComputer, organizationId: "org_example", backend: backend("org_example", first),
    enabled: async () => true, verifyProject: async () => {}, verifyTemplate: async () => {},
  }
  const a = world.session("pilot", "org_example")
  const b = world.session("saved", "org_other")
  const computer = routeSessionComputers({ store: world.store, legacy: world.legacy, pilot, links: world.links })
  assert.equal(computer.prompt, world.legacy?.prompt)
  assert.equal(computer.tools, world.legacy?.tools)
  assert.equal(computer.toolNames, world.legacy?.toolNames)
  assert.equal(computer.image, world.legacy?.image)
  assert.equal(computer.desktopTools, pilotComputer.desktopTools)
  assert.equal(await world.run(computer, a), "pilot")
  assert.equal(await world.run(computer, b), "prj_other:desktop")
  assert.deepEqual(world.lookups, [lookupKey("org_other")])
  assert.equal(world.store.workbotComputerBinding(a), pilot.backend)
  const c = world.session("pilot_agent", undefined, { profile: "agent_chat", owner: "agent-chat:org_example:member_example" })
  assert.equal(await world.run(computer, c), "prj_other:desktop")
  assert.equal(world.store.workbotComputerBinding(c), backend("org_example", second))
  assert.deepEqual(world.lookups, [lookupKey("org_other"), lookupKey("org_example", agent)])
  world.answers.delete(lookupKey("org_example", agent))
  world.advance(30_000)
  const d = world.session("pilot_agent_without_link", undefined, { profile: "agent_chat", owner: "agent-chat:org_example:member_example" })
  assert.equal(await world.run(computer, d), "legacy")
  assert.equal(world.store.workbotComputerBinding(d), "legacy")
  world.save("org_example", first)
  assert.equal(await world.run(world.route(), a), "prj_example:workbot")
  assert.equal(world.store.workbotComputerBinding(a), pilot.backend)
})

test("missing, malformed and failed link lookups leave new conversations unbound", async t => {
  const world = setup(t)
  const cases = [
    () => decision(workbot, { enabled: true }),
    () => decision(workbot, { enabled: true, portable: true }),
    () => decision(workbot, { portable: true, link: { ...first, portMode: "unknown" } }),
    () => decision(workbot, { portable: true, link: { ...first, url: "http://differently.example" } }),
    () => decision(workbot, { portable: true, link: { ...first, url: "not a URL" } }),
    () => new Response(null, { status: 503 }),
    () => { throw new Error("Den unreachable") },
    () => new Response("not JSON"),
    () => Response.json({ enabled: true }),
    () => decision(agent, { link: first }),
    () => new Response(JSON.stringify({ use: workbot, enabled: true }), { status: 201 }),
  ]
  const computer = world.route()
  for (const [index, reply] of cases.entries()) {
    const organizationId = `org_example${index}`
    world.answers.set(lookupKey(organizationId), reply)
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
  world.answers.set(lookupKey("org_example"), () => { throw new Error("Den unreachable") })
  world.answers.set(lookupKey("org_unknown"), () => new Response(null, { status: 503 }))
  world.advance(30_000)
  assert.equal(await world.run(computer, bound), "prj_example:workbot")
  assert.equal(computer.available?.(bound), true)
  assert.equal(await world.run(computer, unbound), "legacy")
  assert.equal(world.store.workbotComputerBinding(unbound), null)
  assert.equal(computer.available?.(lost), true)
  await assert.rejects(world.run(computer, lost), { code: "differently_connection" })
  assert.equal(computer.available?.(lost), true)
  assert.deepEqual(world.lookups, [lookupKey("org_example"), lookupKey("org_example"), lookupKey("org_unknown")])
  world.answers.delete(lookupKey("org_example"))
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
  world.answers.set(lookupKey("org_absent"), () => decision(workbot))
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
  await world.links.resolve("org_example", workbot)
  await world.links.resolve("org_other", workbot)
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
  world.answers.set(lookupKey("org_other"), () => { throw new Error("Den unreachable") })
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

test("session owners and profiles select the Den sandbox use and organization", async t => {
  const world = setup(t)
  world.save("org_workbot", first)
  world.save("org_chat", second, true, false, agent)
  world.save("org_slack", second, true, false, agent)
  world.save("org_ownerless", second, true, false, agent)
  const computer = world.route()
  const rows = [
    [world.session("workbot", "org_workbot"), "prj_example:workbot", backend("org_workbot", first)],
    [world.session("chat", "org_ignored", { profile: "agent_chat", owner: "agent-chat:org_chat:member_example" }), "prj_other:desktop", backend("org_chat", second)],
    [world.session("slack", undefined, { profile: "agent_chat", owner: "agent-slack:org_slack:agent_example:member_example" }), "prj_other:desktop", backend("org_slack", second)],
    [world.session("ownerless", "org_ownerless", { owner: undefined }), "prj_other:desktop", backend("org_ownerless", second)],
    [world.session("bad_owner", "org_ignored", { profile: "agent_chat", owner: "agent-chat:org_OTHER:member_example" }), "legacy", null],
    [world.session("short_slack_owner", "org_ignored", { profile: "agent_chat", owner: "agent-slack:org_slack:agent_example" }), "legacy", null],
    [world.session("ordinary_agent", "org_ignored", { profile: "agent_chat", owner: "example" }), "legacy", null],
    [world.session("unscoped", undefined, { owner: undefined }), "legacy", null],
  ] as const
  for (const [id, image, binding] of rows) {
    assert.equal(await world.run(computer, id), image)
    assert.equal(world.store.workbotComputerBinding(id), binding)
  }
  assert.deepEqual(world.lookups, [lookupKey("org_workbot"), lookupKey("org_chat", agent), lookupKey("org_slack", agent), lookupKey("org_ownerless", agent)])
})

test("each use has its own gate for selecting and allocating computers on the same link", async t => {
  const world = setup(t, { enforceAllocation: true })
  world.save("org_example", first, true, true, workbot)
  world.save("org_example", first, false, true, agent)
  const computer = world.route()
  const w1 = world.session("workbot_enabled", "org_example")
  const a1 = world.session("agent_disabled", "org_example", { owner: undefined })
  const a2 = world.session("agent_enabled", undefined, { profile: "agent_chat", owner: "agent-chat:org_example:member_example" })
  const w2 = world.session("workbot_disabled", "org_example")
  const expected = backend("org_example", first)
  assert.equal(await world.run(computer, w1), "prj_example:workbot")
  assert.equal(await world.run(computer, a1), "legacy")
  assert.equal(world.store.workbotComputerBinding(w1), expected)
  assert.equal(world.store.workbotComputerBinding(a1), "legacy")
  assert.equal(world.builds.length, 1)

  world.store.bindWorkbotComputer(a2, expected)
  await assert.rejects(world.run(computer, a2), { code: "differently_disabled" })
  world.save("org_example", first, false, true, workbot)
  world.save("org_example", first, true, true, agent)
  assert.equal(await world.run(computer, a2), "prj_example:workbot")
  world.advance(30_000)
  assert.equal(await world.run(computer, w2), "legacy")
  assert.equal(world.store.workbotComputerBinding(w2), "legacy")
  assert.equal(await world.run(computer, w1), "prj_example:workbot")
  assert.equal(await world.run(computer, a1), "legacy")
  assert.equal(world.builds.length, 1)
  const [built] = world.builds
  assert.ok(built)
  await assert.rejects(built.policy.allowCreate(workbot), { code: "differently_disabled" })
  await built.policy.allowCreate(agent)
  const beforePortable = world.lookups.length
  assert.equal(await built.policy.portable(agent), false)
  assert.equal(world.lookups.length, beforePortable)
  assert.equal(await built.policy.portable(workbot), false)

  world.save("org_example", first, false, true, agent)
  const restarted = world.route(world.registry())
  assert.equal(await world.run(restarted, a2), "prj_example:workbot")
  await restarted.delete(a2)
  assert.deepEqual(world.deleted, [a2])
})

test("unbound sessions route to the enabled agent use and disabled Workbot use on the same link", async t => {
  const world = setup(t)
  world.save("org_example", first, false, false, workbot)
  world.save("org_example", first, true, false, agent)
  const computer = world.route()
  const w = world.session("workbot_off", "org_example")
  const a = world.session("agent_on", "org_example", { owner: undefined })
  assert.equal(await world.run(computer, w), "legacy")
  assert.equal(await world.run(computer, a), "prj_example:workbot")
  assert.equal(world.store.workbotComputerBinding(w), "legacy")
  assert.equal(world.store.workbotComputerBinding(a), backend("org_example", first))
  assert.equal(world.builds.length, 1)
})

test("an older Den supplies Workbot rollout flags without a link, and only on a 404", async t => {
  const world = setup(t)
  for (const [organizationId, use] of [["org_example", workbot], ["org_other", workbot], ["org_example", agent]] as const) {
    world.answers.set(lookupKey(organizationId, use), () => new Response(null, { status: 404 }))
    world.legacyAnswers.set(organizationId, () => Response.json({ enabled: true }))
  }
  const policy = differentlyPolicy({ ...first, ...den, ...lifecycle, organizationId: "org_example", gateway: false }, world.send)
  const computer = routeSessionComputers({
    store: world.store, legacy: world.legacy, links: world.links,
    pilot: { ...policy, organizationId: "org_example", computer: fakeComputer("pilot"), verifyProject: async () => {}, verifyTemplate: async () => {} },
  })
  const w = world.session("pilot_old_den", "org_example")
  const o = world.session("nonpilot_old_den", "org_other")
  const a = world.session("agent_old_den", "org_example", { owner: undefined })
  assert.equal(await world.run(computer, w), "pilot")
  assert.equal(await policy.portable(), false)
  assert.equal(await world.run(computer, o), "legacy")
  assert.equal(await world.run(computer, a), "legacy")
  assert.equal(world.store.workbotComputerBinding(o), null)
  assert.deepEqual(world.builds, [])
  assert.deepEqual(world.legacyLookups, ["org_example", "org_example", "org_other"])
  assert.deepEqual(world.lookups, [lookupKey("org_example"), lookupKey("org_example"), lookupKey("org_other"), lookupKey("org_example", agent)])
  world.legacyAnswers.set("org_example", () => Response.json({ enabled: true, portable: true }))
  assert.equal(await policy.portable(), true)
  world.answers.set(lookupKey("org_example"), () => decision(workbot, { enabled: false, portable: true }))
  await assert.rejects(policy.allowCreate(), { code: "differently_disabled" })
  world.answers.set(lookupKey("org_example"), () => new Response(null, { status: 503 }))
  await assert.rejects(policy.allowCreate(), { code: "differently_disabled" })
  assert.deepEqual(world.legacyLookups, ["org_example", "org_example", "org_other", "org_example"])
})

test("an unconfigured router does not look up ordinary sessions even with Den callbacks", async t => {
  const world = setup(t, { legacy: false })
  const computer = world.route()
  const id = world.session("unconfigured", undefined, { owner: undefined })
  assert.equal(computer.available?.(id), false)
  await assert.rejects(world.run(computer, id), { code: "differently_connection" })
  assert.deepEqual(world.lookups, [])
  assert.equal(world.store.workbotComputerBinding(id), null)
})

test("without Den callbacks a session with an organization stays on legacy without binding", async t => {
  const world = setup(t)
  const id = world.session("without_callback", "org_example")
  const computer = routeSessionComputers({ store: world.store, legacy: world.legacy })
  assert.equal(computer.available?.(id), true)
  assert.equal(await world.run(computer, id), "legacy")
  assert.equal(world.store.workbotComputerBinding(id), null)
  assert.deepEqual(world.lookups, [])
})
