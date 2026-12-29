import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { checkGenerated, publicPartModules as modules } from "./generate-ui-parts.mjs";
import { checkPublishedParts } from "./check-ui-compatibility.mjs";
import { comparePortable, portableCatalog, portableFile, updatePortable } from "./portable-renderers.mjs";
import { checkUIFields, nativePath } from "./check-ui-fields.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const ledger = "scripts/ui-legacy.json";
const reviewFile = "scripts/ui-protected.json";
const controls = /^(?:a|button|input|select|textarea|form|summary|dialog)$|(?:Button|Link|Trigger|MenuItem|Checkbox|Radio|Input|Select|Switch|Textarea|Tab|Toggle|Route|Action|Slider|Picker|Dialog|Popover|Tooltip|Alert|Form|Portal|Navigation)$/;
const action = /^(?:href|to|onClick|onPress|onSelect|onSubmit|onAction|onChange|onValueChange|onCheckedChange|onKeyDown|onKeyUp|onPointerDown|onPointerUp|onDoubleClick|onMouseDown|onContextMenu|onInput|onDrop|contentEditable)$/;
const variants = /^(?:title|label|placeholder|aria-label|aria-pressed|role|tabIndex|alt|type|disabled|name|asChild|path)$/;
const ignored = /(?:^|\/)(?:node_modules|vendor|dist|build|coverage|\.next|test|tests|__tests__|fixtures|__fixtures__|stories|storybook|generated|__generated__|macos-build)(?:\/|$)|(?:\.test|\.spec|\.stories|\.generated|\.gen|\.d)\.[cm]?[jt]sx?$/;
const signature = text => createHash("sha256").update(text).digest("base64url").slice(0, 16);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const fileLine = (file, s, node) => ({ file, line: s.getLineAndCharacterOfPosition(node.getStart(s)).line + 1 });

export function inScope(file) {
  return /^(?:ee\/)?(?:apps|packages)\//.test(file) && /\.[cm]?[jt]sx?$/.test(file) && !ignored.test(file);
}

function enclosing(node) {
  if (ts.isExportAssignment(node) && !node.isExportEquals) return "default";
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return node.name?.text ?? "default";
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    const value = node.initializer;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isCallExpression(value))) return node.name.text;
  }
}

export function scanUI(file, text) {
  const parts = [], findings = [], errors = [], natives = [];
  if (!/\.[jt]sx$/.test(file) && !/\b(?:createElement|createPortal|jsx|jsxs)\b/.test(text)) return { parts, findings, errors, natives };
  const imports = new Map();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Set(), aliases = new Map(), factories = new Set(["createElement", "createPortal", "jsx", "jsxs", "jsxDEV"]);
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || node.importClause.isTypeOnly) continue;
    if (ts.isNamespaceImport(bindings) && modules.has(node.moduleSpecifier.text)) names.add(bindings.name.text + ".PublicPart");
    if (!ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      if (item.isTypeOnly) continue;
      const original = item.propertyName?.text ?? item.name.text;
      if (modules.has(node.moduleSpecifier.text)) imports.set(item.name.text, original);
      if (original === "PublicPart" && modules.has(node.moduleSpecifier.text)) names.add(item.name.text);
      if (factories.has(original)) factories.add(item.name.text);
      if (controls.test(original)) aliases.set(item.name.text, original);
    }
  }
  const candidates = new Map(), seen = new Set(), scoped = new Set(), decisions = [];
  const calls = new Map(), helpers = new Map();
  function renderer(node) {
    for (let p = node.parent; p && !ts.isSourceFile(p); p = p.parent) {
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer && ts.isArrowFunction(p.initializer)) return p.name.text;
      if (ts.isFunctionDeclaration(p)) break;
    }
  }
  function labelSource(expr) {
    if (!expr) return "";
    if (ts.isConditionalExpression(expr)) {
      const a = labelSource(expr.whenTrue), b = labelSource(expr.whenFalse);
      return a && b ? a + "?" + b : "";
    }
    if (ts.isIdentifier(expr) || ts.isStringLiteralLike(expr) || ts.isPropertyAccessExpression(expr) ||
        ts.isCallExpression(expr) && /^(?:t|i18n\.t|translate)$/.test(expr.expression.getText(source))) {
      return expr.getText(source).replace(/\s+/g, " ");
    }
    return "";
  }
  function separate(left, right) {
    const parents = new Set();
    for (let p = left; p; p = p.parent) parents.add(p);
    if (parents.has(right)) return false;
    for (let p = right; p; p = p.parent) {
      if (p === left) return false;
      if (parents.has(p)) return !ts.isConditionalExpression(p);
    }
    return true;
  }
  const describe = (node, owner, tag, detail = "") => {
    const identity = owner + " " + tag;
    findings.push({ ...fileLine(file, source, node), identity, key: signature(identity + "\0" + detail) });
  };
  function visit(node, owner, boundary) {
    const local = enclosing(node);
    if (local && (/^[A-Z]/.test(local) || local === "default" || /^render[A-Z]/.test(local))) {
      owner = local;
      candidates.set(owner, node);
      boundary = null;
    }
    if (file.startsWith("packages/ui/src/react/modules/") && node.parent === source && ts.isFunctionDeclaration(node)) {
      const path = nativePath(node);
      if (path) {
        owner = node.name.text;
        scoped.add(owner);
        boundary = { path, actions: [] };
        natives.push({ ...fileLine(file, source, node), path, renderer: owner });
      }
    }
    if (ts.isJsxFragment(node)) seen.add(owner);
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const name = open.tagName.getText(source);
      const attrs = open.attributes.properties.filter(ts.isJsxAttribute);
      const attr = key => attrs.find(a => a.name.getText(source) === key);
      seen.add(owner);
      if (names.has(name)) {
        const path = attr("path")?.initializer;
        const value = attr("value")?.initializer;
        const spread = open.attributes.properties.some(ts.isJsxSpreadAttribute);
        const child = ts.isJsxElement(node) && node.children.some(entry =>
          ts.isJsxText(entry) ? !!entry.text.trim() : !ts.isJsxExpression(entry) || !!entry.expression);
        if (!path || !ts.isStringLiteral(path) || !value || spread || !child || attrs.filter(a => a.name.getText(source) === "path").length !== 1) {
          errors.push({ ...fileLine(file, source, node), message: "Give PublicPart one literal path, a value, a native child and no spread attributes." });
        } else {
          const body = node.children.filter(entry => !ts.isJsxText(entry) || entry.text.trim());
          const value = body.length === 1 && ts.isJsxExpression(body[0]) ? body[0].expression : undefined;
          const renderer = value && ts.isIdentifier(value) && imports.get(value.text);
          parts.push({ ...fileLine(file, source, node), path: path.text, owner, ...(renderer && { renderer }) });
          scoped.add(owner);
          boundary = { path: path.text, actions: [] };
        }
      } else {
        const roleValue = attr("role")?.initializer;
        const role = roleValue && ts.isJsxExpression(roleValue) ? roleValue.expression : roleValue;
        const spreads = open.attributes.properties.filter(ts.isJsxSpreadAttribute);
        const interactive = attrs.some(a => action.test(a.name.getText(source))) ||
          !!(role && ts.isStringLiteral(role) && /^(?:button|link|tab|checkbox|menuitem|switch|radio|option)$/.test(role.text));
        const tag = aliases.get(name) ?? name.split(".").at(-1);
        if (interactive || controls.test(tag)) {
          const identity = attrs.filter(a => action.test(a.name.getText(source)) || variants.test(a.name.getText(source))).concat(spreads)
            .map(a => a.getText(source).replace(/\s+/g, " ")).sort().join(" ");
          const label = ts.isJsxElement(node) ? node.children.map(child => {
            if (ts.isJsxText(child)) return child.text.trim();
            if (ts.isJsxExpression(child)) return labelSource(child.expression);
            return "";
          }).join("") : "";
          const functional = interactive || /^(button|a|input|select|textarea)$|(?:Button|MenuItem|Link)$/.test(tag);
          decisions.push({ node, owner, name, detail: identity + label, boundary, functional });
          if (functional && boundary) boundary.actions.push(node);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression) ? node.expression.text :
        ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : "";
      if (ts.isIdentifier(node.expression)) {
        const key = owner + "/" + name;
        calls.set(key, Boolean(boundary) && calls.get(key) !== false);
      }
      if (factories.has(name)) {
        const target = node.arguments[0]?.getText(source) ?? "";
        if (name !== "createElement" || !node.expression.getText(source).startsWith("document.") || /button|input|form|select|textarea|dialog/.test(target)) {
          seen.add(owner);
          if (!boundary) describe(node, owner, name, target + (node.arguments[1]?.getText(source) ?? ""));
        }
      }
    }
    ts.forEachChild(node, child => visit(child, owner, boundary));
  }
  visit(source, "<file>", null);
  for (const { node, owner, name, detail, boundary, functional } of decisions) {
    if (!boundary) {
      const key = owner + "/" + renderer(node);
      if (!calls.get(key)) describe(node, owner, name, detail);
      else if (functional) {
        const siblings = helpers.get(key) ?? [];
        if (siblings.some(other => separate(node, other))) describe(node, owner, name, detail);
        siblings.push(node);
        helpers.set(key, siblings);
      }
    } else if (functional && boundary.actions.some(other => separate(node, other))) describe(node, owner, name, detail);
  }
  for (const [owner, node] of candidates) {
    if (seen.has(owner) && !scoped.has(owner)) describe(node, owner, "component");
  }
  return { parts, findings, errors, natives };
}

export function linkNatives(scan) {
  const names = new Set();
  for (const native of scan.natives) {
    const hosts = scan.parts.filter(site => site.renderer === native.renderer && site.path === native.path);
    if (!hosts.length || names.has(native.renderer)) {
      scan.errors.push({ ...native, message: "Use the exported " + native.renderer + " as the native child of " + native.path + " exactly as typed." });
    }
    for (const host of hosts) host.nativeFile = native.file;
    names.add(native.renderer);
  }
  return scan;
}

export async function inventory(cwd = root) {
  const files = git(cwd, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "ee/apps", "ee/packages").split("\0");
  const result = { parts: [], findings: [], errors: [], natives: [] };
  for (const file of [...new Set(files.filter(inScope))].sort()) {
    let text;
    try { text = await readFile(join(cwd, file), "utf8"); }
    catch (e) { if (e.code === "ENOENT") continue; throw e; }
    const scan = scanUI(file, text);
    for (const key of Object.keys(result)) result[key].push(...scan[key]);
  }
  return linkNatives(result);
}

export function snapshot(findings) {
  const files = new Map();
  for (const { file, key } of findings) {
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(key);
  }
  return Object.fromEntries([...files].sort(([a], [b]) => a < b ? -1 : 1).map(([file, keys]) => [file, keys.sort().join(" ")]));
}

export function ratchet(scan, paths, existing, protectedScopes = []) {
  const failures = [...scan.errors], legacy = [], covered = new Set(), used = new Set();
  const exceptions = new Map();
  for (const entry of protectedScopes) {
    const id = entry.file + "#" + entry.owner + (entry.control ? " " + entry.control : "");
    if (!inScope(entry.file) || !entry.owner || (entry.control !== undefined && !/^[\w$.]+$/.test(entry.control)) || !entry.reason?.trim() || !entry.reviewer?.trim() || exceptions.has(id)) {
      throw new Error("Each protected owner needs one reviewed reason. Check " + id);
    }
    if (entry.approvedParts && (entry.control || !Array.isArray(entry.approvedParts) ||
        new Set(entry.approvedParts).size !== entry.approvedParts.length)) {
      throw new Error("List individual allowed public parts only on a protected owner. Check " + id);
    }
    exceptions.set(id, entry);
  }
  const remaining = new Map(Object.entries(existing).map(([file, keys]) => [file, keys.split(" ")]));
  for (const row of scan.parts) {
    if (!paths.has(row.path)) failures.push({ ...row, message: "Unknown public path " + row.path });
    const owner = row.file + "#" + row.owner;
    const protection = exceptions.get(owner);
    if (protection && !protection.approvedParts?.includes(row.path)) {
      failures.push({ ...row, message: row.path + " must stay outside the protected host " + row.owner });
    }
    covered.add(row.path);
  }
  for (const path of paths.keys()) {
    if (!covered.has(path)) failures.push({ file: "packages/ui/src/react/modules/parts", line: 1, message: "No real host for " + path });
  }
  for (const row of scan.findings) {
    const decision = row.file + "#" + row.identity;
    const id = exceptions.has(decision) ? decision : row.file + "#" + row.identity.split(" ")[0];
    if (exceptions.has(id)) { used.add(id); continue; }
    const keys = remaining.get(row.file);
    const index = keys?.indexOf(row.key) ?? -1;
    if (index === -1) failures.push({ ...row, message: row.identity + " requires a typed PublicPart or a reviewed host-only decision." });
    else { keys.splice(index, 1); legacy.push(row); }
  }
  for (const [id, entry] of exceptions) {
    for (const path of entry.approvedParts ?? []) {
      if (!scan.parts.some(row => row.path === path && row.file === entry.file && row.owner === entry.owner)) {
        failures.push({ file: entry.file, line: 1, message: "Retire the unused public path " + path + " in " + id });
      }
    }
    if (!used.has(id)) failures.push({ file: entry.file, line: 1, message: "Retire the unused protected entry " + id });
  }
  return { failures, legacy, covered };
}

export function regressions(current, prior) {
  const remaining = new Map(Object.entries(prior).map(([file, keys]) => [file, keys.split(" ")]));
  const errors = [];
  for (const [file, keys] of Object.entries(current)) {
    const available = remaining.get(file) ?? [];
    for (const key of keys.split(" ")) {
      const index = available.indexOf(key);
      if (index < 0) errors.push({ file, line: 1, message: "The frozen UI list may only shrink." });
      else available.splice(index, 1);
    }
  }
  return errors;
}

async function main(args) {
  const paths = await checkGenerated();
  const scan = await inventory();
  const existing = JSON.parse(await readFile(join(root, ledger), "utf8"));
  const exceptions = JSON.parse(await readFile(join(root, reviewFile), "utf8"));
  const { failures, legacy, covered } = ratchet(scan, paths, existing, exceptions);
  const catalog = portableCatalog();
  failures.push(...await checkUIFields(scan.parts, paths, root, catalog.observe));
  failures.push(...await updatePortable(catalog.entries()));
  if (args.includes("--base")) {
    const base = args[args.indexOf("--base") + 1];
    const sha = git(root, "rev-parse", "--verify", "--end-of-options", base + "^{commit}").trim();
    failures.push(...await checkPublishedParts(git, sha));
    if (git(root, "ls-tree", "--name-only", sha, "--", portableFile).trim()) {
      failures.push(...comparePortable(git(root, "show", sha + ":" + portableFile), catalog.entries()));
    }
    const previous = git(root, "ls-tree", "--name-only", sha, "--", ledger).trim();
    if (previous) failures.push(...regressions(existing, JSON.parse(git(root, "show", sha + ":" + ledger))));
  }
  const next = snapshot(legacy);
  const formatted = JSON.stringify(next, null, 2) + "\n";
  if (args.includes("--prune")) {
    if (!failures.length) await writeFile(join(root, ledger), formatted);
  } else if (JSON.stringify(next) !== JSON.stringify(existing)) {
    failures.push({ file: ledger, line: 1, message: "Run pnpm ui:check --prune to retire migrated decisions." });
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify({ parts: scan.parts, legacy, exceptions, failures }, null, 2));
  } else {
    for (const failure of failures) console.error(failure.file + ":" + failure.line + " " + failure.message);
    console.log(covered.size + " public UI paths at " + scan.parts.length + " host sites. " + legacy.length + " frozen candidates, " +
      exceptions.length + " protected scopes, " + failures.length + " failures.");
  }
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
