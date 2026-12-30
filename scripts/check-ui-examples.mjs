import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { generate } from "./generate-ui-parts.mjs";
import { describe, example } from "./ui-path.mjs";
import { catalog } from "../packages/module-host/source/eject.mjs";

const app = fileURLToPath(new URL("../apps/app", import.meta.url));
const settings = resolve(app, "tsconfig.json");
const input = ts.readConfigFile(settings, ts.sys.readFile);
if (input.error) throw new Error(ts.flattenDiagnosticMessageText(input.error.messageText, "\n"));
const { options } = ts.parseJsonConfigFileContent(input.config, ts.sys, dirname(settings));
options.paths = {
  ...options.paths,
  "@openwork/module-host/server": [resolve(app, "../../packages/module-host/server.d.mts")],
  "@openwork/module-host/rpc": [resolve(app, "../../packages/module-host/rpc.d.mts")],
};
const host = ts.createCompilerHost({ ...options, types: [] });
const load = host.getSourceFile.bind(host);
const examples = new Map();
const rows = describe(await generate(), []);
for (const row of rows) {
  for (const mode of row.modes) {
    const file = resolve(app, "tests", "__ui__" + row.path + "." + mode + ".tsx");
    examples.set(file, example(row, mode));
  }
}
const authored = examples.size;
const exists = host.fileExists.bind(host);
const directoryExists = host.directoryExists.bind(host);
const virtualDirs = new Set();
for (const [target, entry] of Object.entries(catalog)) {
  const dir = resolve(app, "tests", "__owned__" + target);
  virtualDirs.add(dir);
  examples.set(resolve(dir, "client.ts"), entry.client);
  for (const [filename, source] of Object.entries(await entry.files())) examples.set(resolve(dir, filename), source);
}
const docRoot = resolve(app, "tests", "__ui_docs__");
virtualDirs.add(docRoot);
const guides = ["quality/ui-composition.md", "features/openwork-modules/SOURCE.md", "features/openwork-modules/FUNCTIONS.md"];
let snippets = 0;
for (const guide of guides) {
  const markdown = await readFile(resolve(app, "../../docs", guide), "utf8");
  for (const match of markdown.matchAll(/^```(tsx?)\n([\s\S]*?)^```$/gm)) {
    const block = match[2].trim();
    const name = guide.split("/").at(-1).slice(0, -3) + "." + (++snippets);
    const module = guide.endsWith("/FUNCTIONS.md") && block.includes("export async function summarize(") ? "server" : name;
    examples.set(resolve(docRoot, module + "." + match[1]), block + "\nexport {}\n");
  }
}
// The guide's standalone app is supplied by the reader. The microphone is the ejected source.
examples.set(resolve(docRoot, "App.tsx"), "export default function App() { return <main /> }");
examples.set(resolve(docRoot, "Microphone.tsx"), 'export { Microphone } from "@openwork/ui/modules"');
host.fileExists = file => examples.has(file) || exists(file);
host.directoryExists = dir => virtualDirs.has(dir) || directoryExists(dir);
host.getSourceFile = (file, language, ...rest) => {
  if (examples.has(file)) return ts.createSourceFile(file, examples.get(file), language, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return load(file, language, ...rest);
};
const program = ts.createProgram([...examples.keys()], { ...options, types: [], noEmit: true }, host);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics.slice(0, 30), host));
  process.exitCode = 1;
}
console.log(rows.length + " UI targets, " + authored + " generated TSX examples, " + Object.keys(catalog).length + " ejected packages, " + snippets + " guide snippets, " + diagnostics.length + " diagnostics.");
