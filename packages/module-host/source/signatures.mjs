import { createRequire } from "node:module"
import { dirname, isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { name as actionName } from "../protocol.mjs"
import { wireName as safeKey } from "./wire-client.mjs"

// A review uses the host's SDK and compiler settings regardless of the author's tsconfig.
const options = {
  noEmit: true, strict: true, exactOptionalPropertyTypes: true, skipLibCheck: true,
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true,
  lib: ["lib.es2022.d.ts"], types: ["node"],
  typeRoots: [dirname(dirname(createRequire(import.meta.url).resolve("@types/node/package.json")))],
  paths: { "@openwork/module-host/server": [fileURLToPath(new URL("../server.d.mts", import.meta.url))] },
}
const flags = ts.TypeFlags

function expect(ok, reason) {
  if (!ok) throw new Error("Server RPC review failed. " + reason)
}

function checkProgram(program, source) {
  const error = ts.getPreEmitDiagnostics(program).find(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
  if (!error) return
  // TypeScript's messages can contain private literals, identifiers and absolute filenames.
  const location = error.file?.getLineAndCharacterOfPosition(error.start ?? 0)
  const where = error.file === source ? "server entry" : "server dependency"
  const line = location ? " at " + (location.line + 1) + ":" + (location.character + 1) : ""
  throw new Error("TypeScript error TS" + error.code + " in " + where + line + ". Fix it before reviewing the server.")
}

function checkEntry(source, checker) {
  function checkModuleKind(node) {
    if (ts.isIdentifier(node) && (node.text === "module" || node.text === "exports")) {
      const binding = checker.getSymbolAtLocation(node)?.valueDeclaration
      expect(!binding || !ts.isVariableDeclaration(binding) || !binding.getSourceFile().isDeclarationFile,
        "Use named ES module exports. CommonJS server entries are unsupported.")
    }
    ts.forEachChild(node, checkModuleKind)
  }
  checkModuleKind(source)
  for (const statement of source.statements) {
    expect(!ts.isExportAssignment(statement), "Use named ES module exports for the server entry.")
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue
    const clause = statement.exportClause
    expect(clause && ts.isNamedExports(clause),
      "List named server exports explicitly. Wildcard and namespace exports are unsupported.")
    if (clause.elements.every(element => element.isTypeOnly)) continue
    expect(!statement.moduleSpecifier || /^\.\.?\//.test(statement.moduleSpecifier.text),
      "Only local named server re-exports are supported.")
  }
}

function typeReader(checker) {
  const visiting = new Set()
  let count = 0
  function read(type, path, optional = false, result = false) {
    expect(++count <= 4096 && visiting.size < 24, path + " exceeds the RPC type size or depth limit.")
    expect(!visiting.has(type), path + " has a recursive type.")
    visiting.add(type)
    try {
      const f = type.flags
      expect(!(f & flags.AnyOrUnknown), path + " cannot be any or unknown. Give it a concrete JSON type.")
      expect(!(f & flags.EnumLike), path + " uses an enum. Use a union of literals.")
      if (f & flags.String) return { kind: "string" }
      if (f & flags.Number) return { kind: "number" }
      if (f & flags.Boolean) return { kind: "boolean" }
      if (f & flags.Null) return { kind: "null" }
      if (result && (f & flags.Void)) return { kind: "void" }
      if (f & flags.BooleanLiteral) return { kind: "literal", value: type.intrinsicName === "true" }
      if (f & flags.StringOrNumberLiteral) {
        expect(typeof type.value === "string" ? type.value.length <= 4096 : Number.isFinite(type.value),
          path + " has an oversized or non-finite literal.")
        return { kind: "literal", value: type.value }
      }
      if (type.isUnion()) {
        let parts = type.types.filter(child => !optional || !(child.flags & flags.Undefined))
        // TypeScript flattens boolean to false | true inside larger unions.
        if (parts.filter(child => child.flags & flags.BooleanLiteral).length === 2) {
          parts = [...parts.filter(child => !(child.flags & flags.BooleanLiteral)), checker.getBooleanType()]
        }
        expect(parts.length > 0 && parts.length <= 64, path + " needs between 1 and 64 union members.")
        if (parts.length === 1) return read(parts[0], path)
        return { kind: "union", variants: parts.map(child => read(child, path)) }
      }
      expect(f & flags.Object, path + " has an unsupported type. Use JSON values or return Promise<void>.")
      expect(!checker.isTupleType(type), path + " uses a tuple. Use a homogeneous array.")
      if (checker.isArrayType(type)) {
        return { kind: "array", items: read(checker.getTypeArguments(type)[0], path + "[]") }
      }
      expect(!type.isClass() && !(type.symbol?.flags & ts.SymbolFlags.Class)
        && !type.getCallSignatures().length && !type.getConstructSignatures().length
        && !checker.getIndexInfosOfType(type).length, path + " needs a closed data object without methods or index signatures.")
      const properties = type.getProperties()
      expect(properties.length > 0 && properties.length <= 128, path + " needs 1 to 128 declared fields.")
      const fields = []
      for (const prop of properties) {
        const name = prop.getName()
        const node = prop.valueDeclaration ?? prop.declarations?.[0]
        expect(safeKey(name), path + " has a forbidden or oversized field name.")
        expect(node && (ts.isPropertySignature(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
          && !ts.isComputedPropertyName(node.name), path + " only supports ordinary data fields.")
        const optional = Boolean(prop.flags & ts.SymbolFlags.Optional)
        const value = checker.getTypeOfSymbolAtLocation(prop, node)
        // Inferred object unions use `key?: never` for fields absent on this branch.
        // Omitting the key from the closed shape enforces precisely that absence.
        if (optional && (value.flags & flags.Never)) continue
        fields.push({ name, type: read(value, path + "." + name), optional })
      }
      expect(fields.length, path + " needs at least one usable data field.")
      return { kind: "object", fields }
    } finally {
      visiting.delete(type)
    }
  }
  return read
}

function describe(symbol, checker, read, name, id) {
  // An alias may be a reserved word even though a generated const binding cannot.
  const token = ts.stringToToken(name)
  const reserved = token >= ts.SyntaxKind.FirstKeyword && token <= ts.SyntaxKind.LastFutureReservedWord
  expect(/^[a-z][A-Za-z0-9]{0,63}$/.test(name) && safeKey(name) && !reserved
    && !["then", "await", "eval", "arguments"].includes(name),
    "Use safe lowerCamelCase named function exports of at most 64 characters.")
  const slug = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase()
  const action = "rpc-" + id + "." + slug + "@1"
  expect(actionName.safeParse(action).success, name + " produces an invalid or oversized action name.")
  const title = slug[0].toUpperCase() + slug.slice(1).replaceAll("-", " ")
  const declaration = symbol.valueDeclaration
  expect(declaration && symbol.declarations?.length === 1, name + " must have one implementation without overloads.")
  let fn = ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.Const)
    ? declaration.initializer : declaration
  while (fn && (ts.isParenthesizedExpression(fn) || ts.isSatisfiesExpression(fn))) fn = fn.expression
  expect(fn && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn)) && fn.body && !fn.asteriskToken
    && (ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async),
    name + " must be an async named function or a const async arrow.")
  const signatures = checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures()
  expect(signatures.length === 1, name + " must have one callable signature without overloads.")
  const [signature] = signatures
  expect(!fn.typeParameters?.length && !signature.typeParameters?.length, name + " cannot have generic type parameters.")
  const args = signature.getParameters()
  expect(!signature.thisParameter && args.length === fn.parameters.length && args.length <= 16,
    name + " needs at most 16 ordinary parameters and no this parameter.")
  const parameters = args.map((arg, i) => {
    const node = arg.valueDeclaration
    expect(node && ts.isParameter(node) && [node, fn.parameters[i]].every(p => ts.isIdentifier(p.name) && !p.dotDotDotToken),
      name + " requires named parameters without rest or destructuring.")
    const key = arg.getName()
    expect(safeKey(key), name + " has a forbidden or oversized parameter name.")
    const optional = !!node.initializer || checker.isOptionalParameter(node)
    const type = read(checker.getTypeOfSymbolAtLocation(arg, node), name + "." + key, optional)
    return { name: key, type, optional }
  })
  const promised = checker.getPromisedTypeOfPromise(signature.getReturnType())
  expect(promised, name + " must return a Promise.")
  const result = read(promised, name + " result", false, true)
  const tags = ts.getJSDocTags(declaration).filter(tag => tag.tagName.text === "tool")
  expect(!tags.length || (tags.length === 1 && !tags[0].comment), "Opt in with one bare /** @tool */ tag.")
  const tool = tags.length === 1
  expect(!tool || !ts.isVariableDeclaration(declaration) || declaration.parent.declarations.length === 1,
    "Give each @tool function its own declaration.")
  const description = tool ? ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/\s+/g, " ").trim() : ""
  expect(description.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(description), name + " needs a plain-text tool description of at most 1,024 characters.")
  return { name, action, title, tool, ...(description && { description }), parameters, result }
}

// Only a reviewed entry's value exports form the boundary. No author code runs here.
export async function signatures(entry, id, watch) {
  expect(typeof entry === "string" && isAbsolute(entry) && /\.m?ts$/.test(entry) && !ts.isDeclarationFileName(entry),
    "Choose an absolute .ts or .mts server entry.")
  expect(typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id), "Invalid server module id.")
  const program = ts.createProgram([entry], options)
  const source = program.getSourceFile(entry)
  expect(source, "The approved server entry could not be read.")
  checkProgram(program, source)
  if (watch) for (const file of program.getSourceFiles()) {
    if (!program.isSourceFileFromExternalLibrary(file) && !program.isSourceFileDefaultLibrary(file)) watch.add(file.fileName)
  }
  const checker = program.getTypeChecker()
  const module = checker.getSymbolAtLocation(source)
  expect(module, "Use named ES module exports for the server entry.")
  checkEntry(source, checker)
  const read = typeReader(checker)
  const actions = new Set()
  const functions = []
  for (const exported of checker.getExportsOfModule(module)) {
    // TypeScript also returns the original value symbols for `export type *`.
    if (!exported.declarations?.some(node => node.getSourceFile() === source)
      || checker.getTypeOnlyAliasDeclaration(exported)) continue
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    if (!(symbol.flags & ts.SymbolFlags.Value)) continue
    const file = symbol.valueDeclaration?.getSourceFile()
    expect(file && !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file) && /\.m?ts$/.test(file.fileName),
      "Only implemented local TypeScript functions can be exported by the server.")
    expect(functions.length < 64, "Expose at most 64 functions in a server module.")
    const fn = describe(symbol, checker, read, exported.getName(), id)
    expect(!actions.has(fn.action), fn.name + " collides with another generated action name.")
    actions.add(fn.action)
    functions.push(fn)
  }
  expect(functions.length, "Export at least one named async server function.")
  return functions.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)
}

// Older providers export a handler object. Do not interpret an accidental
// default function as an empty legacy service, or execute a module to inspect it.
export function checkLegacyExport(entry) {
  const program = ts.createProgram([entry], { ...options, allowJs: true, types: [], noLib: true, lib: undefined })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(entry)
  const module = source && checker.getSymbolAtLocation(source)
  const symbol = module && checker.getExportsOfModule(module).find(item => item.getName() === "default")
  if (!symbol) return
  const type = checker.getTypeOfSymbolAtLocation(symbol, source)
  const primitive = flags.StringLike | flags.NumberLike | flags.BooleanLike | flags.Null | flags.Undefined | flags.Void
  expect(!(type.flags & primitive) && !type.getCallSignatures().length && !type.getConstructSignatures().length,
    "Use named async exports for server functions. Only a legacy handler object may use a default export.")
}
