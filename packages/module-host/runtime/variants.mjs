import ts from "typescript"

function invalid() {
  throw new Error("Export only a literal variants array with string properties using export const variants = […].")
}

function literal(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    node = node.expression
  }
  return node
}

function variant(source) {
  const value = literal(source)
  if (!ts.isObjectLiteralExpression(value)) invalid()
  const entries = new Map()
  for (const field of value.properties) {
    if (!ts.isPropertyAssignment(field) || !(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name))) invalid()
    const key = field.name.text
    const text = literal(field.initializer)
    if (entries.has(key) || !ts.isStringLiteral(text)) invalid()
    entries.set(key, text.text)
  }
  return Object.fromEntries(entries)
}

export function modelVariants(entry, contents) {
  const file = ts.createSourceFile(entry, contents, ts.ScriptTarget.Latest)
  const statements = file.statements.filter(s => !ts.isImportDeclaration(s) || !s.importClause?.isTypeOnly)
  const [statement] = statements
  if (statements.length !== 1 || !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const)) invalid()
  const { declarations } = statement.declarationList
  const [binding] = declarations
  if (declarations.length !== 1 || !ts.isIdentifier(binding.name) || binding.name.text !== "variants" || !binding.initializer) invalid()
  const list = literal(binding.initializer)
  if (!ts.isArrayLiteralExpression(list)) invalid()
  return list.elements.map(variant)
}
