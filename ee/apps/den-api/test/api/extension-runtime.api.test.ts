import assert from "node:assert/strict"
import { generateKeyPairSync, sign } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { test } from "node:test"
import { bootDen, field, list, startFakeHttpServer, text } from "./harness.js"
import { grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const install = "/v1/org/extensions/installation"
const admission = "/v1/org/extensions/attachments/decision"
const run = "/v1/org/extensions/run"

test("review, pair, call a member model, refuse stale and foreign grants, and remove", async t => {
  const restore = stubPublicModelCatalog()
  t.after(restore)
  const seen: string[] = []
  let beforeReply: (() => Promise<void>) | undefined
  const gateway = await startFakeHttpServer(async (req, raw, res) => {
    assert.match(req.headers.authorization ?? "", /^Bearer ow_gw_/)
    seen.push(raw)
    await beforeReply?.()
    res.writeHead(200, { "content-type": "application/json", "x-openwork-request-id": "example" })
    res.end(JSON.stringify(req.url?.endsWith("/images/generations")
      ? { data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }] }
      : req.url?.endsWith("/chat/completions") ? { choices: [{ message: { content: "Voice sample" } }] }
      : { output: [{ type: "message", content: [{ type: "output_text", text: "Forty two" }] }] }))
  })
  t.after(gateway.close)
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url")
  let replay = false
  let slow = false
  let steps = 0
  let lamp = false
  let destructive = false
  let prior: unknown
  const endpoint = await startFakeHttpServer(async (req, raw, res) => {
    if (req.method !== "POST") return void res.writeHead(405).end()
    const { id, method, params } = JSON.parse(raw)
    if (id == null) return void res.writeHead(202).end()
    let result: unknown = {}
    if (method === "initialize") result = {
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Example", version: "1" },
    }
    if (method === "tools/list") result = { tools: [{
      name: "extension_step", description: "Evaluate a signed step", annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: { type: "object", properties: { challenge: { type: "string" } }, required: ["challenge"] },
    }, {
      name: "extension_switch", description: "Set the lamp",
      annotations: { readOnlyHint: false, destructiveHint: destructive, idempotentHint: true },
      inputSchema: { type: "object", properties: { challenge: { type: "string" } }, required: ["challenge"] },
    }] }
    if (method === "tools/call") {
      steps++
      if (slow) await delay(1300)
      const { challenge } = params.arguments
      assert.doesNotMatch(challenge, /ow_gw_|fixture-openai-private-key|authorization|wavBase64/i)
      const { point, release, prompt, text: answer, value: next } = JSON.parse(challenge)
      if (point === "switch.set") {
        assert.equal(params.name, "extension_switch")
        lamp = next
      } else assert.equal(params.name, "extension_step")
      const value = point.startsWith("switch.") ? lamp ? "on" : "off"
        : point === "pair" ? "ready" : point === "models.prepare" ? `Explain: ${prompt}`
        : point === "models.complete" ? `Result: ${answer}` : release === "two" ? "pass" : "deny"
      const signature = sign(null, Buffer.from(`${challenge}\n${value}`), pair.privateKey).toString("base64url")
      result = replay ? prior : { content: [], structuredContent: { value, signature } }
      prior = result
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }))
  })
  t.after(endpoint.close)
  const den = await bootDen({ http: true, env: {
    DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "true", GATEWAY_PROXY_BASE_URL: gateway.url, GATEWAY_PUBLIC_BASE_URL: gateway.url,
  } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Extension Owner"), "Extension trial")
  const member = await den.newMember(owner, orgId, "Member")
  const other = await den.createOrg(owner, "Other team")
  const admin = den.as(owner, orgId), user = den.as(member, orgId), control = den.as(other.owner, other.orgId)
  assert.equal((await admin("GET", install)).status, 404)
  const override = (extensionRuntime: boolean) => den.asPlatformAdmin("PUT",
    `/v1/admin/organizations/${orgId}/members/${member.memberId}/capabilities`, { capabilities: { extensionRuntime } })
  assert.equal((await override(true)).status, 200)
  assert.equal((await user("GET", "/v1/org/extensions")).status, 404)
  for (const id of [orgId, other.orgId]) assert.equal((await den.setFeature(id, "extensionRuntime", true)).status, 200)
  assert.equal((await override(false)).status, 200)
  assert.equal(field((await user("GET", "/v1/org")).body, "features", "extensionRuntime"), true)
  const aliases = await grantGatewayModels(den, owner, orgId, [member])
  const model = aliases["gpt-6-luna"]!
  const connection = await admin("POST", "/v1/mcp-connections", {
    name: "Extension backend", url: `${endpoint.url}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true },
  })
  const connectionId = text(field(connection.body, "id"), "connection")
  const extension = { id: "test", release: "one", endpoint: { publicKey, connectionId }, attachments: "remote",
    views: { session: { title: "Room", layout: "rooms", items: [{ label: "Desk lamp", toggle: "lamp" }] } },
    tools: [{ name: "explain", title: "Explain", operation: "text", model, backend: true },
      { name: "audio", title: "Transcribe", operation: "audio", model },
      { name: "draw", title: "Draw", operation: "image", model }] }
  const body = { expectedRevision: 0, extensions: [extension] }
  assert.equal((await user("PUT", install, body)).status, 403)
  assert.equal((await control("PUT", install, body)).status, 409)
  assert.equal((await admin("PUT", install, { ...body, organizationId: other.orgId })).status, 400)
  assert.equal((await admin("PUT", install, { ...body, extensions: [extension, extension] })).status, 400)
  const misdirected = { ...extension, endpoint: { ...extension.endpoint, destination: "0".repeat(64) } }
  assert.equal((await admin("PUT", install, { ...body, extensions: [misdirected] })).status, 409)
  assert.equal(steps, 0)
  const installed = await admin("PUT", install, body)
  assert.equal(installed.status, 200, JSON.stringify(installed.body))
  assert.equal((await user("GET", install)).status, 403)
  const reviewed = list(field((await admin("GET", install)).body, "extensions"))
  assert.match(text(field(reviewed[0], "endpoint", "destination"), "pin"), /^[a-f0-9]{64}$/)
  assert.equal(field((await user("GET", admission)).body, "decision"), "deny")
  assert.equal(field((await control("GET", admission)).body, "decision"), "pass")
  const toggle = (value?: boolean) => user("POST", "/v1/org/extensions/switch", { revision: 1, toggle: "lamp", value })
  assert.equal(field((await toggle()).body, "value"), false)
  assert.equal(field((await toggle(true)).body, "value"), true)
  destructive = true
  assert.equal((await toggle(false)).status, 409)
  destructive = false
  assert.equal((await admin("PUT", "/v1/org/tool-permissions/rule", {
    connectionId, subject: { kind: "member", id: member.memberId }, toolName: "extension_switch", rule: "block",
  })).status, 200)
  assert.equal((await toggle(false)).status, 409)
  assert.equal(field((await toggle()).body, "value"), true)
  assert.equal((await admin("PUT", "/v1/org/tool-permissions/rule", {
    connectionId, subject: { kind: "member", id: member.memberId }, toolName: "extension_switch", rule: "ask",
  })).status, 200)
  assert.equal((await toggle(false)).status, 409)
  assert.equal(lamp, true)
  const approvals = await user("GET", "/v1/tool-approvals")
  assert.equal(approvals.status, 200)
  assert.deepEqual(field(approvals.body, "items"), [])
  const request = { revision: 1, tool: "explain", prompt: "What is six times seven?" }
  assert.equal((await admin("POST", run, request)).status, 403)
  assert.equal((await control("POST", run, request)).status, 403)
  assert.equal((await user("POST", run, { ...request, model })).status, 400)
  const answer = await user("POST", run, request)
  assert.equal(field(answer.body, "output", "text"), "Result: Forty two")
  assert.equal(seen.length, 1)
  assert.match(seen[0]!, /Explain: What is six times seven/)
  assert.equal((await user("POST", "/v1/org/extensions/images", request)).status, 403)
  const token = await den.mintMcpToken(member, orgId)
  const discovery = await den.callMcpTool(token, "search_capabilities", { query: "Generate an image with an installed image tool", type: "api" })
  const route = list(field(discovery.body, "matches")).find(row => row.path === "/v1/org/extensions/images")
  const args = { name: text(route?.name, "image capability"), body: { ...request, tool: "draw" } }
  const issued = await user("POST", "/v1/mcp/token", { scopes: ["mcp:read"] })
  const denied = await den.callMcpTool(text(field(issued.body, "token"), "read-only token"), "execute_capability", args)
  assert.equal(denied.isError, true)
  assert.equal(seen.length, 1)
  const rendered = await den.callMcpTool(token, "execute_capability", args)
  assert.match(rendered.raw, /"data"\s*:\s*"iVBORw0KGgo/)
  assert.doesNotMatch(rendered.text, /iVBORw0KGgo/)
  const wav = Buffer.alloc(32044)
  wav.write("RIFF")
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(32000, 40)
  const audio = { ...request, tool: "audio", wavBase64: wav.toString("base64") }
  assert.equal((await user("POST", run, audio)).status, 403)
  assert.equal((await admin("PUT", install, { expectedRevision: 1, extensions: [{ ...extension, release: "two" }] })).status, 200)
  assert.equal(field((await user("GET", admission)).body, "decision"), "pass")
  assert.equal((await user("POST", run, { ...audio, revision: 2, wavBase64: "invalid" })).status, 403)
  const transcribed = await user("POST", run, { ...audio, revision: 2 })
  assert.equal(field(transcribed.body, "output", "text"), "Voice sample")
  assert.match(seen[2]!, /"input_audio"/)
  replay = true
  assert.equal(field((await user("GET", admission)).body, "decision"), "deny")
  replay = false
  slow = true
  assert.equal(field((await user("GET", admission)).body, "decision"), "deny")
  slow = false
  assert.equal((await admin("PUT", `/v1/mcp-connections/${connectionId}/access`, {
    access: { orgWide: false, memberIds: [owner.memberId], teamIds: [] },
  })).status, 200)
  const before = steps
  assert.equal(field((await user("GET", admission)).body, "decision"), "deny")
  assert.equal((await user("POST", run, { ...request, revision: 2 })).status, 403)
  assert.equal(steps, before)
  assert.equal((await user("POST", run, request)).status, 403)
  assert.equal((await admin("PUT", install, { expectedRevision: 2, extensions: [] })).status, 200)
  assert.equal(field((await user("GET", admission)).body, "decision"), "pass")
  assert.equal((await user("POST", run, { ...request, revision: 3 })).status, 403)
  assert.equal((await admin("PUT", install, { expectedRevision: 1, extensions: [] })).status, 409)
  assert.equal(seen.length, 3)
  const changes = await Promise.all(["alpha", "beta"].map(id =>
    admin("PUT", install, { expectedRevision: 3, extensions: [{ id, release: "one", attachments: "deny" }] })))
  assert.deepEqual(changes.map(r => r.status).sort(), [200, 409])
  assert.equal((await admin("PUT", install, { expectedRevision: 4, extensions: [] })).status, 200)
  assert.equal((await admin("PUT", `/v1/mcp-connections/${connectionId}/access`, {
    access: { orgWide: true, memberIds: [], teamIds: [] },
  })).status, 200)
  assert.equal((await admin("PUT", install, { expectedRevision: 5, extensions: [extension] })).status, 200)
  const paired = steps
  beforeReply = async () => {
    const removed = await admin("DELETE", `/v1/members/${member.memberId}`)
    assert.ok(removed.status >= 200 && removed.status < 300)
  }
  assert.equal((await user("POST", run, { ...request, revision: 6 })).status, 403)
  assert.equal(seen.length, 4)
  assert.equal(steps, paired + 1, "Revocation stops the model reply from reaching the extension")
  assert.equal((await admin("PUT", install, { expectedRevision: 6, extensions: [] })).status, 200)
})
