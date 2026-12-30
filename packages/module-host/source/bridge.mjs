import { fileURLToPath } from "node:url"
import ts from "typescript"

const transport = "openwork:transport"
const sdk = new Map([
  ["@openwork/module-host/server", "../server.mjs"],
  ["@openwork/module-host/rpc", "../rpc.mjs"],
  ["openwork:scope", "./scope.mjs"],
  ["openwork:client", "./rpc-client.mjs"],
])

export function linkSDK(engine, client) {
  engine.onResolve({ filter: /^(openwork:|@openwork\/module-host\/)/ }, ref => {
    const target = sdk.get(ref.path)
    if (!target) return
    const browserOnly = ref.path === "openwork:client" || ref.path === "@openwork/module-host/rpc"
    if (client !== browserOnly) throw new Error("An OpenWork resource was imported in the wrong runtime.")
    return { path: fileURLToPath(new URL(target, import.meta.url)) }
  })
}

// The only replacement module is the exact reviewed server entry. Its body
// contains transport descriptors, never server code or private import paths.
export function stub(functions) {
  return [
    'import { remote as $rpcRemote } from "openwork:client"',
    'import { call as $rpcCall } from "openwork:transport"',
    ...functions.map(fn => "export const " + fn.name + " = $rpcRemote($rpcCall, " + JSON.stringify(fn) + ")"),
  ].join("\n")
}

// esbuild has already reduced the client entry to one ESM file. Keep external
// peers hoisted, then put the rest in a factory so each visit has its own
// lexical transport. Do not rebind a process-global proxy on app changes.
export function activation(code, { parameter = "", result = entry => "return " + entry } = {}) {
  const source = ts.createSourceFile("client.mjs", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const imports = []
  const statements = []
  const exports = []
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      if (node.moduleSpecifier.text !== transport) {
        imports.push(node.getFullText(source))
        continue
      }
      const names = node.importClause?.namedBindings
      if (parameter || !names || !ts.isNamedImports(names) || names.elements.length !== 1) {
        throw new Error("Use a named import from the approved server entry.")
      }
      parameter = names.elements[0].name.text
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier || !node.exportClause || !ts.isNamedExports(node.exportClause)) {
        throw new Error("Export the client contributions directly from the entry.")
      }
      for (const item of node.exportClause.elements) {
        exports.push("[" + JSON.stringify(item.name.text) + "]: " + (item.propertyName ?? item.name).text)
      }
    } else {
      statements.push(node.getFullText(source))
    }
  }
  return [
    ...imports, "export default async function(" + parameter + ") {",
    ...statements, result("{" + exports.join(",") + "}"), "}",
  ].join("\n")
}
