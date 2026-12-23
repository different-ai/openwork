import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { Readable } from "node:stream"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { SANDBOX_WORKPLACE_APPS } from "@openwork/types/den/sandbox-organizations"
import ts from "typescript"
import { z } from "zod"
import { createWorkshopSlack, SLACK_MCP_PATH } from "../../../../evals/packages/open-workplace/src/workshop-slack.mjs"
import { sandboxToolCatalog } from "../src/sandbox-tool-catalog.js"

const listRequest = { jsonrpc: "2.0", id: 1, method: "tools/list" }
const responseSchema = z.object({
  result: z.object({
    tools: z.array(z.object({
      name: z.string(),
      title: z.string().optional(),
      description: z.string().optional(),
      annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
    })),
  }),
})

// These two simulator entrypoints listen on import. Parse only the declarations
// used by tools/list and call the simulator's RPC in-process without its startup.
function sourceRpc(file: string, bindings: readonly string[], handler: string) {
  const url = new URL(`../../../../evals/packages/open-workplace/src/${file}`, import.meta.url)
  const source = ts.createSourceFile(file, readFileSync(url, "utf8"), ts.ScriptTarget.Latest)
  const declarations = source.statements.flatMap((statement) => {
    if (ts.isFunctionDeclaration(statement) && statement.name && bindings.includes(statement.name.text)) {
      return [statement.getText(source)]
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations
        .filter((declaration) => ts.isIdentifier(declaration.name) && bindings.includes(declaration.name.text))
        .map((declaration) => `const ${declaration.getText(source)};`)
    }
    return []
  })
  assert.equal(declarations.length, bindings.length, `Missing tool list declarations in ${file}`)
  const script = `${declarations.join("\n")}\n${handler}(request, MCP_SCOPES[path]);`
  return async (key: string): Promise<unknown> => runInNewContext(script, {
    request: listRequest,
    path: `/${key}/mcp`,
  }, { filename: file, timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })
}

const listMicrosoft = sourceRpc("microsoft365.mjs", [
  "object", "strSchema", "definition", "calendarFields", "TOOLS", "MCP_SCOPES", "scoped", "rpc",
], "rpc")
const listAtlassian = sourceRpc("atlassian.mjs", ["TOOL_SPECS", "MCP_SCOPES", "scopedSpecs", "handleRpc"], "handleRpc")

async function listSlack(): Promise<unknown> {
  const origin = "https://workplace.example.com"
  const slack = createWorkshopSlack({ origin, auth: {}, storage: undefined })
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(listRequest))]), { method: "POST", headers: {} })
  let body: string | undefined
  const response = {
    writeHead(status: number) { assert.equal(status, 200) },
    end(value: string) { body = value },
  }
  assert.equal(await slack.serve(request, response, new URL(SLACK_MCP_PATH, origin), {}), true)
  assert.ok(body)
  return JSON.parse(body)
}

const listByApp = {
  outlook: listMicrosoft,
  calendar: listMicrosoft,
  drive: listMicrosoft,
  jira: listAtlassian,
  confluence: listAtlassian,
  slack: listSlack,
}
const allowedFields = new Set(["name", "title", "description", "readOnly"])

for (const key of [...SANDBOX_WORKPLACE_APPS.map(({ key }) => key), "slack"] as const) {
  test(`${key} catalog matches the simulator's ordered tool metadata`, async () => {
    const actual = sandboxToolCatalog(key)
    assert.ok(actual?.length, `${key} must have a non-empty catalog`)
    for (const tool of actual) {
      for (const field of Reflect.ownKeys(tool)) {
        assert.ok(typeof field === "string" && allowedFields.has(field), `${tool.name} exposes ${String(field)}`)
      }
    }
    const { result } = responseSchema.parse(await listByApp[key](key))
    assert.deepEqual(actual, result.tools.map(({ name, title, description, annotations }) => ({
      name,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      readOnly: annotations?.readOnlyHint === true,
    })))
  })
}

test("unknown app keys have no sandbox catalog", () => {
  assert.equal(sandboxToolCatalog("unknown"), null)
  assert.equal(sandboxToolCatalog("__proto__"), null)
})
