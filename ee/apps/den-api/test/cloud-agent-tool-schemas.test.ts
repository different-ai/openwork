import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport } from "@modelcontextprotocol/server"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import ts from "typescript"
import { z } from "zod"
import { OpenWorkAnthropicToolSchema } from "../../../../apps/server/src/opencode-plugins/openwork-anthropic-tool-schema.js"
import { MAX_SCHEMA_SIZE_BOUND, providerSchemaProblems } from "../../../../apps/server/src/opencode-plugins/provider-safe-tool-schema.js"
import { createAgentMcpServer } from "../src/mcp/agent-server.js"
import { registerAppBuilderTools } from "../src/mcp/app-builder-tools.js"
import { registerAgentSkillTools } from "../src/mcp/skill-created-app.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../src/mcp/scopes.js"
import { classifyCloudAgentTool } from "../src/remote-sessions/cloud-agent-policy.js"
import { createCloudAgentTools } from "../src/remote-sessions/cloud-agent-tools.js"

const toolNames = ["create_app", "create_skill", "execute_capability", "prepare_app", "read_app", "search_capabilities", "update_app", "update_skill"]

function registerCapabilityInputs(server: ReturnType<typeof createAgentMcpServer>, unexpected: () => never) {
  const file = ts.createSourceFile("agent.ts", readFileSync(new URL("../src/mcp/agent.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true)
  const names = new Map([
    ["SEARCH_CAPABILITIES_TOOL_NAME", "search_capabilities"],
    ["EXECUTE_CAPABILITY_TOOL_NAME", "execute_capability"],
  ])
  let searchType: string | undefined
  const inputs = new Map<string, string>()
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "searchCapabilityTypeSchema") {
      searchType = node.initializer?.getText(file)
    }
    if (ts.isCallExpression(node) && node.expression.getText(file) === "server.registerTool") {
      const [binding, options] = node.arguments
      const name = names.get(binding?.getText(file) ?? "")
      if (name && options && ts.isObjectLiteralExpression(options)) {
        const input = options.properties.find(property => property.name?.getText(file) === "inputSchema")
        assert.ok(input && ts.isPropertyAssignment(input), `${name} registration has no input schema`)
        inputs.set(name, input.initializer.getText(file))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(searchType)
  assert.equal(inputs.size, names.size)
  const evaluation = { filename: file.fileName, timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } }
  const searchCapabilityTypeSchema: unknown = runInNewContext(searchType, { z }, evaluation)
  for (const [name, expression] of inputs) {
    const inputSchema: unknown = runInNewContext(expression, { z, searchCapabilityTypeSchema, appServersEnabled: true }, evaluation)
    assert.ok(inputSchema instanceof z.ZodObject, `${name} is not a Zod object`)
    server.registerTool(name, { inputSchema }, unexpected)
  }
}

test("Den's manifest tools satisfy Desktop provider and Claude input rules", async t => {
  const capture = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, _init?: RequestInit) => new Response())
  await OpenWorkAnthropicToolSchema()
  t.after(() => capture.mock.restore())
  const violations = new Set<string>()
  for (const storage of [true, false]) {
    const server = createAgentMcpServer({ appServers: true, nativeEvents: true, skillsExtension: true })
    const client = new Client({ name: "cloud-agent-schema-safety", version: "1.0.0" })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const unexpected = () => assert.fail("Listing tools must not execute a tool")
    registerCapabilityInputs(server, unexpected)
    registerAgentSkillTools({ server, create: unexpected, update: unexpected })
    registerAppBuilderTools({
      server, storage, scopes: new Set([DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE]),
      service: { prepare: unexpected, create: unexpected, update: unexpected, read: unexpected },
      publicOrigin: "https://example.test", notifyCatalogChanged: () => {},
    })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const bridge = createCloudAgentTools({
        classify: classifyCloudAgentTool, appMcpServersEnabled: true,
        memberIsCurrent: unexpected, readArtifactPublication: unexpected,
        dispatch: async (_actor, rpc) => {
          assert.equal(rpc.method, "tools/list")
          return client.listTools(rpc.params)
        },
      })
      const manifest = await bridge.manifest({
        organizationId: createDenTypeId("organization"), userId: createDenTypeId("user"), memberId: createDenTypeId("member"),
      })
      assert.deepEqual(manifest.tools.map(tool => tool.name).sort(), toolNames)
      for (const { name, inputSchema } of manifest.tools) {
        const problems = new Set(providerSchemaProblems(inputSchema))
        if (inputSchema.type !== "object") problems.add("top-level type must be object")
        for (const keyword of ["anyOf", "oneOf", "allOf", "enum", "not"]) {
          if (Object.hasOwn(inputSchema, keyword)) problems.add(`top-level ${keyword}`)
        }
        const bytes = Buffer.byteLength(JSON.stringify(inputSchema))
        if (bytes >= MAX_SCHEMA_SIZE_BOUND) problems.add(`serialized size ${bytes} bytes must be below ${MAX_SCHEMA_SIZE_BOUND}`)
        const body = JSON.stringify({ tools: [{ name, input_schema: inputSchema }] })
        await fetch("https://example.test", { headers: { "anthropic-version": "2023-06-01" }, body, method: "POST" })
        if (capture.mock.calls.at(-1)?.arguments[1]?.body !== body) problems.add("Desktop Claude sanitizer rewrites the input schema")
        for (const problem of problems) violations.add(`${name}: ${problem}`)
      }
    } finally {
      await client.close()
      await server.close()
    }
  }
  assert.deepEqual([...violations], [])
})
