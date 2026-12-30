import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { MAX_SCHEMA_SIZE_BOUND, providerSchemaProblems } from "../../../../apps/server/src/opencode-plugins/provider-safe-tool-schema.ts"
import { startChatHost } from "./host.mjs"
import { startTestModel } from "./test-model.mjs"

const inputSchema = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false }
const manifest = {
  version: `sha256:${"a".repeat(64)}`,
  tools: ["create_app", "create_skill", "execute_capability", "prepare_app", "read_app", "search_capabilities", "update_app", "update_skill"].map(name => ({
    name, title: "Fixture tool", description: "Fixture tool", inputSchema,
    effect: ["create_app", "update_app", "create_skill", "update_skill"].includes(name) ? "write" : "read",
  })),
}

test("every Cloud Build tool sent to the model satisfies Desktop provider and Claude input rules", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-tool-schema-safety-"))
  const { promise: request, resolve: capture } = Promise.withResolvers()
  let model, host, den
  t.after(async () => {
    try {
      await host?.close()
    } finally {
      try {
        den?.closeAllConnections()
        if (den?.listening) await new Promise(resolve => den.close(resolve))
        await model?.close()
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  })
  model = await startTestModel({ onRequest: capture })
  den = createServer((req, res) => {
    if (req.url === "/v1/internal/cloud-chats/agent/manifest") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(manifest))
    } else if (req.url === "/v1/internal/cloud-chats/context") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ context: "Tool schema fixture" }))
    } else {
      res.writeHead(404).end()
    }
  }).listen(0, "127.0.0.1")
  await once(den, "listening")
  const cellToken = "fixture-cell-token"
  host = await startChatHost({ root, env: {
    OPENWORK_CHAT_CELL_TOKEN: cellToken,
    OPENWORK_CHAT_DEN_TOKEN: "fixture-den-token",
    OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${den.address().port}`,
    OPENWORK_CHAT_MODEL_URL: model.url,
    OPENWORK_CHAT_MODEL_ID: "local-test",
    OPENWORK_CHAT_MODEL_KEY: "fixture-model-key",
  } })
  async function api(path, method, body) {
    const response = await fetch(`${host.url}${path}`, {
      method, body: JSON.stringify(body), signal: t.signal,
      headers: { authorization: `Bearer ${cellToken}`, "x-openwork-chat-owner": "org_fixture:usr_fixture", "content-type": "application/json" },
    })
    const data = await response.json()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(data)}`)
    return data
  }
  const id = "ses_toolschemasafety"
  const session = `/api/session/${id}`
  await api("/api/session", "POST", { id, title: "Tool schema safety" })
  await api(`${session}/prompt`, "POST", { id: "msg_toolschemasafety", agent: "build", text: "Reply with a short greeting." })
  const { tools } = await request
  const descriptors = tools.map(tool => tool.function)
  const names = descriptors.map(tool => tool.name)
  for (const name of ["shell", "read", "write", "edit", "glob", "grep", "cloud_connector_search", "cloud_connector_read", "cloud_connector_act",
    "cloud_skill_list", "cloud_skill_get", "question", "subagent", "run_script", ...manifest.tools.map(tool => tool.name)]) {
    assert.ok(names.includes(name), `Missing tool from the real Cloud model request: ${name}`)
  }
  const violations = []
  for (const { name, parameters: schema } of descriptors) {
    const problems = new Set(providerSchemaProblems(schema))
    if (schema?.type !== "object") problems.add("top-level type must be object")
    for (const keyword of ["anyOf", "oneOf", "allOf", "enum", "not"]) {
      if (schema && Object.hasOwn(schema, keyword)) problems.add(`top-level ${keyword}`)
    }
    if (schema) {
      const bytes = Buffer.byteLength(JSON.stringify(schema))
      if (bytes >= MAX_SCHEMA_SIZE_BOUND) problems.add(`serialized size ${bytes} bytes must be below ${MAX_SCHEMA_SIZE_BOUND}`)
    }
    for (const problem of problems) violations.push(`${name}: ${problem}`)
  }
  assert.deepEqual(violations, [])
})
