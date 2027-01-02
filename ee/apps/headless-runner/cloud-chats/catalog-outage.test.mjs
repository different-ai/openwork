import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"
import { run, writeConfig } from "../../../packages/cell-host/src/workerd-process.mjs"

const owner = "org_test:usr_test"
const cellToken = "fixture-cell-token"
const denToken = "fixture-den-token"
const model = { id: "gwm_fixture_first", name: "First fixture model", protocol: "openai" }
const secondModel = { id: "gwm_fixture_second", name: "Second fixture model", protocol: "openai" }
const deploymentModel = { providerID: "openwork", id: "gwm_fixture_deployment_default" }
const session = { id: "ses_catalogFixture", title: "Catalog fixture", model: deploymentModel }
const options = { skip: (!process.env.WORKERD_BIN || !process.env.NODE_PATH) && "requires WORKERD_BIN and the isolated SDK on NODE_PATH", timeout: 60_000 }

async function fixture(t, catalog) {
  const root = await mkdtemp(join(tmpdir(), "ow-catalog-outage-"))
  const disk = join(root, "disk")
  const config = join(root, "chat.capnp")
  const requests = []
  let child
  let callbackError
  const den = createServer((request, response) => {
    const json = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    try {
      assert.equal(request.headers.authorization, `Bearer ${denToken}`)
      assert.equal(request.headers["x-openwork-chat-owner"], owner)
      switch (request.url) {
        case "/v1/internal/cloud-chats/catalog": {
          assert.equal(request.method, "GET")
          requests.push(Date.now())
          const [status, body] = catalog()
          return json(status, body)
        }
        case "/v1/internal/cloud-chats/agent/manifest":
          assert.equal(request.method, "GET")
          return json(503, { error: "cloud_agent_tools_unavailable", retryable: true })
        case "/v1/internal/cloud-chats/computers":
          return json(200, { computers: [] })
        case "/v1/internal/cloud-chats/changed":
          request.resume()
          return response.writeHead(204).end()
        default:
          assert.fail(`Unexpected callback: ${request.method} ${request.url}`)
      }
    } catch (cause) {
      callbackError ??= cause
      response.writeHead(500).end()
    }
  })
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const closed = once(child, "close")
    child.kill("SIGKILL")
    await closed
  }
  t.after(async () => {
    await stop()
    await new Promise(resolve => den.close(resolve))
    await rm(root, { recursive: true, force: true })
    if (callbackError) throw callbackError
  })
  den.listen(0, "127.0.0.1")
  await once(den, "listening")
  await mkdir(disk)
  await run(join(import.meta.dirname, "../node_modules/.bin/esbuild"), [join(import.meta.dirname, "worker.mjs"),
    "--bundle", "--conditions=workerd,browser", "--main-fields=module,main", "--platform=node", "--format=esm",
    "--external:cloudflare:*", `--outfile=${join(root, "index.js")}`], { discard: true })

  async function boot(catalogMode = "1") {
    await stop()
    await writeConfig(config, renderConfig({ kind: "standalone", outbound: "127.0.0.1/32", bundle: {
      name: "catalog-outage-test", main: "index.js", compatibility_date: "2026-09-24",
      vars: { OPENWORK_CHAT_CATALOG: catalogMode, OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken,
        OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${den.address().port}`, OPENWORK_CHAT_MODEL_ID: deploymentModel.id },
      durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
    } }))
    child = spawn(process.env.WORKERD_BIN, ["serve", config, "--socket-addr=http=127.0.0.1:0",
      `--directory-path=do-storage=${disk}`, "--control-fd=3"], { cwd: root, stdio: ["ignore", "ignore", "inherit", "pipe"] })
    const lines = createInterface({ input: child.stdio[3], signal: AbortSignal.timeout(15_000) })
    for await (const line of lines) {
      const listener = JSON.parse(line)
      if (listener.event !== "listen" || listener.socket !== "http") continue
      return async (path, body, member = false, method = body === undefined ? "GET" : "POST") => {
        const response = await fetch(`http://127.0.0.1:${listener.port}${path}`, {
          headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": owner, "content-type": "application/json",
            ...(member ? { "x-openwork-chat-surface": "member" } : {}) },
          method, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
        })
        return { status: response.status, body: response.status === 204 ? null : await response.json() }
      }
    }
    throw new Error("No workerd listener")
  }
  return { boot, requests }
}

function ok({ status, body }) {
  assert.equal(status, 200, JSON.stringify(body))
  return body
}

test("the service can check capabilities without opening a chat or requesting a model", options, async t => {
  const { boot, requests } = await fixture(t, () => [503, {}])
  for (const enabled of [true, false]) {
    const request = await boot(enabled ? "1" : "0")
    assert.deepEqual(ok(await request("/internal/capabilities")), { fileContinuation: true, refreshModels: enabled })
    assert.equal((await request("/internal/capabilities", undefined, true)).status, 404)
    assert.equal((await request("/internal/capabilities?debug=1")).status, 404)
    assert.equal((await request("/internal/capabilities", {})).status, 404)
    assert.deepEqual(requests, [])
  }
})

test("migrated side chat keeps its link in the live session list and a fresh verified export", options, async t => {
  const { webHistoryDigest } = await import("@openwork/types/den/web-history")
  const { boot } = await fixture(t, () => [200, { modelId: model.id, models: [model] }])
  const request = await boot()
  const main = {
    id: "ses_webMain", time: { created: 1000, updated: 2000 }, title: "Main", cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, messages: [],
  }
  const metadata = { openworkSessionLink: { kind: "side", parentID: main.id, owned: true } }
  const side = { ...main, id: "ses_webSide", title: "Side", metadata }
  for (const chat of [main, side]) {
    const digest = await webHistoryDigest(owner, chat)
    const copy = await request("/internal/history", { mode: "copy", sessionId: chat.id, digest, chat })
    assert.deepEqual(ok(copy), { digest, imported: true })
  }
  const reopened = await boot()
  const result = ok(await reopened("/internal/history", {
    mode: "verify", sessionId: side.id, digest: await webHistoryDigest(owner, side),
  }))
  assert.equal(result.imported, false)
  const saved = ok(await reopened("/api/session", undefined, true)).data.find(chat => chat.id === side.id)
  assert.deepEqual(saved.metadata, metadata)
  assert.equal(saved.parentID, undefined)
})

async function assertDegraded(t, denReply, status, error) {
  const { boot, requests } = await fixture(t, () => denReply)
  const request = await boot()
  const computers = await request("/computers")
  const sessions = await request("/api/session", undefined, true)
  const models = await request("/api/model")
  const create = await request("/api/session", session)
  assert.deepEqual({
    computers: [computers.status, computers.body.error],
    sessions: [sessions.status, sessions.body.error],
    models: [models.status, models.body.error],
    create: [create.status, create.body.error],
  }, { computers: [200, undefined], sessions: [200, undefined], models: [200, undefined], create: [status, error] })
  assert.deepEqual(computers.body.computers, [])
  assert.deepEqual(sessions.body.data, [])
  assert.deepEqual(models.body.data, [])
  assert.equal(requests.length, 1)
}

async function modelIds(request) {
  const { data } = ok(await request("/api/model"))
  return data.map(({ id }) => id).sort()
}

test("cold catalog 503 keeps reads available and rejects model-backed creation", options, async t => {
  await assertDegraded(t, [503, { error: "fixture_unavailable" }], 503, "cloud_catalog_unavailable")
})

test("cold catalog 409 keeps reads available and reports no models on creation", options, async t => {
  await assertDegraded(t, [409, { error: "no_models_available" }], 409, "no_models_available")
})

test("revoked access blocks the stored model even if the next catalog read times out", options, async t => {
  let reply = [200, { modelId: model.id, start: { source: "personal" }, models: [model] }]
  const { boot } = await fixture(t, () => reply)
  const request = await boot()
  assert.equal(ok(await request("/api/session", session)).data.model.id, model.id)
  const path = `/api/session/${session.id}`
  reply = [403, { error: "web_access_required" }]
  assert.equal((await request("/api/model")).status, 409)
  const refused = await request(`${path}/prompt`, { id: "msg_denied", text: "Keep working" })
  assert.equal(refused.body.error, "no_models_available")
  assert.equal(refused.body.retryable, false)
  reply = [503, { error: "cloud_catalog_unavailable", retryable: true }]
  const restarted = await boot()
  assert.equal(ok(await restarted(path)).data.id, session.id)
  const unavailable = await restarted(`${path}/prompt`, { id: "msg_offline", text: "Keep working" })
  assert.equal(unavailable.body.error, "cloud_catalog_unavailable")
  assert.equal(unavailable.status, 503)
})

test("the member picker can retry a cold catalog outage immediately without starting a chat", options, async t => {
  let reply = [503, { error: "fixture_unavailable" }]
  const { boot, requests } = await fixture(t, () => reply)
  const request = await boot()
  const list = () => request("/api/model", undefined, true)
  const first = await list()
  assert.equal(first.status, 503)
  assert.equal(first.body.error, "cloud_catalog_unavailable")
  assert.equal(first.body.retryable, true)
  assert.deepEqual(ok(await request("/api/session", undefined, true)).data, [])
  assert.deepEqual(await modelIds(request), [])
  assert.equal(requests.length, 1)
  reply = [200, { modelId: model.id, models: [model] }]
  assert.deepEqual(ok(await list()).data.map(row => row.id), [model.id])
  assert.equal(requests.length, 2)
  assert.deepEqual(ok(await request("/api/session", undefined, true)).data, [])
})

test("a member with no models can recheck after access is granted", options, async t => {
  let reply = [409, { error: "no_models_available" }]
  const { boot } = await fixture(t, () => reply)
  const request = await boot()
  const list = async () => ok(await request("/api/model", undefined, true))
  const empty = await list()
  assert.deepEqual(empty.data, [])
  const missing = await request("/api/model/default", undefined, true)
  assert.equal(missing.status, 409)
  assert.equal(missing.body.error, "no_models_available")
  reply = [200, { modelId: model.id, models: [model] }]
  const granted = await list()
  assert.deepEqual(granted.data.map(row => row.id), [model.id])
  const start = ok(await request("/api/model/default", undefined, true))
  assert.equal(start.data.id, model.id)
  assert.ok(granted.location?.directory)
  assert.deepEqual(empty.location, granted.location)
  assert.deepEqual(start.location, granted.location)
})

test("catalog lists the valid model and drops the entry with an empty name", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: model.id, models: [model, { ...secondModel, name: "" }] }])
  assert.deepEqual(await modelIds(await boot()), [model.id])
})

test("catalog with an unknown default waits for a verified choice", options, async t => {
  await assertDegraded(t, [200, { modelId: "gwm_fixture_missing", models: [secondModel, model] }], 503, "cloud_catalog_unavailable")
})

test("member projects and instructions survive a restart without a model or Computer", options, async t => {
  const { boot } = await fixture(t, () => [503, { error: "fixture_unavailable" }])
  const seed = await boot("0")
  ok(await seed("/api/session", session))
  const path = "/api/chat-projects"
  const id = "grp_example"
  assert.equal((await seed(path)).status, 404)
  ok(await seed(path, { action: "create", id, label: "Example" }, true))
  assert.equal((await seed(path, { action: "assign", id, sessionId: "ses_missing" }, true)).status, 404)
  ok(await seed(path, { action: "assign", id, sessionId: session.id }, true))
  const instructions = { action: "save", id, content: "Use a short summary", baseUpdatedAt: null }
  const saved = ok(await seed(path, instructions, true))
  const request = await boot()
  const result = ok(await request(path, undefined, true))
  assert.deepEqual(result.state.assignments, { [session.id]: id })
  assert.deepEqual(ok(await request(path + "?instructions=" + id, undefined, true)), saved)
  assert.equal((await request(path, instructions, true)).status, 409)
  ok(await request(path, { action: "remove", id, destination: null }, true))
  assert.equal(ok(await request("/api/session/" + session.id, undefined, true)).data.id, session.id)
})

test("catalog recovers after the retry window without losing existing sessions", options, async t => {
  let reply = [503, { error: "fixture_unavailable" }]
  const { boot, requests } = await fixture(t, () => reply)
  const seed = await boot("0")
  assert.equal(ok(await seed("/api/session", session)).data.id, session.id)
  assert.equal(requests.length, 0)

  const request = await boot()
  assert.deepEqual(await modelIds(request), [])
  assert.equal(requests.length, 1)
  reply = [200, { modelId: model.id, models: [model] }]
  await delay(Math.max(0, requests[0] + 15_100 - Date.now()), undefined, { signal: t.signal })
  assert.deepEqual(await modelIds(request), [model.id])
  assert.equal(requests.length, 2)
  const { data } = ok(await request("/api/session", undefined, true))
  assert.ok(data.some(item => item.id === session.id && item.title === session.title))
})

test("healthy catalog lists both models and uses its configured default for creation", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: secondModel.id, models: [model, secondModel] }])
  const request = await boot()
  assert.deepEqual(await modelIds(request), [model.id, secondModel.id])
  assert.equal(ok(await request("/api/model/default")).data.id, secondModel.id)
  assert.equal(ok(await request("/api/session", session)).data.model.id, secondModel.id)
})

test("an outage at Den cannot change the selected model even when the worker still has both choices", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: model.id, models: [model, secondModel] }])
  const request = await boot()
  assert.equal(ok(await request("/api/session", session)).data.model.id, model.id)
  const path = `/api/session/${session.id}`
  const turn = { id: "msg_newModel", text: "Keep working", requireStoredModel: true }
  const changed = await request(`${path}/prompt`, { ...turn, modelId: secondModel.id })
  assert.equal(changed.status, 503)
  assert.equal(changed.body.error, "cloud_catalog_unavailable")
  assert.equal((await request(`${path}/prompt`, turn)).status, 400)
  assert.equal(ok(await request(path)).data.model.id, model.id)
  assert.deepEqual(ok(await request(`/runs/${session.id}`)).runs, [])
})

test("a warm Cloud chat shows the current default and provider warnings while keeping existing chats on their model", options, async t => {
  const primary = { ...model, provider: "openai", providerName: "First provider", gatewayProviderId: `ipr_${"0".repeat(26)}` }
  const alternate = { ...secondModel, provider: "openai", providerName: "Second provider", gatewayProviderId: `ipr_${"1".repeat(26)}` }
  let catalog = { modelId: primary.id, start: { source: "personal" }, models: [primary, alternate] }
  const { boot } = await fixture(t, () => [200, catalog])
  const request = await boot()
  const current = async () => ok(await request("/api/model")).data.find(item => item.openworkStart)
  assert.equal((await current()).id, primary.id)
  assert.equal(ok(await request("/api/session", session)).data.model.id, primary.id)
  catalog = { modelId: alternate.id, start: { source: "organization", locked: true },
    models: [primary, { ...alternate, problem: "key_rejected", credentialOwner: "org" }] }
  const next = await current()
  assert.equal(next.providerID, "openwork")
  assert.equal(next.id, alternate.id)
  assert.deepEqual(next.openworkStart, catalog.start)
  assert.deepEqual(next.openworkDisplay, { provider: "openai", providerName: alternate.providerName,
    gatewayProviderId: alternate.gatewayProviderId, problem: "key_rejected", credentialOwner: "org" })
  assert.equal(ok(await request("/api/model/default")).data.id, alternate.id)
  assert.equal(ok(await request(`/api/session/${session.id}`)).data.model.id, primary.id)
  catalog = { ...catalog, start: { ...catalog.start, unavailable: true }, models: [primary, alternate] }
  assert.equal((await current()).openworkDisplay.problem, undefined)
  const draft = { ...session, id: "ses_anotherFixture" }
  const blocked = await request("/api/session", draft)
  assert.equal(blocked.status, 400)
  assert.equal(blocked.body.error, "model_not_available")
  assert.equal(ok(await request("/api/session", { ...draft, model: { providerID: "openwork", id: primary.id } })).data.model.id, primary.id)
})

test("a running chat picks up a purchase and a withdrawal without changing its saved model", options, async t => {
  const free = { id: "openwork-free-auto", name: "Free Auto", protocol: "openai-responses" }
  const paid = { id: "z-ai/glm-5.2", name: "OpenWork: GLM-5.2", protocol: "openai" }
  let models = [free]
  let unavailable = false
  const { boot } = await fixture(t, () => unavailable ? [503, { error: "fixture_unavailable" }] : [200, { modelId: free.id, models }])
  const request = await boot()
  const path = `/api/session/${session.id}`
  const current = async () => ok(await request(path)).data.model.id
  const change = () => request(`${path}/model`, { model: { providerID: "openwork", id: paid.id } })
  assert.deepEqual(await modelIds(request), [free.id])
  assert.equal(ok(await request("/api/session", session)).data.model.id, free.id)
  assert.equal((await change()).status, 400)
  models = [free, paid]
  assert.deepEqual(await modelIds(request), [free.id, paid.id])
  assert.equal(await current(), free.id)
  assert.equal((await change()).status, 204)
  assert.equal(await current(), paid.id)
  unavailable = true
  assert.deepEqual(await modelIds(request), [free.id, paid.id])
  assert.equal(await current(), paid.id)
  unavailable = false
  models = [free]
  assert.deepEqual(await modelIds(request), [free.id])
  assert.equal(await current(), paid.id)
  assert.equal((await change()).status, 400)
  assert.deepEqual(ok(await request(`${path}/message`)).data.filter(row => row.type === "user"), [])
})

test("side chats survive a restart and promotion without copying parent context or accepting arbitrary metadata", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: model.id, models: [model] }])
  let request = await boot()
  const parent = `/api/session/${session.id}`
  ok(await request("/api/session", { ...session, metadata: { privateNote: "only on parent" } }))
  const link = { kind: "side", parentID: session.id }
  const created = ok(await request(parent + "/side-chat", { title: "Questions", owned: true }, true)).data
  assert.notEqual(created.id, session.id)
  assert.equal(created.parentID, undefined)
  assert.equal(created.title, "Questions")
  assert.deepEqual(created.metadata, { openworkSessionLink: { ...link, owned: true } })
  const path = `/api/session/${created.id}`
  request = await boot()
  const listed = ok(await request("/api/session", undefined, true)).data
  assert.deepEqual(listed.find(chat => chat.id === created.id).metadata.openworkSessionLink, { ...link, owned: true })
  const nested = ok(await request(path + "/side-chat", {}, true)).data
  assert.deepEqual(nested.metadata.openworkSessionLink, { kind: "side", parentID: created.id })
  assert.equal((await request(`/api/session/${nested.id}/side-chat`, {}, true)).status, 409)
  const change = body => request(path + "/side-chat", body, true, "PATCH")
  assert.equal((await change({ parentID: "ses_bad", owned: true })).status, 409)
  assert.equal((await change({ parentID: session.id, owned: false, metadata: {} })).status, 400)
  for (const owned of [false, true]) {
    assert.equal((await change({ parentID: session.id, owned })).status, 204)
    const saved = ok(await request(path, undefined, true)).data
    assert.deepEqual(saved.metadata.openworkSessionLink, owned ? { ...link, owned } : link)
  }
  assert.equal((await request(path, { metadata: {} }, true, "PATCH")).status, 400)
  assert.equal((await request(parent + "/side-chat", { parentID: "ses_other" }, true)).status, 400)
  assert.equal((await request(parent + "/side-chat", {}, false)).status, 404)
  assert.equal((await request(parent + "/side-chat", { metadata: {} }, true)).status, 400)
  assert.equal((await request("/api/session/ses_missing/side-chat", {}, true)).status, 404)
  assert.equal((await request(parent + "/side-chat", { owned: "yes" }, true)).status, 400)
  assert.equal((await request(parent, { archived: true }, true, "PATCH")).status, 204)
  assert.equal((await request(parent + "/side-chat", {}, true)).status, 409)
})
