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
      return async (path, body, member = false) => {
        const response = await fetch(`http://127.0.0.1:${listener.port}${path}`, {
          headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": owner, "content-type": "application/json",
            ...(member ? { "x-openwork-chat-surface": "member" } : {}) },
          ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
        })
        return { status: response.status, body: await response.json() }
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

test("catalog lists the valid model and drops the entry with an empty name", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: model.id, models: [model, { ...secondModel, name: "" }] }])
  assert.deepEqual(await modelIds(await boot()), [model.id])
})

test("catalog with an unknown default uses its first model", options, async t => {
  const { boot } = await fixture(t, () => [200, { modelId: "gwm_fixture_missing", models: [secondModel, model] }])
  const request = await boot()
  assert.equal(ok(await request("/api/model/default")).data.id, secondModel.id)
  assert.deepEqual(await modelIds(request), [model.id, secondModel.id])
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
