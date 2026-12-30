import { createServer } from "node:http"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import assert from "node:assert/strict"
import { test } from "node:test"
import { readJson } from "../../../../packages/module-host/index.mjs"
import { setup } from "./setup.mjs"

const action = "dictation.transcribe@1"
const clip = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(60)]).toString("base64")
const input = { clip }
const providerId = "ipr_example"
const model = "gwm_voice_example"
const actor = "sales"
const organizationId = "team"

async function service(t) {
  const key = "ow_gw_" + randomUUID()
  const token = randomUUID()
  const log = []
  const member = { userId: actor }
  const features = { openworkModules: true }
  const models = [{ id: model, config: { modalities: { input: ["audio"], output: ["text"] } } }]
  const config = {}
  const answer = { text: "Test note" }
  const server = createServer(async (req, res) => {
    try {
      const reply = obj => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(obj))
      if (req.method === "GET" && req.headers.authorization === "Bearer " + token && req.headers["x-openwork-org-id"] === organizationId) {
        if (req.url === "/v1/org?view=settings") return reply({ organization: { id: organizationId }, currentMember: member, features })
        if (req.url === "/v1/inference-providers/" + providerId + "/connect") {
          return reply({ inferenceProvider: { id: providerId, models, providerConfig: config, apiKey: key } })
        }
      }
      if (req.method === "POST" && req.url === "/api/v1/providers/" + providerId + "/chat/completions" && req.headers.authorization === "Bearer " + key) {
        log.push(await readJson(req))
        return reply({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer.text } }] })
      }
      res.writeHead(403).end()
    } catch { res.writeHead(400).end() }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = "http://127.0.0.1:" + server.address().port
  config.api = origin + "/api/v1/providers/" + providerId
  const scope = { denOrigin: origin, organizationId, userId: actor }
  const denVoice = { gatewayOrigin: origin, providerId, model, token }
  const host = await setup({ actor, scope, denVoice })
  t.after(host.close)
  return { host, log, member, features, models, config, key, token, answer, denVoice, scope }
}

test("only a verified member and an approved audio alias can submit a clip", async t => {
  const { host, log, member, features, models, config } = await service(t)
  await assert.rejects(host.invoke("gateway.voice@1", { media: clip }), { code: "unavailable" })
  await assert.rejects(host.invoke(action, { clip, model: "other" }), { code: "invalid" })
  member.userId = "other"
  await assert.rejects(host.invoke(action, input), { code: "wrong_member" })
  member.userId = actor
  features.openworkModules = false
  await assert.rejects(host.invoke(action, input), { code: "wrong_member" })
  features.openworkModules = true
  models[0].config.modalities.input = ["text"]
  await assert.rejects(host.invoke(action, input), { code: "gateway_route" })
  models[0].config.modalities.input = ["audio"]
  config.api += "/unreviewed"
  await assert.rejects(host.invoke(action, input), { code: "gateway_route" })
  assert.equal(log.length, 0)
})

test("keep credentials server-side and refuse a second billable dispatch with the same request id", async t => {
  const { host, log, answer, key, token } = await service(t)
  assert.ok(!JSON.stringify(host.binding).includes(token))
  const reply = await host.invoke(action, input, "once")
  assert.equal(reply.text, "Test note")
  await assert.rejects(host.invoke(action, input, "once"), { code: "already_submitted" })
  assert.deepEqual(log, [{
    model, stream: false, messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { format: "webm", data: clip } }] }],
  }])
  answer.text = key
  await assert.rejects(host.invoke(action, input), { code: "gateway_response" })
  answer.text = token
  await assert.rejects(host.invoke(action, input), { code: "gateway_response" })
  await assert.rejects(host.usage(), { code: "missing_permission" })
})

test("a Gateway binding cannot be combined with an anonymous or fallback recognizer", async t => {
  const { denVoice, scope } = await service(t)
  await assert.rejects(setup({ denVoice }), { code: "invalid_voice_binding" })
  await assert.rejects(setup({ denVoice, scope, actor, fixture: async () => ({}) }), { code: "invalid_voice_binding" })
  await assert.rejects(setup({ denVoice: { ...denVoice, gatewayOrigin: "http://untrusted.invalid" }, scope, actor }), { code: "invalid" })
})
