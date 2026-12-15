import test from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { randomBytes } from "node:crypto"
import { BRANCH, REPOSITORY, RENDER_OWNER_ID, TARGETS } from "../../../../../.github/scripts/production-deploy.mjs"
import { checkBundleSize, fleetConfig, withoutPublicCatalog } from "./bundle.mjs"
import { assertFleet, provisionSpec } from "./render.mjs"
import { callbackRelay, denOrigin } from "./relay.mjs"

const key = () => randomBytes(32).toString("hex")
const org = `org_${"1".repeat(26)}`
const owner = `${org}:usr_${"2".repeat(26)}`
const env = {
  OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_MODEL_ID: `gwm_${"a".repeat(26)}`, OPENWORK_CHAT_CELL_TOKEN: key(),
  OPENWORK_CHAT_DEN_TOKEN: key(), WORKERD_CLUSTER_KEY: key(), CELL_HOST_BUCKET: "s3://fixture/workerd/cloud-chats",
  AWS_ENDPOINT_URL: "https://test.r2.cloudflarestorage.com", AWS_ACCESS_KEY_ID: key(), AWS_SECRET_ACCESS_KEY: key(),
}
const den = {
  id: TARGETS["api-private"].id, name: "api-private", type: "private_service", repo: REPOSITORY, suspended: "not_suspended",
  ownerId: RENDER_OWNER_ID, environmentId: "evm-test", branch: BRANCH, serviceDetails: { url: "api-private-test:10000", region: "virginia" },
}

test("omit only the hosted SDK's public catalog and reserve space for the deployment envelope", () => {
  const data = `var snapshot_default = '{"meta":{"models":{}}}';`
  const label = "// src/models-dev/snapshot.txt\n"
  assert.equal(withoutPublicCatalog(data), data)
  assert.equal(withoutPublicCatalog(`${label}${data}\ndecode(snapshot_default)`), `${label}var snapshot_default = '{}';\ndecode(snapshot_default)`)
  checkBundleSize(15 * 1024 * 1024)
  assert.throws(() => checkBundleSize(16 * 1024 * 1024), /15 MiB/)
})

test("only the worker verifier is published, never the service or bucket credentials", () => {
  const bundle = fleetConfig(env)
  assert.match(bundle.vars.OPENWORK_CHAT_CELL_DIGEST, /^[a-f0-9]{64}$/)
  for (const [name, value] of Object.entries(env)) if (!name.endsWith("_ID") || name.startsWith("AWS")) assert.ok(!JSON.stringify(bundle).includes(value))
  assert.throws(() => fleetConfig({ ...env, OPENWORK_CHAT_CELL_TOKEN: "" }))
})

test("provision only a private two-node fleet in Den's environment, on its own storage prefix", () => {
  const spec = provisionSpec(den, env)
  assert.equal(spec.serviceDetails.numInstances, 2)
  assert.equal(spec.serviceDetails.plan, "1c-2g")
  assert.equal(spec.type, "private_service")
  assert.equal(spec.autoDeployTrigger, "off")
  assert.ok(!JSON.stringify(spec).includes(env.OPENWORK_CHAT_CELL_TOKEN))
  const service = { ...spec, id: "srv-test", suspended: "not_suspended", serviceDetails: { ...spec.serviceDetails, url: "chat-workerd-test:10000" } }
  assert.equal(assertFleet(service, den), service)
  for (const wrong of [{ type: "web_service" }, { repo: "other" }, { ownerId: "other" }, { environmentId: "other" }, { name: "artifact-workerd" }]) {
    assert.throws(() => assertFleet({ ...service, ...wrong }, den))
    assert.throws(() => provisionSpec({ ...den, ...wrong, ...(wrong.environmentId ? { environmentId: "" } : {}) }, env))
  }
  assert.throws(() => provisionSpec(den, { ...env, CELL_HOST_BUCKET: "s3://fixture/workerd/artifact-storage" }))
  assert.throws(() => denOrigin("api-private.example.org:10000"))
})

test("relay forwards only the four chat callbacks and keeps member attribution and streaming", async t => {
  const calls = []
  const relay = callbackRelay({ origin: denOrigin(den.serviceDetails.url), org, token: env.OPENWORK_CHAT_DEN_TOKEN, request: async (url, init) => {
    calls.push(url)
    assert.equal(init.headers["x-openwork-chat-owner"], owner)
    assert.ok(init.headers.authorization === `Bearer ${env.OPENWORK_CHAT_DEN_TOKEN}`)
    assert.equal(init.redirect, "manual")
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream", "set-cookie": "test" } })
  } })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  const address = `http://127.0.0.1:${relay.address().port}/v1/internal/cloud-chats`
  const headers = { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }
  for (const input of [{}, { origin: "https://example.org" }, { "x-openwork-chat-owner": "other" }, { authorization: "unexpected" }]) {
    const result = await fetch(`${address}/computers`, { headers: Object.keys(input).length ? { ...headers, ...input } : {} })
    assert.equal(result.status, 403)
  }
  for (const path of ["/computers?x=1", "/other", "/execute"]) assert.equal((await fetch(address + path, { headers })).status, 403)
  assert.equal(calls.length, 0)
  const stream = await fetch(`${address}/chat/completions`, { method: "POST", headers, body: "{}" })
  assert.equal(stream.headers.get("set-cookie"), null)
  assert.equal(await stream.text(), "data: [DONE]\n\n")
  assert.deepEqual(calls, ["http://api-private-test:10000/v1/internal/cloud-chats/chat/completions"])
})
