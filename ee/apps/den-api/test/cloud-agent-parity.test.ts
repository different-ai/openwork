import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport } from "@modelcontextprotocol/server"
import ts from "typescript"
import { createAgentMcpServer } from "../src/mcp/agent-server.js"
import { registerAppBuilderTools } from "../src/mcp/app-builder-tools.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../src/mcp/scopes.js"
import { classifyCloudAgentTool, CLOUD_AGENT_TOOL_POLICY } from "../src/remote-sessions/cloud-agent-policy.js"

const mcpRoot = resolve(import.meta.dirname, "../src/mcp")
const modules = new Map<string, ts.SourceFile>()
function source(path: string) {
  let file = modules.get(path)
  if (!file) {
    file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
    modules.set(path, file)
  }
  return file
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

function definition(file: ts.SourceFile, name: string): ts.Node | undefined {
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement
    if (ts.isVariableStatement(statement)) {
      const variable = statement.declarationList.declarations.find((decl) => decl.name.getText() === name)
      if (variable) return variable.initializer
    }
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings
      const specifier = statement.moduleSpecifier.text
      if (!specifier.startsWith(".") || !bindings || !ts.isNamedImports(bindings)) continue
      const imported = bindings.elements.find((item) => item.name.text === name)
      if (imported) return definition(source(resolve(dirname(file.fileName), specifier.replace(/\.js$/, ".ts"))), imported.propertyName?.text ?? name)
    }
  }
}

function namesFor(expression: ts.Node | undefined, registration: ts.Node, local: ReadonlyMap<string, ts.Expression>): string[] {
  if (expression && ts.isStringLiteralLike(expression)) return [expression.text]
  if (expression && ts.isIdentifier(expression)) {
    return namesFor(local.get(expression.text) ?? definition(expression.getSourceFile(), expression.text), registration, local)
  }
  if (expression && ts.isConditionalExpression(expression)) {
    return [...namesFor(expression.whenTrue, registration, local), ...namesFor(expression.whenFalse, registration, local)]
  }
  if (expression && ts.isTemplateExpression(expression) && expression.templateSpans.length === 2
    && expression.templateSpans[1]?.expression.getText() === "input.view.id") {
    const [kind, id] = expression.templateSpans
    return namesFor(kind!.expression, registration, local).map((name) => `${expression.head.text}${name}${kind!.literal.text}*${id!.literal.text}`)
  }
  assert.fail(`Cannot resolve MCP tool registration ${registration.getText().split("\n")[0]}: ${expression?.getText() ?? "no name"}`)
}

function directRemoteSessionNames(call: ts.CallExpression) {
  const tools = definition(call.getSourceFile(), call.expression.getText())
  assert.ok(tools, "Cannot resolve the remote-session direct tool factory")
  let actions: string[] | undefined
  let names: ts.TemplateExpression | undefined
  walk(tools, (node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === "listRemoteSessionCapabilities") {
      const list = definition(node.getSourceFile(), node.expression.getText())
      assert.ok(list)
      const definitions = definition(list.getSourceFile(), "REMOTE_SESSION_DEFINITIONS")
      assert.ok(definitions && ts.isArrayLiteralExpression(definitions))
      actions = definitions.elements.map((entry) => {
        assert.ok(ts.isObjectLiteralExpression(entry), entry.getText())
        const action = entry.properties.find((property) => property.name?.getText() === "action")
        assert.ok(action && ts.isPropertyAssignment(action), `Missing action in ${entry.getText()}`)
        return namesFor(action.initializer, call, new Map())[0]!
      })
    }
    if (ts.isPropertyAssignment(node) && node.name.getText() === "name" && ts.isTemplateExpression(node.initializer)) names = node.initializer
  })
  assert.ok(actions && names, "Cannot resolve direct remote-session tool names")
  assert.equal(names.templateSpans.length, 1)
  const span = names.templateSpans[0]!
  assert.equal(span.expression.getText(), "capability.action")
  return actions.map((action) => `${names!.head.text}${action}${span.literal.text}`)
}

function registeredAgentTools() {
  const names = new Set<string>()
  const visited = new Set<ts.Node>()
  function scan(registrar: ts.Node, forwarded?: { expression: string; names: string[] }) {
    if (!forwarded) {
      if (visited.has(registrar)) return
      visited.add(registrar)
    }
    let forwardedNames = false
    const local = new Map<string, ts.Expression>()
    walk(registrar, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) local.set(node.name.text, node.initializer)
    })
    walk(registrar, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "registerTool") {
        const nameArgument = node.arguments[0]
        if (forwarded && nameArgument?.getText() === forwarded.expression) {
          forwardedNames = true
          for (const name of forwarded.names) names.add(name)
        } else {
          for (const name of namesFor(nameArgument, node, local)) names.add(name)
        }
      } else if (ts.isIdentifier(callee)) {
        if (callee.text === "registerAppTool") {
          const wrapper = definition(node.getSourceFile(), callee.text)
          assert.ok(wrapper)
          scan(wrapper, { expression: "name", names: namesFor(node.arguments[1], node, local) })
        } else if (callee.text === "registerConnectFullTools") {
          const input = node.arguments[0]
          assert.ok(input && ts.isObjectLiteralExpression(input))
          const tools = input.properties.find((property) => property.name?.getText() === "tools")
          assert.ok(tools && ts.isPropertyAssignment(tools) && ts.isCallExpression(tools.initializer), "Cannot resolve the direct tools from their catalog factory")
          const wrapper = definition(node.getSourceFile(), callee.text)
          assert.ok(wrapper)
          scan(wrapper, { expression: "tool.name", names: directRemoteSessionNames(tools.initializer) })
        } else if (/^register[A-Z]|^createAgentMcpServer$/.test(callee.text)
          || node.arguments.some((argument) => /\bserver\b/.test(argument.getText()))) {
          const helper = local.get(callee.text) ?? definition(node.getSourceFile(), callee.text)
          if (helper) scan(helper)
        }
      }
    })
    if (forwarded) assert.ok(forwardedNames, `Tools no longer registered via ${forwarded.expression}: ${forwarded.names.join(", ")}`)
  }
  const route = definition(source(resolve(mcpRoot, "agent.ts")), "registerAgentMcpRoutes")
  assert.ok(route)
  scan(route)
  return names
}

test("every possible /mcp/agent tool has a policy entry and no policy entries are stale", () => {
  const names = registeredAgentTools()
  const missing = [...names].filter((name) => !Object.hasOwn(CLOUD_AGENT_TOOL_POLICY, name))
  const stale = Object.keys(CLOUD_AGENT_TOOL_POLICY).filter((name) => !names.has(name))
  assert.equal(missing.length + stale.length, 0, `Unclassified agent tools: ${missing.join(", ") || "none"}; stale policy entries: ${stale.join(", ") || "none"}`)
})

test("tools/list on the agent server includes the real artifact builder registrations", async () => {
  const server = createAgentMcpServer({ appServers: true, nativeEvents: true, skillsExtension: true })
  const client = new Client({ name: "cloud-agent-parity", version: "1.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const unexpected = async () => assert.fail("Listing tools must not invoke the artifact service")
  registerAppBuilderTools({
    server,
    storage: true,
    scopes: new Set([DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE]),
    service: { prepare: unexpected, create: unexpected, update: unexpected, read: unexpected },
    publicOrigin: "https://example.test",
    notifyCatalogChanged: () => {},
  })
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map(({ name }) => name).sort(), ["create_app", "prepare_app", "read_app", "update_app"])
    for (const { name } of tools) assert.equal(classifyCloudAgentTool(name).exposure, "shared", name)
  } finally {
    await client.close()
    await server.close()
  }
})

test("Cloud tool policy has explicit effects, real replacements, and fail-closed defaults", () => {
  const toolNames = new Set<string>()
  for (const file of ["../../headless-runner/cloud-chats/connectors.mjs", "../../headless-runner/cloud-chats/skills.mjs", "../../../../packages/agent-rules/src/plugins/library-skills.ts"]) {
    const runner = source(resolve(import.meta.dirname, file))
    walk(runner, (node) => {
      if (ts.isPropertyAssignment(node) && node.name.getText() === "name" && ts.isStringLiteral(node.initializer)) toolNames.add(node.initializer.text)
      if (ts.isCallExpression(node) && node.expression.getText() === "descriptor") {
        const name = node.arguments[0]
        if (name && ts.isStringLiteral(name)) toolNames.add(name.text)
      }
    })
  }
  const writes: string[] = []
  const reads: string[] = []
  for (const [name, policy] of Object.entries(CLOUD_AGENT_TOOL_POLICY)) {
    assert.ok(policy.reason.trim() && policy.reason.trim() !== "unclassified", `${name} needs a specific reason`)
    if (policy.exposure === "shared") assert.ok(policy.effect === "read" || policy.effect === "write", `${name} needs an effect`)
    else assert.equal(policy.effect, undefined, `${name} must not declare an effect`)
    if (policy.effect === "write") writes.push(name)
    if (policy.effect === "read") reads.push(name)
    if (policy.exposure === "covered") assert.ok(policy.coveredBy?.length, `${name} needs a Cloud replacement`)
    else assert.equal(policy.coveredBy, undefined, `${name} must not declare a Cloud replacement`)
    for (const replacement of policy.coveredBy ?? []) assert.ok(toolNames.has(replacement), `${name} refers to missing Cloud tool ${replacement}`)
    if (name.endsWith("*")) assert.deepEqual(classifyCloudAgentTool(name.replace("*", `arv_${"0".repeat(26)}`)), policy, name)
  }
  assert.deepEqual(writes.sort(), ["create_app", "create_skill", "update_app", "update_skill"])
  assert.deepEqual(reads.sort(), ["execute_capability", "prepare_app", "read_app", "search_capabilities"])
  for (const name of ["unknown_tool", "constructor", "__proto__", "run_artifact_unknown"]) {
    assert.deepEqual(classifyCloudAgentTool(name), { exposure: "excluded", reason: "unclassified" }, name)
  }
})

test("the Cloud chats README documents the current tool policy", () => {
  const readme = readFileSync(new URL("../../../../docs/features/cloud-chats/README.md", import.meta.url), "utf8")
  const rows = new Map<string, string[]>()
  for (const [name, { exposure, reason, coveredBy }] of Object.entries(CLOUD_AGENT_TOOL_POLICY)) {
    const availability = exposure === "covered" ? `Covered by ${coveredBy!.map((tool) => `\`${tool}\``).join(", ")}`
      : exposure === "shared" ? "Shared" : "Excluded"
    const key = `| ${availability} | ${reason} |`
    const names = rows.get(key) ?? []
    names.push(`\`${name}\``)
    rows.set(key, names)
  }
  const expected = ["| Tool | In Cloud chats | Why |", "| --- | --- | --- |", ...Array.from(rows, ([key, names]) => `| ${names.join(", ")} ${key}`)].join("\n")
  const section = readme.split("## Tools shared with Desktop\n")[1]?.split("\n## ")[0]
  assert.ok(section, "Missing Tools shared with Desktop section")
  assert.equal(section.split("\n").filter((line) => line.startsWith("|")).join("\n"), expected)
})
