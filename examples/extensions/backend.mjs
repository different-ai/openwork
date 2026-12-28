// Node 22+. One private, loopback-only MCP endpoint per organization.
import { createServer } from "node:http"
import { generateKeyPairSync, sign } from "node:crypto"
import { createInterface } from "node:readline"

// Edit this function. The runtime resolves the member's reviewed model in OpenWork.
async function explain(question, models) {
  const answer = await models.generate(
    `Answer in one short sentence using this manual: Export is in File > Export. ` +
    `Projects are under Library. Question: ${question}`,
  )
  return `Studio guide: ${answer.trim()}`
}

const [organization, port = "4982"] = process.argv.slice(2)
if (!/^org_[a-z0-9]{26}$/.test(organization)) throw new Error("Pass your test organization id and an optional port.")
const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const pending = new Map()
let lamp = false

function run(step) {
  if (step.version !== 1 || step.organization !== organization || step.extension !== "studio"
      || !["one", "two"].includes(step.release)) throw new Error("Unrecognized installation")
  switch (step.point) {
    case "pair": return "ready"
    case "attachments.add": return step.release === "one" ? "deny" : "pass"
    case "switch.read":
    case "switch.set":
      if (step.toggle !== "desk-lamp") throw new Error("Unknown switch")
      if (step.point === "switch.set") {
        if (typeof step.value !== "boolean") throw new Error("Expected a desired state")
        lamp = step.value
      }
      return lamp ? "on" : "off"
  }
  if (step.tool !== "guide" || typeof step.invocation !== "string") throw new Error("Unknown tool")
  const key = JSON.stringify([step.endpoint, step.release, step.revision, step.invocation])
  if (step.point === "models.prepare" && !pending.has(key) && pending.size < 32) {
    const request = Promise.withResolvers()
    const response = Promise.withResolvers()
    const result = explain(step.prompt, {
      generate(prompt) {
        if (!request.resolve) throw new Error("Only one call per invocation")
        request.resolve(prompt)
        request.resolve = null
        return response.promise
      },
    })
    result.catch(request.reject)
    const expiry = setTimeout(() => {
      pending.delete(key)
      response.reject(new Error("Model request expired"))
    }, 95000).unref()
    pending.set(key, { result, response, expiry })
    return request.promise
  }
  const call = pending.get(key)
  if (step.point !== "models.complete" || !call) throw new Error("No pending request")
  pending.delete(key)
  clearTimeout(call.expiry)
  call.response.resolve(step.text)
  return call.result
}

const tools = ["extension_step", "extension_switch"].map(name => ({
  name, description: name === "extension_step" ? "Evaluate a studio extension request" : "Set the simulated desk lamp",
  inputSchema: { type: "object", properties: { challenge: { type: "string" } }, required: ["challenge"], additionalProperties: false },
  annotations: { readOnlyHint: name === "extension_step", destructiveHint: false, idempotentHint: name === "extension_switch" },
}))
const server = createServer(async (req, res) => {
  if (req.url !== "/mcp" || req.headers.origin || req.method !== "POST") return res.writeHead(405).end()
  try {
    let raw = ""
    req.setEncoding("utf8")
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 256000) return res.writeHead(413).end()
    }
    const { method, params, id } = JSON.parse(raw)
    if (id == null) return res.writeHead(202).end()
    const send = payload => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }))
    if (method === "initialize") return send({ result: {
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Studio", version: "1" },
    } })
    if (method === "tools/list") return send({ result: { tools } })
    if (method === "ping") return send({ result: {} })
    if (method !== "tools/call") return send({ error: { code: -32601, message: "Method not found" } })
    const { challenge } = params.arguments
    const step = JSON.parse(challenge)
    if (params.name !== (step.point === "switch.set" ? "extension_switch" : "extension_step")) throw new Error("Wrong tool")
    const value = await run(step)
    const signature = sign(null, Buffer.from(`${challenge}\n${value}`), privateKey).toString("base64url")
    console.log(JSON.stringify({ point: step.point, revision: step.revision, fields: Object.keys(step) }))
    send({ result: { content: [], structuredContent: { value, signature } } })
  } catch {
    res.writeHead(400).end()
  }
})
server.listen(Number(port), "127.0.0.1", () => console.log(JSON.stringify({
  port: server.address().port, pid: process.pid, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
})))
createInterface({ input: process.stdin }).on("close", () => server.close())
