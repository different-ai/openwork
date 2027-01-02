import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import starterFiles from "../src/extension-starter-files.json" with { type: "json" };

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function tarHeader(name: string, size: number, mode: number): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write(octal(mode, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(size, 12), 124, 12, "ascii");
  header.write(octal(0, 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

type PackedEntry = { rel: string; mode: number } & ({ full: string } | { content: Buffer });

function collectFiles(root: string, dir: string, out: PackedEntry[]): void {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) collectFiles(root, full, out);
    else if (info.isFile()) out.push({ rel: relative(root, full).split("\\").join("/"), full, mode: (info.mode & 0o111) ? 0o755 : 0o644 });
  }
}

function addExtensionCompiler(cliRoot: string, files: PackedEntry[]) {
  const host = join(cliRoot, "..", "module-host");
  const modules = join(cliRoot, "node_modules");
  const dom = realpathSync(join(modules, "react-dom"));
  function dependency(name: string, root: string, paths: string[], license = "LICENSE") {
    for (const part of ["package.json", license, ...paths]) {
      files.push({ rel: "node_modules/" + name + "/" + part, full: join(root, part), mode: part === "bin/esbuild" ? 0o755 : 0o644 });
    }
  }
  const wasm = join(modules, "esbuild-wasm");
  const { version } = JSON.parse(readFileSync(join(wasm, "package.json"), "utf8"));
  const native = JSON.parse(readFileSync(join(host, "package.json"), "utf8")).devDependencies.esbuild;
  if (version !== native) throw new Error("Match the portable compiler version to the extension builder.");
  dependency("esbuild", wasm, ["bin/esbuild", "esbuild.wasm", "wasm_exec.js", "wasm_exec_node.js"], "LICENSE.md");
  const entry = readFileSync(join(wasm, "lib/main.js"), "utf8");
  const standalone = entry.replace('return ["node", [path2.join(__dirname, "..", "bin", "esbuild")]]',
    'return [process.execPath, [path2.join(__dirname, "..", "bin", "esbuild")]]');
  if (entry === standalone) throw new Error("Check the portable compiler launcher. It must use the CLI's Node executable.");
  files.push({ rel: "node_modules/esbuild/lib/main.js", content: Buffer.from(standalone), mode: 0o644 });
  dependency("react", join(modules, "react"), [
    "index.js", "jsx-runtime.js", "cjs/react.production.js", "cjs/react-jsx-runtime.production.js",
  ]);
  dependency("react-dom", dom, [
    "index.js", "client.js", "cjs/react-dom.production.js", "cjs/react-dom-client.production.js",
  ]);
  dependency("scheduler", join(dom, "..", "scheduler"), [
    "index.js", "cjs/scheduler.production.js",
  ]);
  for (const file of starterFiles) {
    files.push({ rel: "shared-notes/" + file, full: join(cliRoot, "../../examples/modules/shared-notes", file), mode: 0o644 });
  }
}

function addModuleRuntime(cliRoot: string, files: PackedEntry[]) {
  addExtensionCompiler(cliRoot, files);
  const types = join(cliRoot, "..", "types");
  const manifest = JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8"));
  manifest.imports["#module-schema"] = "./src/module-schema.ts";
  manifest.imports["#extension-schema"] = "./src/extension-schema.ts";
  manifest.imports["#workspace-schema"] = "./src/extension-workspace.ts";
  const workspace = readFileSync(join(types, "src", "extension-workspace.ts"), "utf8")
    .replaceAll("@openwork/types/extensions", "#extension-schema")
    .replaceAll("@openwork/types/workspace-realtime", "./workspace-realtime.ts")
    .replaceAll("@openwork/types/resource-access", "./resource-access.ts");
  const extensions = readFileSync(join(types, "src", "extensions.ts"), "utf8")
    .replaceAll("@openwork/types/workspace-formats", "./workspace-formats.ts")
    .replaceAll("@openwork/types/model-behavior", "./model-behavior-schema.ts")
    .replace("@openwork/types/den/permissions", "./extension-permissions.ts");
  for (const rel of [
    "runtime/release.mjs", "backend/contract.mjs", "backend/generate.mjs", "backend/wire-json.mjs",
    "protocol.mjs", "source/resources.mjs", "source/wire-client.mjs",
    "runtime/build.mjs", "runtime/guest-page.mjs", "runtime/variants.mjs", "source/bridge.mjs", "source/roots.generated.mjs",
  ]) {
    files.push({ rel: "module-host/" + rel, full: join(cliRoot, "..", "module-host", rel), mode: 0o644 });
  }
  files.push(
    { rel: "src/extension-schema.ts", content: Buffer.from(extensions), mode: 0o644 },
    { rel: "src/workspace-formats.ts", full: join(types, "src", "workspace-formats.ts"), mode: 0o644 },
    { rel: "src/extension-workspace.ts", content: Buffer.from(workspace), mode: 0o644 },
    { rel: "src/resource-access.ts", full: join(types, "src", "resource-access.ts"), mode: 0o644 },
    { rel: "src/workspace-realtime.ts", full: join(types, "src", "workspace-realtime.ts"), mode: 0o644 },
    { rel: "src/channel-api.ts", full: join(types, "src", "channel-api.ts"), mode: 0o644 },
    { rel: "src/page-api.ts", full: join(cliRoot, "..", "ui", "src", "react", "modules", "page-api.ts"), mode: 0o644 },
    { rel: "src/media-api.ts", full: join(types, "src", "media-api.ts"), mode: 0o644 },
    { rel: "src/workspace-api.ts", full: join(types, "src", "workspace-api.ts"), mode: 0o644 },
    { rel: "src/model-behavior-api.ts", full: join(types, "src", "model-behavior-api.ts"), mode: 0o644 },
    { rel: "src/model-behavior-schema.ts", full: join(types, "src", "model-behavior.ts"), mode: 0o644 },
    { rel: "src/extension-permissions.ts", full: join(types, "src", "den", "permissions.ts"), mode: 0o644 },
    { rel: "package.json", content: Buffer.from(JSON.stringify(manifest)), mode: 0o644 },
    { rel: "src/module-schema.ts", full: join(types, "src", "modules.ts"), mode: 0o644 },
  );
  for (const name of ["lib/typescript.js", "package.json", "LICENSE.txt"]) {
    files.push({ rel: "node_modules/typescript/" + name, full: join(cliRoot, "node_modules/typescript", name), mode: 0o644 });
  }
  const zod = join(types, "node_modules", "zod");
  const entries: PackedEntry[] = [];
  collectFiles(zod, join(zod, "v4"), entries);
  for (const name of ["package.json", "index.js", "LICENSE"]) {
    entries.push({ rel: name, full: join(zod, name), mode: 0o644 });
  }
  for (const entry of entries) {
    if (entry.rel.startsWith("v4/") && !entry.rel.endsWith(".js")) continue;
    files.push({ ...entry, rel: `node_modules/zod/${entry.rel}` });
  }
}

export function buildCliTarGz(cliRoot: string, nativeModules: { name: string; root: string }[] = [], extra: PackedEntry[] = []): Buffer {
  const files: PackedEntry[] = [];
  collectFiles(cliRoot, join(cliRoot, "bin"), files);
  collectFiles(cliRoot, join(cliRoot, "src"), files);
  addModuleRuntime(cliRoot, files);
  files.push(...extra);
  for (const { name, root } of nativeModules) {
    const entries: PackedEntry[] = [];
    collectFiles(root, root, entries);
    for (const entry of entries) files.push({ ...entry, rel: `node_modules/${name}/${entry.rel}` });
  }
  const chunks: Buffer[] = [];
  for (const file of files) {
    if (Buffer.byteLength(file.rel) > 100) throw new Error(`Archive path too long: ${file.rel}`);
    const content = "content" in file ? file.content : readFileSync(file.full);
    chunks.push(tarHeader(file.rel, content.length, file.mode));
    chunks.push(content);
    const pad = (512 - (content.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}
