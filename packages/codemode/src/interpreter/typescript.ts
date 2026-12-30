import { createRequire } from "node:module"
import { InterpreterRuntimeError } from "./model.js"

const require = createRequire(import.meta.url)

export function programSource(code: string) {
  const ts: typeof import("typescript") = require("typescript")
  const transpiled = ts.transpileModule(`async function __codemode__() {\n${code}\n}`, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    },
  })
  const diagnostic = transpiled.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error)
  if (diagnostic) {
    throw new InterpreterRuntimeError(
      `Failed to parse TypeScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`,
      undefined,
      "ParseError",
    )
  }
  const bodyStart = transpiled.outputText.indexOf("{") + 1
  const bodyEnd = transpiled.outputText.lastIndexOf("}")
  return transpiled.outputText.slice(bodyStart, bodyEnd)
}
