import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { generate, publicPartModules } from "./generate-ui-parts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const keyName = name => ts.isComputedPropertyName(name)
  ? ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined
  : name.text;
const wrapped = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node);
const unwrap = node => node && wrapped(node) ? unwrap(node.expression) : node;

// Bind one source file at a time. Symbol identity distinguishes a resolved field from a
// shadowed variable, a JSX attribute of the same name, or the key of an object literal.
function bind(source) {
  const options = { noLib: true, noResolve: true, types: [], allowJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest };
  const host = { ...ts.createCompilerHost(options), getSourceFile: file => file === source.fileName ? source : undefined };
  const checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
  return id => ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
}

function isHost(tag, symbol) {
  const member = ts.isPropertyAccessExpression(tag);
  const binding = symbol(member ? tag.expression : tag)?.declarations?.[0];
  if (!binding) return false;
  const origin = ts.findAncestor(binding, ts.isImportDeclaration);
  if (!origin || origin.importClause?.isTypeOnly || !publicPartModules.has(origin.moduleSpecifier.text)) return false;
  return member ? ts.isNamespaceImport(binding) && tag.name.text === "PublicPart"
    : ts.isImportSpecifier(binding) && !binding.isTypeOnly && (binding.propertyName ?? binding.name).text === "PublicPart";
}

function localValue(expr, symbol) {
  const node = unwrap(expr);
  if (!node || !ts.isIdentifier(node)) return node;
  const declaration = symbol(node)?.valueDeclaration;
  if (declaration && ts.isFunctionDeclaration(declaration) && declaration.body) return declaration;
  if (declaration && ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.Const)) {
    return unwrap(declaration.initializer);
  }
  return node;
}

// Report only provable keys. A typed object supplied by a helper can have a closed
// public shape, so an opaque spread cannot establish that a default is missing.
function valueKeys(expr, symbol, keys, seen = new Set()) {
  const value = localValue(expr, symbol);
  if (!value || !ts.isObjectLiteralExpression(value) || seen.has(value)) return false;
  seen.add(value);
  let complete = true;
  for (const property of value.properties) {
    if (ts.isSpreadAssignment(property)) {
      if (!valueKeys(property.expression, symbol, keys, seen)) complete = false;
      continue;
    }
    const key = keyName(property.name);
    if (key === undefined) complete = false;
    else keys.add(key);
  }
  return complete;
}

function ignoredFields(render, fields, symbol) {
  const references = new Map();
  let forwardedArguments = false;
  function visit(node) {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const binding = symbol(node);
      if (node.text === "arguments" && !ts.isArrowFunction(render)) forwardedArguments = true;
      if (binding && !binding.declarations?.some(d => d.name === node)) {
        if (!references.has(binding)) references.set(binding, []);
        references.get(binding).push(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(render);
  if (forwardedArguments) return [];

  // An omitted key can still reach the native child via the rest binding. An
  // explicitly destructured key cannot. Follow local aliases and property reads.
  function used(name, key, seen = new Set()) {
    if (ts.isObjectBindingPattern(name) && key !== undefined) {
      const rest = name.elements.find(item => item.dotDotDotToken);
      for (const item of name.elements) {
        if (item === rest) continue;
        const declared = keyName(item.propertyName ?? item.name);
        if (declared === undefined) return true;
        if (declared === key) return used(item.name, undefined, seen);
      }
      return !!rest && used(rest.name, key, seen);
    }
    if (!ts.isIdentifier(name)) return true;
    const binding = symbol(name);
    if (!binding || seen.has(binding)) return true;
    seen.add(binding);
    function read(node, field) {
      while (wrapped(node.parent)) node = node.parent;
      const parent = node.parent;
      if (ts.isVoidExpression(parent) || ts.isExpressionStatement(parent)) return false;
      if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return false;
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && (parent.parent.flags & ts.NodeFlags.Const)) {
        return used(parent.name, field, seen);
      }
      if (field === undefined) return true;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text === field && read(parent);
      if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteralLike(parent.argumentExpression)) {
        return parent.argumentExpression.text === field && read(parent);
      }
      // Passing the whole value to a renderer, spread or dynamic lookup is valid.
      return true;
    }
    return (references.get(binding) ?? []).some(id => read(id, key));
  }
  const param = render.parameters.find(p => !ts.isIdentifier(p.name) || p.name.text !== "this");
  if (param?.dotDotDotToken) return [];
  return fields.filter(key => !param || !used(param.name, key));
}

const renderer = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node));

function nativeChild(host, symbol) {
  const children = host.children.filter(node => ts.isJsxText(node)
    ? node.text.trim() || !/[\r\n]/.test(node.text)
    : !ts.isJsxExpression(node) || node.expression);
  const child = children.length === 1 ? children[0] : undefined;
  if (!child || !ts.isJsxExpression(child)) return child;
  const value = localValue(child.expression, symbol);
  if (!value || !ts.isCallExpression(value)) return value;
  const factory = localValue(value.expression, symbol);
  if (!renderer(factory)) return value;
  const body = factory.body;
  if (!ts.isBlock(body)) return localValue(body, symbol);
  if (body.statements.length === 1 && ts.isReturnStatement(body.statements[0])) return localValue(body.statements[0].expression, symbol);
  return value;
}

function nativeIssues(host, fields, symbol) {
  const node = nativeChild(host, symbol);
  if (renderer(node)) return ignoredFields(node, fields, symbol);
  if (!node || ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) ||
      ts.isJsxText(node) || ts.isLiteralExpression(node) || ts.isTemplateExpression(node) ||
      ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) ||
      [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)) return fields;
  // Imported renderers and opaque factories cannot be judged from this file.
  return [];
}

const editableKeys = contract => contract.editable.filter(key => key !== "visible")
  .map(key => key === "icon" ? "Icon" : key === "action" ? "invoke" : key);

export function nativePath(node) {
  if (!ts.isFunctionDeclaration(node) || !node.name || !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) return;
  const type = node.parameters[0]?.type;
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeName.text !== "PartProps") return;
  const argument = type.typeArguments?.[0];
  return argument && ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal) ? argument.literal.text : undefined;
}

export function scanUIFields(file, text, paths, observe) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const symbol = bind(source);
  const failures = [];
  function check(host) {
    const opening = host.openingElement;
    const attr = name => opening.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.text === name)?.initializer;
    const path = attr("path")?.text;
    const contract = paths.get(path);
    if (!contract || !isHost(opening.tagName, symbol)) return;
    const line = source.getLineAndCharacterOfPosition(host.getStart(source)).line + 1;

    observe?.({ host, symbol, contract, file, line, path });
    const fail = message => failures.push({ file, line, path, message: path + " " + message });
    const fields = editableKeys(contract);
    const keys = new Set();
    const complete = valueKeys(attr("value")?.expression, symbol, keys);
    const extra = [...keys].filter(key => !contract.data.includes(key));
    if (extra.length) fail("passes undeclared public data " + extra.join(", ") + ". Pass only reviewed fields.");
    if (!fields.length) return;
    const missing = fields.filter(key => !keys.has(key));
    if (complete && missing.length) fail("needs a native default for " + missing.join(", ") + ".");
    const ignored = nativeIssues(host, fields, symbol);
    if (ignored.length) fail("ignores editable " + ignored.join(", ") + ". Use the resolved fields in the native render callback or remove them from the contract.");
  }
  for (const node of source.statements) {
    const path = nativePath(node);
    const contract = path && paths.get(path);
    if (!contract) continue;
    const ignored = ignoredFields(node, editableKeys(contract), symbol);
    if (ignored.length) failures.push({ file, path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      message: path + " ignores editable " + ignored.join(", ") + " in " + node.name.text + "." });
  }
  function visit(node) {
    if (ts.isJsxElement(node)) check(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return failures;
}

export async function checkUIFields(parts, paths, cwd = root, observe) {
  const failures = [];
  for (const file of new Set(parts.flatMap(site => site.nativeFile ? [site.file, site.nativeFile] : [site.file]))) {
    failures.push(...scanUIFields(file, await readFile(join(cwd, file), "utf8"), paths, observe));
  }
  return failures;
}

async function main() {
  const { inventory } = await import("./check-ui-composition.mjs");
  const [{ parts }, { paths }] = await Promise.all([inventory(), generate()]);
  const failures = await checkUIFields(parts, paths);
  for (const row of failures) console.error(row.file + ":" + row.line + " " + row.message);
  console.log(parts.length + " public UI host sites, " + failures.length + " field failures.");
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
