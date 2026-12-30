import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { contracts } from "./generate-ui-parts.mjs";

const directory = "packages/ui/src/react/modules/parts";
const root = fileURLToPath(new URL("../", import.meta.url));
const folder = resolve(root, directory);

function catalog(files, prefix) {
  const rows = new Map(), sources = new Map();
  for (const [name, text] of files) {
    const file = resolve(folder, prefix + "-" + name);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    sources.set(file, source);
    const parts = source.statements.find(n => ts.isTypeAliasDeclaration(n) && n.name.text === "Parts");
    const declarations = contracts(name, text);
    for (const [index, row] of declarations.entries()) {
      const node = parts.type.members[index];
      rows.set(row.path, {
        ...row, type: node.type, file: directory + "/" + name,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      });
    }
  }
  return { rows, sources };
}

export function compareContracts(previous, current) {
  if (!previous.size || [...previous].every(([name, text]) => current.get(name) === text)) return [];
  const old = catalog(previous, "previous");
  const next = catalog(current, "current");
  const sources = new Map([...old.sources, ...next.sources]);
  const options = {
    types: [], strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...rest) => sources.get(file) ?? read(file, ...rest);
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const failures = [];
  for (const [path, before] of old.rows) {
    const after = next.rows.get(path);
    const { file, line } = after ?? before;
    const report = detail => failures.push({ file, line, message: path + " " + detail });
    if (!after) {
      report("is a published UI path. Keep a compatible host when moving or renaming it.");
      continue;
    }
    if (before.preserve !== after.preserve) report("changed its host protection contract.");
    const lost = before.editable.filter(field => !after.editable.includes(field));
    if (lost.length) report("lost supported edits " + lost.join(", ") + ".");
    for (const [field, options] of Object.entries(before.options ?? {})) {
      if (options.some(item => !after.options?.[field]?.includes(item))) report("removed a supported value for " + field + ".");
    }
    const contents = checker.getTypeFromTypeNode(after.type);
    const expected = checker.getTypeFromTypeNode(before.type);
    if (!checker.isTypeAssignableTo(contents, expected)) {
      const incompatible = before.data.filter(key => {
        const a = checker.getTypeOfPropertyOfType(contents, key);
        const b = checker.getTypeOfPropertyOfType(expected, key);
        return !a || !b || !checker.isTypeAssignableTo(a, b);
      });
      report("no longer supplies compatible host props" + (incompatible.length ? " for " + incompatible.join(", ") : "") + ".");
    }
  }
  return failures;
}

export async function checkPublishedParts(git, sha) {
  const names = git(root, "ls-tree", "-r", "--name-only", sha, "--", directory).trim().split("\n").filter(Boolean);
  if (!names.length) return [];
  const prior = new Map();
  for (const file of names) {
    const name = file.slice(directory.length + 1);
    if (!/^[a-z][a-z0-9-]*\.ts$/.test(name)) throw new Error("Unexpected base contract " + file);
    prior.set(name, git(root, "show", sha + ":" + file));
  }
  const current = new Map();
  for (const name of await readdir(folder)) {
    if (/^[a-z][a-z0-9-]*\.ts$/.test(name)) current.set(name, await readFile(resolve(folder, name), "utf8"));
  }
  return compareContracts(prior, current);
}
