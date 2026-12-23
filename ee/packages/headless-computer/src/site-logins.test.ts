import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test, type TestContext } from "node:test"
import { createFakeProvider } from "@openwork/sandbox/testing"
import identity from "../dist/desktop-identity.mjs"
import { Computers } from "./computer.js"
import type { SiteLogin, SiteLoginSource } from "./types.js"

const version = createHash("sha256").update(identity.image).update(identity.guest).digest("hex")
const session = "chat"
const origin = "https://crm.acme.test"
const publicKey = "a".repeat(42) + "A"
const sealed = "c2VhbGVk"
const login = { name: "crm-login", origin, username: "dana@acme.test", version: 3, usable: true }
const label = "crm-login: password for dana@acme.test"
const offered = (v: number) => ({ secretRef: `sec_crm${v}`, label, kind: "password" })
const observation = { ok: true, observationId: "obs_1", url: `${origin}/login` }
const ownSecret = { secretRef: "sec_other", label: "Another password", kind: "password" }

function fixture(t: TestContext) {
  const steps: string[] = []
  const bodies: Array<Record<string, unknown>> = []
  const data = {
    answer: observation as Record<string, unknown>,
    logins: [login] as SiteLogin[],
    key: { ok: true, publicKey } as Record<string, unknown>,
    waiting: [] as { name: string }[],
    forgotten: [] as string[],
  }
  const metadata = () => data.logins.filter(entry => entry.usable && entry.origin === origin).map(({ name, username, version }) => ({ name, username, version, label }))
  const provider = createFakeProvider({
    capabilities: { platform: { os: "linux", isolation: "microvm" } },
    onRun({ command }) {
      const ok = (body: unknown) => ({ exitCode: 0, stdout: JSON.stringify(body), stderr: "" })
      if (command.includes("call '/health'")) return ok({ version })
      const task = /^printf %s '(.*)' \| sudo -n \S+ call '\/browser\/task'$/.exec(command)
      if (!task?.[1]) return ok({ ok: true })
      const body = JSON.parse(task[1])
      bodies.push(body)
      if (!body.siteLogins) {
        steps.push(body.operation)
        return ok(data.answer)
      }
      steps.push(body.siteLogins.action)
      if (body.siteLogins.action === "key") return ok(data.key)
      if (body.siteLogins.action === "forget") return ok({ ok: true, removed: data.forgotten.length, secretRefs: data.forgotten })
      assert.equal(body.siteLogins.sealed, sealed)
      return ok({ ok: true, origin, secrets: metadata().map(entry => ({ ...entry, ...offered(entry.version) })) })
    },
  })
  const computers = new Computers({ provider, idlePauseMs: 60_000, keepDays: 1, desktop: true }, { readFile: async () => ({ text: "" }) })
  t.after(() => computers.delete(session))
  const source: SiteLoginSource = {
    list: async () => { steps.push("list"); return { ok: true, logins: data.logins } },
    release: async input => {
      assert.deepEqual(input, { sessionId: session, origin, publicKey })
      steps.push("release")
      return { ok: true, sealed, logins: metadata(), waiting: data.waiting }
    },
  }
  const run = (operation = "observe", args = {}, selected: SiteLoginSource | null = source) =>
    computers.desktopRun(session, { view: "browser", operation, args }, undefined, { browserRecovery: false, ...(selected ? { siteLogins: selected } : {}) })
  return { steps, bodies, data, source, run }
}

test("observe enrolls a sealed login in order, merges handles, and skips an already offered version", async t => {
  const f = fixture(t)
  f.data.answer = { ...observation, availableSecrets: [ownSecret, ownSecret] }
  const first = await f.run()
  assert.equal(first.isError, false)
  assert.deepEqual(JSON.parse(first.output), { ...observation, availableSecrets: [ownSecret, offered(3)] })
  assert.deepEqual(f.steps, ["observe", "list", "key", "release", "enroll"])
  assert.deepEqual(f.bodies, [
    { sessionId: session, browserRecovery: false, operation: "observe", args: {} },
    { sessionId: session, siteLogins: { action: "key" } },
    { sessionId: session, siteLogins: { action: "enroll", sealed } },
  ])
  f.data.answer = { ...observation, availableSecrets: [ownSecret, offered(3)] }
  const second = await f.run()
  assert.equal(second.isError, false)
  assert.deepEqual(JSON.parse(second.output), JSON.parse(first.output))
  assert.deepEqual(f.steps.slice(5), ["observe"])
})

test("act enrolls for the receipt's observation URL and keeps the waiting note on the receipt", async t => {
  const f = fixture(t)
  f.data.answer = { ok: true, completed: 1, observation: { observationId: "obs_2", url: observation.url } }
  f.data.waiting = [{ name: "other-login" }]
  const { output, isError } = await f.run("act")
  const reply = JSON.parse(output)
  assert.equal(isError, false)
  assert.equal(reply.completed, 1)
  assert.deepEqual(reply.observation, { observationId: "obs_2", url: observation.url, availableSecrets: [offered(3)] })
  assert.deepEqual(reply.savedLogins.waiting, ["other-login"])
  assert.deepEqual(f.steps, ["act", "list", "key", "release", "enroll"])
})

test("refresh re-enrolls a new version and forgets a removed login, including its stale observed ref", async t => {
  t.mock.timers.enable({ apis: ["Date"] })
  const f = fixture(t)
  await f.run()
  f.data.answer = { ...observation, availableSecrets: [offered(3)] }
  f.data.logins = [{ ...login, version: 4 }]
  t.mock.timers.tick(59_999)
  assert.deepEqual(JSON.parse((await f.run()).output).availableSecrets, [offered(3)])
  t.mock.timers.tick(1)
  assert.deepEqual(JSON.parse((await f.run()).output).availableSecrets, [offered(4)])
  assert.deepEqual(f.steps.slice(5), ["observe", "observe", "list", "key", "release", "enroll"])
  f.data.answer = { ...observation, availableSecrets: [ownSecret, offered(4)] }
  f.data.logins = []
  t.mock.timers.tick(60_000)
  assert.deepEqual(JSON.parse((await f.run()).output).availableSecrets, [ownSecret])
  assert.deepEqual(f.bodies.at(-1), { sessionId: session, siteLogins: { action: "forget", origin } })
  t.mock.timers.tick(60_000)
  await f.run()
  assert.deepEqual(f.steps.slice(11), ["observe", "list", "forget", "observe", "list", "forget"])
})

test("a login this runner never enrolled is forgotten once Den no longer backs it, at most once a minute", async t => {
  t.mock.timers.enable({ apis: ["Date"] })
  const f = fixture(t)
  f.data.logins = []
  f.data.forgotten = [offered(3).secretRef]
  f.data.answer = { ...observation, availableSecrets: [ownSecret, offered(3)] }
  assert.deepEqual(JSON.parse((await f.run()).output).availableSecrets, [ownSecret])
  assert.deepEqual(f.steps, ["observe", "list", "forget"])
  assert.deepEqual(f.bodies.at(-1), { sessionId: session, siteLogins: { action: "forget", origin } })
  f.data.answer = { ...observation, availableSecrets: [ownSecret] }
  await f.run()
  assert.deepEqual(f.steps.slice(3), ["observe"])
  f.data.answer = { ...observation, availableSecrets: [offered(3)] }
  t.mock.timers.tick(60_000)
  assert.equal("availableSecrets" in JSON.parse((await f.run()).output), false)
  assert.deepEqual(f.steps.slice(4), ["observe", "list", "forget"])
})

test("an ask rule gives a waiting note without a guest key or Den release", async t => {
  const f = fixture(t)
  f.data.logins = [{ ...login, usable: false }]
  const { output, isError } = await f.run()
  assert.equal(isError, false)
  const reply = JSON.parse(output)
  assert.deepEqual(reply.savedLogins.waiting, [login.name])
  assert.match(reply.savedLogins.note, /openwork secrets my-rule <name> --rule always/)
  assert.equal(reply.availableSecrets, undefined)
  assert.deepEqual(f.steps, ["observe", "list"])
})

test("a login that changes to ask is forgotten on a refresh rather than released again", async t => {
  t.mock.timers.enable({ apis: ["Date"] })
  const f = fixture(t)
  await f.run()
  f.data.answer = { ...observation, availableSecrets: [offered(3)] }
  f.data.logins = [{ ...login, usable: false }]
  t.mock.timers.tick(60_000)
  const reply = JSON.parse((await f.run()).output)
  assert.equal("availableSecrets" in reply, false)
  assert.deepEqual(reply.savedLogins.waiting, [login.name])
  assert.deepEqual(f.steps.slice(5), ["observe", "list", "forget"])
})

test("unsupported guests leave the operation untouched and back off per origin for a minute", async t => {
  t.mock.timers.enable({ apis: ["Date"] })
  const f = fixture(t)
  const unchanged = { output: JSON.stringify(observation), isError: false }
  f.data.key = { error: "unavailable" }
  assert.deepEqual(await f.run(), unchanged)
  f.data.key = { ok: false, code: "invalid_operation" }
  t.mock.timers.tick(59_999)
  assert.deepEqual(await f.run(), unchanged)
  assert.deepEqual(f.steps, ["observe", "list", "key", "observe"])
  t.mock.timers.tick(1)
  assert.deepEqual(await f.run(), unchanged)
  assert.deepEqual(f.steps.slice(4), ["observe", "list", "key"])
})

for (const code of ["not_found", "feature_disabled"] as const) {
  test(`Den ${code} backs off for five minutes`, async t => {
    t.mock.timers.enable({ apis: ["Date"] })
    const f = fixture(t)
    f.source.list = async () => { f.steps.push("list"); return { ok: false, code, status: 404 } }
    await f.run()
    t.mock.timers.tick(299_999)
    await f.run()
    t.mock.timers.tick(1)
    await f.run()
    assert.deepEqual(f.steps, ["observe", "list", "observe", "observe", "list"])
  })
}

test("a failed release is not reported to the model or retried immediately", async t => {
  const f = fixture(t)
  f.source.release = async () => { f.steps.push("release"); throw new Error("Internal release error") }
  assert.deepEqual(await f.run(), { output: JSON.stringify(observation), isError: false })
  assert.deepEqual(await f.run(), { output: JSON.stringify(observation), isError: false })
  assert.deepEqual(f.steps, ["observe", "list", "key", "release", "observe"])
})

for (const [phase, ms] of [["list", 2_000], ["release", 5_000]] as const) {
  test(`a stalled ${phase} returns the original observation after ${ms} ms`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const f = fixture(t)
    let started = () => {}
    const entered = new Promise<void>(resolve => { started = resolve })
    f.source[phase] = () => { started(); return new Promise<never>(() => {}) }
    const pending = f.run()
    await entered
    t.mock.timers.tick(ms)
    assert.deepEqual(await pending, { output: JSON.stringify(observation), isError: false })
  })
}

test("an HTTP page, a port, and another host never call release or ask for a key", async t => {
  const f = fixture(t)
  for (const url of ["http://crm.acme.test/login", "https://crm.acme.test:8443/login", "https://crm.acme.test:443/login", "https://other.acme.test/login"]) {
    f.data.answer = { ...observation, url }
    assert.deepEqual(JSON.parse((await f.run()).output), f.data.answer)
  }
  assert.deepEqual(f.steps, ["observe", "list", "observe", "observe", "observe"])
})

test("without a source the browser command is unchanged and model arguments cannot reach the relay", async t => {
  const f = fixture(t)
  await f.run("observe", {}, null)
  await f.run("observe", { siteLogins: { action: "key" } }, null)
  await f.run("siteLogins", { action: "key" })
  assert.deepEqual(f.steps, ["observe", "observe", "siteLogins"])
  assert.deepEqual(f.bodies, [
    { sessionId: session, browserRecovery: false, operation: "observe", args: {} },
    { sessionId: session, browserRecovery: false, operation: "observe", args: { siteLogins: { action: "key" } } },
    { sessionId: session, browserRecovery: false, operation: "siteLogins", args: { action: "key" } },
  ])
})
