import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startChatHost } from "./host.mjs"

const owner = "org_test:usr_test"
const cellToken = "fixture-cell-token"
const denToken = "fixture-den-token"
const sessionID = "ses_persistentFixture"
const path = "/api/session/" + sessionID
const variant = "ow_persist_" + "3".repeat(24)
const pin = "test-persistent:1:" + "4".repeat(64)
const gateway = "ipr_" + "5".repeat(26)
const modelId = "gwm_" + ["1", "2", "3"].map(n => n.repeat(26)).join("_")
const model = { id: modelId, name: "Fixture", provider: "openai", protocol: "openai-responses", gatewayProviderId: gateway,
  capabilities: { tools: true, reasoning: true }, variants: [{ id: "high", effort: "high" }, { id: "quick", effort: "low" }] }
const scheduled = { id: "longWork", label: "Persistent", protocol: "openai.responses",
  capability: "persistent-reasoning", persistent: { deadline: "24h", clock: true, sleepUntilWake: true },
  appendInstructions: "Keep a log of sources.", maxOutputTokens: 512 }
const plan = { id: "economical", label: "Economical", protocol: "openai.responses", effort: "low",
  maxOutputTokens: 256, appendInstructions: "Check your work." }
const choice = { pin, variant: "ow_behavior_" + "2".repeat(24), label: plan.label, behaviorId: plan.id }
const unsupported = { pin, variant: "ow_behavior_" + "8".repeat(24), label: "Unsupported", behaviorId: "unsupported",
  plan: { ...plan, label: "Unsupported", id: "unsupported", effort: "medium" } }
const gatewayToken = "ow_gw_cc_fixture"
const skip = !process.env.WORKERD_BIN || !process.env.NODE_PATH

function stream(step, output) {
  let seq = 0
  const frame = (type, body) => "event: " + type + "\ndata: " + JSON.stringify({ type, sequence_number: seq++, ...body }) + "\n\n"
  const response = { id: "resp_" + step, object: "response", model: "gpt-6.3-astra", created_at: Math.floor(Date.now() / 1000) }
  let result = frame("response.created", { response: { ...response, status: "in_progress", output: [] } })
  for (const [output_index, item] of output.entries()) {
    const ref = { output_index, item_id: item.id }
    const initial = item.type === "message" ? { content: [] } : item.type === "function_call" ? { arguments: "" } : {}
    result += frame("response.output_item.added", { output_index, item: { ...item, ...initial, status: "in_progress" } })
    if (item.type === "message") {
      result += frame("response.output_text.delta", { ...ref, content_index: 0, delta: item.content[0].text })
    } else if (item.type === "function_call") {
      result += frame("response.function_call_arguments.delta", { ...ref, delta: item.arguments })
      result += frame("response.function_call_arguments.done", { ...ref, arguments: item.arguments })
    }
    result += frame("response.output_item.done", { output_index, item })
  }
  return result + frame("response.completed", { response: { ...response, status: "completed", output,
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } })
}

test("workerd drives one Persistent turn through a native tool, enforces grants and restores ordinary inference",
  { timeout: 65_000, skip }, async t => {
    const root = await mkdtemp(join(tmpdir(), "ow-chat-persistent-"))
    const calls = []
    const actions = ["skill"]
    let enabled = false, disconnects = 0, outage = false, failure
    const extra = { id: "z-ai/glm-5.2", name: "Additional model", protocol: "openai" }
    let added = false
    let skills = 0
    const first = [
      { type: "reasoning_deadline", id: "rd_1", reason: "activated", deadline: new Date(Date.now() + 86_400_000).toISOString() },
      { type: "clock_call", id: "clk_1", call_id: "clock_1" },
      { type: "clock_call_output", id: "out_1", call_id: "clock_1", output: new Date().toISOString() },
      { type: "current_time_reminder", id: "rem_1", current_time: new Date().toISOString() },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "synthetic-encrypted-content" },
      { type: "function_call", id: "fc_1", call_id: "call_skill", name: "cloud_skill_list",
        arguments: JSON.stringify({ query: "fixture" }), status: "completed" },
    ]
    const server = createServer(async (req, res) => {
      const json = body => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
      try {
        assert.equal(req.headers["x-openwork-chat-owner"], owner)
        if (req.url === "/gateway/api/v1/providers/" + gateway + "/responses") {
          assert.equal(req.headers.authorization, "Bearer " + gatewayToken)
          let text = ""
          for await (const chunk of req) text += chunk
          const body = JSON.parse(text)
          assert.equal(body.model, modelId)
          calls.push({ pin: req.headers["x-openwork-persistent"], body })
          res.writeHead(200, { "content-type": "text/event-stream" })
          const action = actions.shift()
          if (action === "hold") {
            res.once("close", () => { disconnects++ })
            return res.write(": waiting\n\n")
          }
          const output = action === "skill" ? first : action === "rest" ? [
            first[0], { type: "function_call", id: "fc_rest", call_id: "call_rest_" + calls.length,
              name: "openwork_rest", arguments: JSON.stringify({ seconds: 60 }), status: "completed" },
          ] : [
            { type: "message", role: "assistant", id: "msg_response_" + calls.length, status: "completed",
              content: [{ type: "output_text", annotations: [], text: "Done." }] },
          ]
          return res.end(stream(calls.length, output))
        }
        assert.equal(req.headers.authorization, "Bearer " + denToken)
        req.resume()
        switch (req.url) {
          case "/v1/internal/cloud-chats/catalog":
            if (outage) return res.writeHead(503).end()
            return json({ modelId, models: [
              enabled ? { ...model, persistent: { pin, variant, scheduled }, behaviors: [{ ...choice, plan }, unsupported] } : model,
              ...(added ? [extra] : []),
            ] })
          case "/v1/internal/cloud-chats/agent/manifest": return json({ version: "sha256:" + "0".repeat(64), tools: [] })
          case "/v1/internal/cloud-chats/computers": return json({ computers: [] })
          case "/v1/internal/cloud-chats/context": return json({ context: "Sample task." })
          case "/v1/internal/cloud-chats/changed": return res.writeHead(204).end()
          case "/v1/internal/cloud-chats/gateway-token": return json({ token: gatewayToken, expiresAt: Date.now() + 300_000 })
          case "/v1/internal/cloud-chats/skills":
            skills++
            return json({ skills: [{ name: "fixture", capability: "skill:fixture", description: "Fixture skill." }] })
          default: assert.fail("Unexpected Den callback " + req.url)
        }
      } catch (cause) {
        failure ??= cause
        res.writeHead(500).end()
      }
    })
    let host
    t.after(async () => {
      await host?.close()
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await rm(root, { recursive: true, force: true })
      if (failure) throw failure
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    host = await startChatHost({ root, env: {
      OPENWORK_CHAT_CATALOG: "1", OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken,
      OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:" + server.address().port, OPENWORK_CHAT_MODEL_ID: modelId,
    } })
    const request = async (route, body, status, method = body ? "POST" : "GET", member = method === "PATCH") => {
      const response = await fetch(host.url + route, {
        method, headers: { authorization: "Bearer " + cellToken, "x-openwork-chat-owner": owner,
          ...(member ? { "x-openwork-chat-surface": "member" } : {}),
          "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12_000),
      })
      const text = await response.text()
      if (failure) throw failure
      if (status) assert.equal(response.status, status, route + " " + text)
      else assert.ok(response.ok, route + " " + text)
      return text ? JSON.parse(text) : undefined
    }
    async function waitFor(predicate) {
      for (let i = 0; i < 120; i++) {
        if (failure) throw failure
        if (await predicate()) return
        await delay(60)
      }
      const messages = await request(path + "/message")
      assert.fail(JSON.stringify({ calls: calls.length, types: messages.data.map(m => [m.type, m.outcome, m.error]) }))
    }
    const variants = async () => (await request("/api/model")).data.find(entry => entry.id === modelId).variants
    const hasAdditionalModel = async () => (await request("/api/model")).data.some(entry => entry.id === extra.id)
    const granted = async () => (await variants()).find(choice => choice.id === variant)
    async function idle(id) {
      const run = (await request("/runs/" + sessionID)).runs.find(entry => entry.messageId === id)
      if (run && ["failed", "cancelled"].includes(run.status)) {
        const events = (await request(path + "/message")).data.filter(entry => entry.type === "idle")
        assert.fail(id + " " + JSON.stringify(events.map(event => [event.outcome, event.error?.message])))
      }
      return run?.status === "completed"
    }
    const turn = { id: "msg_first", text: "Inspect the sample.", modelId, modelVariant: variant }
    await request("/api/session", { id: sessionID, title: "Fixture chat", model: { providerID: "openwork", id: modelId } })
    assert.equal(await granted(), undefined)
    await request(path + "/prompt", turn, 400)
    enabled = true
    assert.deepEqual(await granted(), { id: variant, settings: { openworkPersistent: pin } })
    await request(path + "/prompt", turn)
    await waitFor(() => idle(turn.id))
    assert.equal(calls.length, 2)
    assert.equal(skills, 1)
    for (const call of calls) {
      assert.equal(call.pin, pin)
      assert.equal(call.body.max_output_tokens, 512)
      assert.match(call.body.instructions, /Keep a log of sources\.$/)
      assert.equal(call.body.reasoning.experimental.persistent.deadline, "24h")
      assert.equal(call.body.reasoning.effort, undefined)
      assert.deepEqual(call.body.tools.filter(tool => tool.type === "clock"), [{ type: "clock" }])
      assert.ok(call.body.tools.some(tool => tool.name === "cloud_skill_list"))
    }
    for (const entry of first) assert.deepEqual(calls[1].body.input.find(item => item.id === entry.id), entry, entry.type)
    assert.ok(calls[0].body.tools.some(tool => tool.name === "openwork_rest"))
    assert.equal(calls[1].body.input.filter(item => item.type === "function_call_output").length, 1)
    await request(path + "/prompt", turn)
    await request(path + "/prompt", { ...turn, modelVariant: undefined }, 409)
    assert.equal(calls.length, 2)
    const ordinary = { ...turn, id: "msg_standard", modelVariant: undefined }
    await request(path + "/prompt", ordinary)
    await waitFor(() => idle(ordinary.id))
    assert.equal(calls.length, 3)
    assert.equal(calls[2].pin, undefined)
    assert.equal(calls[2].body.reasoning?.experimental?.persistent, undefined)
    assert.ok(!calls[2].body.tools.some(tool => tool.name === "openwork_rest"))
    actions.push("hold")
    await request(path + "/prompt", { ...turn, id: "msg_interrupt" })
    await waitFor(() => calls.length === 4)
    const queued = { ...turn, id: "msg_pending", delivery: "steer" }
    assert.deepEqual(await request(path + "/prompt", queued), { queued: true, messageId: queued.id, position: 1 })
    added = true
    assert.equal(await hasAdditionalModel(), false)
    assert.equal(disconnects, 0)
    await request(path + "/interrupt", { withdrawInboxIds: [queued.id] })
    await waitFor(() => disconnects === 1)
    await waitFor(hasAdditionalModel)
    const rest = async id => {
      const start = calls.length
      actions.push("rest")
      await request(path + "/prompt", { ...turn, id })
      await waitFor(() => calls.length > start)
      await delay(300)
      assert.equal(calls.length, start + 1)
      assert.equal(calls[start].pin, pin)
    }
    await rest("msg_rest")
    added = false
    assert.equal(await hasAdditionalModel(), true)
    const followup = { ...ordinary, id: "msg_wake", text: "Follow-up content.", delivery: "steer" }
    const receipt = { queued: true, messageId: followup.id, position: 1 }
    assert.deepEqual(await request(path + "/prompt", followup), receipt)
    assert.deepEqual(await request(path + "/prompt", followup), receipt)
    await waitFor(() => idle("msg_rest"))
    await waitFor(() => idle(followup.id))
    assert.equal(calls.length, 7)
    assert.equal(calls[5].pin, pin)
    const wakes = calls[5].body.input.filter(item => item.type === "function_call_output" && item.call_id === "call_rest_5")
    assert.equal(wakes.length, 1)
    assert.match(JSON.stringify(wakes[0].output), /queued for the next turn/)
    assert.ok(!JSON.stringify(calls[5].body).includes(followup.text))
    assert.equal(calls[6].pin, undefined)
    assert.ok(JSON.stringify(calls[6].body).includes(followup.text))
    await waitFor(async () => !await hasAdditionalModel())
    assert.equal((await request(path)).data.model.id, modelId)
    await rest("msg_restStop")
    await request(path + "/interrupt", { withdrawInboxIds: [] })
    await delay(300)
    assert.equal(calls.length, 8)
    actions.push("hold")
    await request(path + "/prompt", { ...turn, id: "msg_revokeActive" })
    await waitFor(() => calls.length === 9)
    await request(path, { title: "New chat" }, 204, "PATCH")
    const before = (await request(path)).data
    assert.equal(before.title, "New chat")
    assert.equal(before.agent ?? "build", "build")
    const revoked = { ...turn, id: "msg_revokeQueued", agent: "plan", delivery: "queue" }
    assert.deepEqual(await request(path + "/prompt", revoked), { queued: true, messageId: revoked.id, position: 1 })
    enabled = false
    await waitFor(() => disconnects === 2)
    await waitFor(async () => (await request("/runs/" + sessionID)).runs.some(run =>
      run.messageId === revoked.id && run.status === "failed"))
    const after = (await request(path)).data
    assert.equal(after.agent, before.agent)
    assert.equal(after.title, before.title)
    assert.equal(calls.length, 9)
    await request(path, { title: "Fixture chat" }, 204, "PATCH")
    assert.equal(await granted(), undefined)
    await request(path + "/prompt", { ...turn, id: "msg_revoked" }, 400)
    enabled = true
    const reboot = { ...turn, id: "msg_reboot" }
    actions.push("hold")
    await request(path + "/prompt", reboot)
    await waitFor(() => calls.length === 10)
    await host.restart()
    assert.deepEqual(await granted(), { id: variant, settings: { openworkPersistent: pin } })
    const interrupted = (await request("/runs/" + sessionID)).runs.find(run => run.messageId === reboot.id)
    assert.equal(interrupted.status, "cancelled")
    assert.equal(interrupted.reason, "cell_restarted")
    await request(path + "/prompt", reboot)
    await delay(250)
    assert.equal(calls.length, 10)
    assert.deepEqual((await variants()).find(entry => entry.id === choice.variant)?.settings?.openworkBehavior, choice)
    assert.equal((await variants()).find(entry => entry.id === unsupported.variant), undefined)
    const brief = { ...turn, id: "msg_economical", modelVariant: choice.variant }
    await request(path + "/prompt", brief)
    await waitFor(() => idle(brief.id))
    assert.equal(calls.length, 11)
    const last = calls.at(-1)
    assert.equal(last.pin, undefined)
    assert.equal(last.body.max_output_tokens, 256)
    assert.equal(last.body.reasoning.effort, "low")
    assert.match(last.body.instructions, /Check your work\.$/)
    assert.ok(!last.body.tools.some(tool => tool.name === "openwork_rest" || tool.type === "clock"))
    outage = true
    await host.restart()
    assert.equal(await granted(), undefined)
    assert.equal((await variants()).find(entry => entry.id === choice.variant), undefined)
    const catalog = await request("/api/model", undefined, 503, "GET", true)
    assert.equal(catalog.error, "cloud_catalog_unavailable")
    assert.equal(catalog.data, undefined)
    for (const [id, modelVariant] of [["msg_offlinePersistent", variant], ["msg_offlineBrief", choice.variant]]) {
      const denied = await request(path + "/prompt", { ...turn, id, modelVariant }, 503)
      assert.equal(denied.error, "cloud_catalog_unavailable")
      assert.equal((await request("/runs/" + sessionID)).runs.some(run => run.messageId === id), false)
    }
    assert.equal(calls.length, 11)
  })
