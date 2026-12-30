import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const publicPartModules = new Set(["@openwork/ui/modules", "@/react-app/kernel/modules/public-part"]);
const root = fileURLToPath(new URL("../", import.meta.url));
const modules = join(root, "packages/ui/src/react/modules");
const reserved = new Set(["render", "wrap", "order", "when", "before", "after", "visible", "action", "icon", "label", "title", "placeholder", "compact", "badges", "prototype", "constructor", "content"]);
const fields = { label: "label", title: "title", placeholder: "placeholder", compact: "compact", Icon: "icon", invoke: "action" };
const shapes = { label: "string", title: "string", placeholder: "string", compact: "boolean", Icon: "Glyph", invoke: "()=>void" };
const has = (node, name) => ts.getJSDocTags(node).some(t => t.tagName.text === name);

export function contracts(file, text, origin) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw new Error("Invalid TypeScript syntax in " + file);
  const parts = source.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === "Parts");
  if (!parts || !ts.isTypeLiteralNode(parts.type) || !parts.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
    throw new Error(file + " must export type Parts with its public paths.");
  }
  return parts.type.members.map(member => {
    if (!ts.isPropertySignature(member) || !ts.isStringLiteral(member.name) || member.questionToken ||
        !member.type || !ts.isTypeLiteralNode(member.type)) throw new Error(file + " must give each literal path a public object type.");
    const path = member.name.text;
    if (ts.getJSDocTags(member).some(tag => tag.tagName.text !== "preserve")) throw new Error("Check the public policy tag at " + path);
    if (path.split(".").some(k => !/^[a-z][a-zA-Z0-9]*$/.test(k) || k in Object.prototype || reserved.has(k))
        || path.split(".").length > 12 || /^(sidebar\.(top|newSession)|composer\.(button\.voice|microphone))(\.|$)/.test(path)) {
      throw new Error("Reserved or invalid path " + path);
    }
    const options = {};
    const names = member.type.members.map(m => {
      if (!ts.isPropertySignature(m) || !ts.isIdentifier(m.name) || !m.type) throw new Error("Give every field an explicit type at " + path);
      const key = m.name.text;
      if (key in Object.prototype || ["native", "children", "key", "ref", "dangerouslySetInnerHTML"].includes(key)) {
        throw new Error("Reserved host field " + path + "." + key);
      }
      if (Object.hasOwn(fields, key) && (m.questionToken || m.type.getText(source).replace(/\s/g, "") !== shapes[key])) {
        throw new Error(path + "." + key + " requires a default of type " + shapes[key]);
      }
      if (ts.getJSDocTags(m).length) {
        throw new Error("Check the public field tag at " + path + "." + key);
      }
      if (ts.isTypeReferenceNode(m.type) && m.type.typeName.getText(source) === "EditableField") {
        if (m.type.typeArguments?.length !== 1) throw new Error("An editable field requires one type at " + path);
        const [value] = m.type.typeArguments;
        if (!/^[a-z][a-zA-Z0-9]*$/.test(key) || m.questionToken || Object.hasOwn(fields, key) || reserved.has(key) ||
            ["slots", "disabled", "active", "enabled", "readOnly", "hidden", "access", "permissions", "style", "className", "href", "src"].includes(key)) {
          throw new Error("Invalid editable key " + path + "." + key);
        }
        const choices = ts.isUnionTypeNode(value)
          ? value.types.map(type => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? type.literal.text : null)
          : null;
        if (value.kind === ts.SyntaxKind.BooleanKeyword) options[key] = [false, true];
        else if (choices && choices.length >= 2 && choices.length <= 32 && new Set(choices).size === choices.length &&
            choices.every(value => value && /^[a-z][a-zA-Z0-9-]{0,63}$/.test(value))) options[key] = choices;
        else throw new Error("Use a boolean or a finite set of display choices at " + path + "." + key);
      }
      if (key === "slots" && (!ts.isTypeLiteralNode(m.type) || !m.type.members.length || m.type.members.some(slot =>
        !ts.isPropertySignature(slot) || !ts.isIdentifier(slot.name) || slot.name.text in Object.prototype ||
        slot.questionToken || slot.type?.getText(source) !== "ReactNode"))) {
        throw new Error(path + ".slots needs named ReactNode values.");
      }
      return key;
    });
    if (new Set(names).size !== names.length) throw new Error("Duplicate host field at " + path);
    const editable = names.filter(key => Object.hasOwn(fields, key)).map(k => fields[k]).concat(Object.keys(options)).sort();
    const preserve = has(member, "preserve");
    if (!preserve && !names.includes("slots")) editable.push("visible");
    origin?.(path, { file: "packages/ui/src/react/modules/parts/" + file,
      line: source.getLineAndCharacterOfPosition(member.getStart(source)).line + 1, shape: member.type.getText(source) });
    return { path, editable, data: names.sort(), preserve, ...(Object.keys(options).length ? { options } : {}) };
  });
}

export async function generate(dir = modules) {
  const files = (await readdir(join(dir, "parts"))).filter(file => /\.[jt]sx?$/.test(file)).sort();
  const invalid = files.find(file => !/^[a-z][a-z0-9-]*\.ts$/.test(file));
  if (invalid) throw new Error("Use a lowercase .ts contract file in parts/: " + invalid);
  const imports = [], paths = new Map(), tree = new Map(), origins = new Map();
  for (const file of files) {
    const name = file.slice(0, -3);
    imports.push('import type { Parts as P' + imports.length + ' } from "./parts/' + name + '"');
    const text = await readFile(join(dir, "parts", file), "utf8");
    for (const item of contracts(file, text, (path, info) => origins.set(path, info))) {
      if (paths.has(item.path)) throw new Error("Duplicate public path " + item.path);
      paths.set(item.path, item);
      let branch = tree;
      for (const segment of item.path.split(".")) {
        if (!branch.has(segment)) branch.set(segment, new Map());
        branch = branch.get(segment);
      }
    }
  }
  function nest(branch, prefix = "", space = "") {
    const rows = [...branch.keys()].sort().map(key => {
      const path = prefix ? prefix + "." + key : key;
      const target = paths.get(path), children = branch.get(key);
      const values = [];
      if (target) values.push('PartChange<Parts["' + path + '"], ' + target.preserve + '>');
      if (target?.options) {
        const keys = Object.keys(target.options);
        if (keys.some(k => children.has(k))) throw new Error("Editable property overlaps a child of " + path);
        values.push('Partial<Pick<Parts["' + path + '"], ' + keys.map(k => JSON.stringify(k)).join(" | ") + ">>");
      }
      if (children.size) values.push(nest(children, path, space + "  "));
      return space + "  " + key + "?: " + values.join(" & ");
    });
    if (prefix && !paths.has(prefix)) rows.unshift(space + "  when?: PartCondition");
    return "{\n" + rows.join("\n") + "\n" + space + "}";
  }
  const table = [...paths.keys()].map(path => {
    const { editable, data, preserve, options } = paths.get(path);
    const extra = options ? ", options: " + JSON.stringify(options) : "";
    return '  "' + path + '": { fields: ' + JSON.stringify(editable) + ', data: ' + JSON.stringify(data) + ', preserve: ' + preserve + extra + ' },';
  });
  const header = "// Generated by scripts/generate-ui-parts.mjs from reviewed public contracts.";
  const sdk = [
    header, 'import type { PartChange, PartCondition } from "./part-contract"', ...imports, "",
    "export type Parts = " + (imports.map((_, i) => "P" + i).join(" & ") || "{}"),
    "export type UI = " + nest(tree), "",
    "export const partDefinitions = {", ...table, "} as const", "",
  ].join("\n");
  const roots = [...new Set([...tree.keys(), "content", "sidebar", "composer"])].sort();
  const entries = header + "\nexport const namedRoots = " + JSON.stringify(roots) + "\n";
  return { sdk, entries, paths, origins };
}

export async function checkGenerated(update = false) {
  const { sdk, entries, paths } = await generate();
  for (const [file, text] of [
    [join(modules, "parts.generated.ts"), sdk],
    [join(root, "packages/module-host/source/roots.generated.mjs"), entries],
  ]) {
    const current = await readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (current === text) continue;
    if (update) await writeFile(file, text);
    else throw new Error("Stale " + file + ". Run pnpm ui:generate and review the public API diff.");
  }
  return paths;
}

async function main() {
  const write = process.argv.includes("--write");
  const paths = await checkGenerated(write);
  const { inventory } = await import("./check-ui-composition.mjs");
  const { checkUIFields } = await import("./check-ui-fields.mjs");
  const { portableCatalog, updatePortable } = await import("./portable-renderers.mjs");
  const { parts } = await inventory();
  const catalog = portableCatalog();
  const failures = await checkUIFields(parts, paths, root, catalog.observe);
  const entries = catalog.entries();
  if (!failures.length) failures.push(...await updatePortable(entries, write));
  if (failures.length) throw new Error(failures.map(e => e.file + ":" + e.line + " " + e.message).join("\n"));
  console.log(paths.size + " typed public UI paths, " + entries.length + " portable inline renderers.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
