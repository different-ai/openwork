import ts from "typescript"
import { modelBehaviorPlan, type ModelBehaviorPlan } from "#extension-schema"

function invalid(message: string, node?: ts.Node): never {
  const file = node?.getSourceFile()
  const line = file && node ? file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 : undefined
  throw new Error((line ? "Model behavior line " + line + ". " : "Model behavior. ") + message)
}

function unwrap(node: ts.Node): ts.Node {
  while (ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

// Match a small number of closed expressions (e.g. the platform clock operation)
// by syntax tree. Whitespace, quote style and outer parentheses are immaterial.
// Never evaluate expressions, run a loader, resolve imports or print source values.
function same(left: ts.Node, right: ts.Node): boolean {
  const a = unwrap(left)
  const b = unwrap(right)
  if (a.kind !== b.kind) return false
  if (ts.isStringLiteral(a) && ts.isStringLiteral(b)) return a.text === b.text
  const children = (node: ts.Node) => node.getChildren().filter((c, i, list) =>
    c.kind !== ts.SyntaxKind.SemicolonToken &&
    !(node.kind === ts.SyntaxKind.SyntaxList && i === list.length - 1 && c.kind === ts.SyntaxKind.CommaToken))
  const x = children(a)
  const y = children(b)
  if (!x.length && !y.length) return a.getText() === b.getText()
  return x.length === y.length && x.every((child, index) => !!y[index] && same(child, y[index]))
}

function matches(node: ts.Node | undefined, source: string) {
  const expected = ts.createSourceFile("pattern.ts", source, ts.ScriptTarget.Latest, true).statements[0]
  if (!node || !expected) return false
  return same(node, ts.isExpressionStatement(expected) && !ts.isExpressionStatement(node) ? expected.expression : expected)
}

function name(node: ts.PropertyName) {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text
  invalid("Use named properties.", node)
}

function literal(node: ts.Node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  invalid("Use a literal string.", node)
}

function fields(node: ts.Node, spread?: string) {
  const obj = unwrap(node)
  if (!ts.isObjectLiteralExpression(obj)) invalid("Return a plain object.", node)
  const properties = [...obj.properties]
  if (spread) {
    const first = properties.shift()
    if (!first || !ts.isSpreadAssignment(first) || !matches(first.expression, spread)) {
      invalid("Start the result with ..." + spread + ".", obj)
    }
  }
  const values = new Map<string, ts.Expression>()
  for (const item of properties) {
    if (!ts.isPropertyAssignment(item) || values.has(name(item.name))) invalid("Use unique static assignments.", item)
    values.set(name(item.name), item.initializer)
  }
  return values
}

function only(node: ts.Node, key: string, spread?: string) {
  const values = fields(node, spread)
  const value = values.get(key)
  if (!value || values.size !== 1) invalid("Expected only " + key + ".", node)
  return value
}

type Hook = ts.MethodDeclaration | ts.ArrowFunction
function hook(node: ts.ObjectLiteralElementLike, parameters: string, async = false) {
  const fn = ts.isPropertyAssignment(node) ? unwrap(node.initializer) : node
  if ((!ts.isMethodDeclaration(fn) && !ts.isArrowFunction(fn)) || !fn.body ||
      (ts.isMethodDeclaration(fn) && fn.asteriskToken) || fn.typeParameters ||
      (fn.modifiers?.length ?? 0) !== Number(async) || (async && fn.modifiers?.[0]?.kind !== ts.SyntaxKind.AsyncKeyword)) {
    invalid("Use a plain method or arrow function.", node)
  }
  const valid = parameters.split("|").some(args => {
    const expected = ts.createSourceFile("args.ts", "function f(" + args + ") {}", ts.ScriptTarget.Latest, true).statements[0]
    return expected && ts.isFunctionDeclaration(expected) && fn.parameters.length === expected.parameters.length &&
      fn.parameters.every((arg, i) => !!expected.parameters[i] && same(arg, expected.parameters[i]))
  })
  if (!valid) invalid("Use parameters (" + parameters.split("|")[0] + ").", node)
  return fn
}

function returned(fn: Hook, persistent: boolean) {
  const body = fn.body
  if (!body) invalid("Missing method body.", fn)
  if (!ts.isBlock(body)) return body
  const statements = [...body.statements]
  if (persistent && !matches(statements.shift(), "const { effort, ...reasoning } = request.reasoning ?? {}")) {
    invalid("Remove fixed effort with const { effort, ...reasoning } = request.reasoning ?? {}.", body)
  }
  const statement = statements[0]
  if (statements.length !== 1 || !statement || !ts.isReturnStatement(statement) || !statement.expression) {
    invalid("Return one expression without side effects.", body)
  }
  return statement.expression
}

function available(node: ts.ObjectLiteralElementLike) {
  const condition = unwrap(returned(hook(node, "{ model, route }|{ route, model }|{ route }"), false))
  const protocol = 'route.protocol === "openai.responses"'
  const capability = 'model.capabilities.includes("persistent-reasoning")'
  if (matches(condition, protocol)) return false
  if (matches(condition, protocol + " && " + capability) || matches(condition, capability + " && " + protocol)) {
    hook(node, "{ model, route }|{ route, model }")
    return true
  }
  invalid("Check the Responses protocol and optionally the persistent-reasoning capability.", condition)
}

function clock(node: ts.Expression) {
  if (!ts.isArrayLiteralExpression(node) || node.elements.length !== 2) invalid("Append one hosted clock.", node)
  const [tools, tool] = node.elements
  if (!tools || !ts.isSpreadElement(tools) || !matches(tools.expression, "request.tools ?? []") ||
      !tool || literal(only(tool, "type")) !== "clock") invalid("Preserve all tools and append one hosted clock.", node)
}

function wake(node: ts.ObjectLiteralElementLike) {
  const body = hook(node, "event, { session }", true).body
  if (!body || !ts.isBlock(body) || body.statements.length !== 1 ||
      !matches(body.statements[0], 'if (event.type === "provider.rest") { await session.sleepUntil(event.wakeAt) }')) {
    invalid("Only sleep until event.wakeAt inside a provider.rest check.", node)
  }
}

function appendedText(node: ts.Expression) {
  if (!ts.isCallExpression(node) || node.questionDotToken || node.typeArguments || node.arguments.length !== 1 ||
      !node.arguments[0] || literal(node.arguments[0]) !== "\n" || !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.questionDotToken || node.expression.name.text !== "join") {
    invalid("Append instruction lines with [request.instructions, …].join(\"\\n\").", node)
  }
  const list = node.expression.expression
  if (!ts.isArrayLiteralExpression(list) || list.elements.length < 2 || !matches(list.elements[0], "request.instructions")) {
    invalid("Keep request.instructions first, followed by literal lines.", list)
  }
  return list.elements.slice(1).map(literal).join("\n")
}

function configure(node: ts.ObjectLiteralElementLike, persistent: boolean) {
  const fn = hook(node, "{ request }")
  const edits = fields(returned(fn, persistent), "request")
  let scheduled: { capability: string, persistent: { deadline: string, clock: true, sleepUntilWake: true } } | undefined
  if (persistent) {
    const reasoning = edits.get("reasoning")
    const tools = edits.get("tools")
    if (!tools || !reasoning) invalid("Set reasoning and tools together for Persistent.", node)
    const experimental = only(reasoning, "experimental", "reasoning")
    const deadline = literal(only(only(experimental, "persistent"), "deadline"))
    clock(tools)
    scheduled = { capability: "persistent-reasoning", persistent: { deadline, clock: true, sleepUntilWake: true } }
    edits.delete("tools")
    edits.delete("reasoning")
  }
  const changes: { maxOutputTokens?: number, effort?: string, appendInstructions?: string } = {}
  for (const [key, value] of edits) {
    if (key === "reasoning") changes.effort = literal(only(value, "effort"))
    else if (key === "max_output_tokens" && ts.isNumericLiteral(value)) changes.maxOutputTokens = Number(value.text)
    else if (key === "instructions") changes.appendInstructions = appendedText(value)
    else invalid("Only max_output_tokens, reasoning.effort and appended instructions are supported here.", value)
  }
  return { ...changes, ...scheduled }
}

function compile(id: string, expression: ts.Expression) {
  let obj = unwrap(expression)
  if (ts.isSatisfiesExpression(obj)) obj = unwrap(obj.expression)
  if (!ts.isObjectLiteralExpression(obj)) invalid("Export an object satisfying ModelBehavior.", obj)
  const seen = new Set<string>()
  let label: string | undefined
  let description: string | undefined
  let changes: ts.ObjectLiteralElementLike | undefined
  let persistent = false
  for (const field of obj.properties) {
    if (!field.name || seen.has(name(field.name))) invalid("Use unique named behavior properties.", field)
    const key = name(field.name)
    seen.add(key)
    if (key === "label" && ts.isPropertyAssignment(field)) label = literal(field.initializer)
    else if (key === "description" && ts.isPropertyAssignment(field)) description = literal(field.initializer)
    else if (key === "configure") changes = field
    else if (key === "available") persistent = available(field)
    else if (key === "onEvent") wake(field)
    else invalid("Use label, description, available, configure or onEvent.", field)
  }
  if (!label || !changes) invalid("Each behavior needs a label and configure method.", obj)
  if (persistent !== seen.has("onEvent")) invalid("Declare clock scheduling and availability together.", obj)
  const result = modelBehaviorPlan.safeParse({
    id, protocol: "openai.responses", label, ...(description !== undefined && { description }),
    ...configure(changes, persistent),
  })
  if (!result.success) invalid("Check the export name, label, limits, effort, instructions and deadline.", obj)
  return result.data
}

export function compileModelBehaviors(source: string, fileName = "server.ts"): ModelBehaviorPlan[] {
  if (Buffer.byteLength(source) > 65536 || !fileName.endsWith(".ts") || fileName.endsWith(".d.ts")) {
    invalid("Use a .ts entry of at most 64 KiB.")
  }
  const file = ts.createSourceFile("server.ts", source, ts.ScriptTarget.Latest, true)
  const options = { noResolve: true, noLib: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = path => path === file.fileName ? file : undefined
  const program = ts.createProgram([file.fileName], options, host)
  if (program.getSyntacticDiagnostics(file).length) invalid("Fix the TypeScript syntax.")
  const plans: ModelBehaviorPlan[] = []
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) continue
    if (!ts.isVariableStatement(statement) || statement.modifiers?.length !== 1 ||
        statement.modifiers[0]?.kind !== ts.SyntaxKind.ExportKeyword ||
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const || statement.declarationList.declarations.length !== 1) {
      invalid("Use type-only imports and named export const declarations.", statement)
    }
    const declaration = statement.declarationList.declarations[0]
    if (!declaration || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
        plans.length >= 8) {
      invalid("Export up to 8 distinctly named behaviors.", statement)
    }
    const id = declaration.name.text
    if (plans.some(plan => plan.id === id)) invalid("Each export needs a distinct name.", declaration)
    plans.push(compile(id, declaration.initializer))
  }
  if (!plans.length) invalid("Export at least one behavior.")
  return plans
}
