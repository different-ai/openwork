import { spawnSync } from "node:child_process";
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dirnameHere = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(dirnameHere, "..");
export const requiredRoots = [{
  name: "@openwork/computer-use", resolveTarget: "@openwork/computer-use/computer-control",
}, {
  name: "@modelcontextprotocol/sdk",
  resolveTarget: "@modelcontextprotocol/sdk/validation/ajv",
}, {
  // Imported by Electron's feature-gated session adapter; ensure plain-node
  // ESM is included even when pnpm's workspace collector skips a symlink.
  name: "@openwork/remote-sessions",
}, {
  // The server and the Electron main process import this as plain Node.
  name: "@openwork/types",
}, {
  name: "@openwork/module-host",
  resolveTarget: "@openwork/module-host/backend",
}, {
  // local-sandbox-runtime.js imports this lazily; workspace collection alone
  // does not preserve it in the packaged server's resolution tree.
  name: "@openwork/sandbox-microsandbox",
  fromPackageJson: resolve(desktopRoot, "../server/package.json"),
}, ...["@openwork/agent-rules", "@openwork/computers", "@openwork/sandbox-daytona", "@openwork/sandbox-freestyle"].map(name => ({
  name, fromPackageJson: resolve(desktopRoot, "../server/package.json"),
}))];

export function microsandboxPlatformPackage(platform = process.platform, arch = process.arch) {
  const triples = {
    "darwin-arm64": "darwin-arm64",
    "linux-x64": "linux-x64-gnu",
    "linux-arm64": "linux-arm64-gnu",
    "win32-x64": "win32-x64-msvc",
    "win32-arm64": "win32-arm64-msvc",
  };
  const triple = triples[`${platform}-${arch}`];
  return triple ? `@superradcompany/microsandbox-${triple}` : null;
}

function packageRoot(name, fromPackageJson, resolveTarget = name) {
  const requireFromPackage = createRequire(pathToFileURL(fromPackageJson));
  // Find a manifest through Node's normal search directories, for a package
  // whose name Node cannot resolve to a file inside it.
  const installedPackage = () => {
    for (const searchDirectory of requireFromPackage.resolve.paths(`${name}/`) ?? []) {
      const linkedPackageRoot = resolve(searchDirectory, name);
      try {
        const linkedPackageJson = JSON.parse(readFileSync(join(linkedPackageRoot, "package.json"), "utf8"));
        if (linkedPackageJson.name === name) return { root: realpathSync(linkedPackageRoot), packageJson: linkedPackageJson };
      } catch {
        // Not installed in this directory; keep searching.
      }
    }
    return null;
  };
  // npm packages such as "buffer" share a name with a Node built-in, and
  // resolve() answers with the built-in, which has no files to copy.
  if (isBuiltin(resolveTarget)) {
    const installed = installedPackage();
    if (installed) return installed;
    throw new Error(`Could not find the installed package ${name}, which shares its name with a Node built-in.`);
  }
  let current;
  try {
    current = dirname(requireFromPackage.resolve(resolveTarget));
  } catch (error) {
    // A dependency may export only subpaths, with no root export to resolve.
    const installed = installedPackage();
    if (installed) return installed;
    throw error;
  }
  while (current !== dirname(current)) {
    try {
      const packageJson = JSON.parse(readFileSync(join(current, "package.json"), "utf8"));
      if (packageJson.name === name) return { root: current, packageJson };
    } catch {
      // Keep walking from the resolved entry to its package root.
    }
    current = dirname(current);
  }
  throw new Error(`Could not resolve runtime package root for ${name}.`);
}

/**
 * Where the packaged copy of @openwork/types serves one export from. In the
 * checkout most exports resolve to TypeScript source, which Node refuses to
 * run from node_modules, so there every export points at its compiled file.
 */
export function compiledTypesExports(exports, prefix = "./dist/", name = "@openwork/types") {
  return Object.fromEntries(Object.entries(exports).map(([subpath, target]) => {
    const source = target.development;
    if (typeof source !== "string" || !/^\.\/src\/.+\.ts$/.test(source)) {
      throw new Error(`${name} export ${subpath} has no TypeScript source under "development".`);
    }
    return [subpath, source.replace(/^\.\/src\//, prefix).replace(/\.ts$/, ".js")];
  }));
}

export function packagedMicrosandboxResolver(source) {
  const original = 'return root ? join(root, "bin", msbFileName()) : null;';
  if (source.split(original).length !== 2) throw new Error("microsandbox binary resolver changed; review ASAR native path handling.");
  // Electron resolves unpacked files through virtual app.asar paths. Rust's
  // process launcher needs the corresponding real directory, not that alias.
  return source.replace(original, 'return root ? join(root.replace(/([\\\\/])app\\.asar([\\\\/])/, "$1app.asar.unpacked$2"), "bin", msbFileName()) : null;');
}

export function stageRuntimeNodeModules(outdir, { roots = requiredRoots, platform = process.platform, arch = process.arch } = {}) {
  const output = resolve(outdir);
  const desktopPackageJson = resolve(desktopRoot, "package.json");
  const staged = [];
  const rootPackages = new Map();
  const placements = new Set();
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });

  function stagePackage({ name, fromPackageJson, resolveTarget }, parentDestination, forceRoot = false) {
    const resolvedPackage = packageRoot(name, fromPackageJson, resolveTarget);
    const rootPackage = rootPackages.get(name);
    if (!rootPackage) rootPackages.set(name, resolvedPackage.root);
    if (!forceRoot && rootPackage === resolvedPackage.root) return;
    const nodeModulesRoot = forceRoot || !rootPackage
      ? output
      : resolve(parentDestination, "node_modules");
    const destination = resolve(nodeModulesRoot, name);
    const placementKey = `${destination}\0${resolvedPackage.root}`;
    if (placements.has(placementKey)) return;
    placements.add(placementKey);
    mkdirSync(dirname(destination), { recursive: true });
    if (name === "@openwork/types") {
      stageCompiledTypes(resolvedPackage, destination);
      return;
    }
    if (name === "@openwork/agent-rules") {
      const { root, packageJson } = resolvedPackage;
      const exports = compiledTypesExports(packageJson.exports, "./dist/runtime/", name);
      const missing = Object.values(exports).filter((target) => !globSync(target.replaceAll("*", "**/*"), { cwd: root }).length);
      if (missing.length > 0) throw new Error(`${name} runtime build is missing: ${missing.join(", ")}`);
      cpSync(resolve(root, "dist/runtime"), resolve(destination, "dist/runtime"), { recursive: true });
      writeFileSync(resolve(destination, "package.json"), `${JSON.stringify({
        name, version: packageJson.version, private: true, type: "module", exports, dependencies: packageJson.dependencies,
      }, null, 2)}\n`);
      staged.push(destination.slice(output.length + 1));
      for (const dependency of Object.keys(packageJson.dependencies)) {
        stagePackage({ name: dependency, fromPackageJson: resolve(root, "package.json") }, destination);
      }
      return;
    }
    cpSync(resolvedPackage.root, destination, {
      recursive: true,
      dereference: true,
      filter: (source) => {
        if (source === resolvedPackage.root) return true;
        const parts = relative(resolvedPackage.root, source).split(sep);
        if (parts.includes("node_modules")) return false;
        if (["@openwork/sandbox-microsandbox", "@openwork/sandbox", "@openwork/sandbox-daytona", "@openwork/sandbox-freestyle", "@openwork/computers"].includes(name)) return ["dist", "package.json"].includes(parts[0]);
        // The core's published entrypoints are dist (Node) and src (Bun/dev).
        // Do not ship checkout-only tests, tooling or incidental local links.
        if (name === "@openwork/remote-sessions") return ["dist", "src", "package.json"].includes(parts[0]);
        // Native builds ship as a separate helper. Copying this workspace's
        // Swift .build cache into asar would duplicate the compiler artifacts.
        if (name === "@openwork/computer-use") return ["dist", "package.json"].includes(parts[0]) || parts.length === 1 && /\.(?:mjs|d\.mts|py)$/.test(parts[0]) && !parts[0].endsWith(".test.mjs");
        if (name === "@openwork/module-host") {
          if (parts.includes("test") || parts.includes("examples") || parts.includes("workerd") || parts[parts.length - 1]?.endsWith(".test.mjs")) return false;
          return ["package.json", "protocol.mjs", "backend", "source"].includes(parts[0]);
        }
        return true;
      },
    });
    if (name === "microsandbox") {
      const resolver = resolve(destination, "dist/internal/resolve-binary.js");
      writeFileSync(resolver, packagedMicrosandboxResolver(readFileSync(resolver, "utf8")));
    }
    staged.push(destination.slice(output.length + 1));
    const dependencies = { ...resolvedPackage.packageJson.dependencies };
    if (name === "microsandbox") {
      const platformPackage = microsandboxPlatformPackage(platform, arch);
      if (platformPackage) {
        const version = resolvedPackage.packageJson.optionalDependencies?.[platformPackage];
        if (version !== resolvedPackage.packageJson.version) {
          throw new Error(`microsandbox must pin ${platformPackage} to its SDK version.`);
        }
        const native = packageRoot(platformPackage, resolve(resolvedPackage.root, "package.json"));
        if (native.packageJson.version !== version) throw new Error(`microsandbox native version mismatch: ${platformPackage}`);
        dependencies[platformPackage] = version;
      }
    }
    for (const dependencyName of Object.keys(dependencies)) {
      stagePackage(
        { name: dependencyName, fromPackageJson: resolve(resolvedPackage.root, "package.json") },
        destination,
      );
    }
  }

  // Ship compiled JavaScript for every @openwork/types export, so no import
  // of it can reach a TypeScript file whichever export it names.
  function stageCompiledTypes({ root, packageJson }, destination) {
    const exports = compiledTypesExports(packageJson.exports);
    const missing = Object.values(exports).filter((target) => !existsSync(resolve(root, target)));
    if (missing.length > 0) {
      throw new Error(`@openwork/types is not built (run pnpm --filter @openwork/types build). Missing: ${missing.join(", ")}`);
    }
    cpSync(resolve(root, "dist"), resolve(destination, "dist"), {
      recursive: true,
      // Declarations are for the compiler, not the running app.
      filter: (source) => relative(resolve(root, "dist"), source).split(sep)[0] !== "types",
    });
    // The build compiles workspace packages in; only zod stays an import.
    const manifest = { name: packageJson.name, version: packageJson.version, private: true, type: "module", exports, dependencies: { zod: packageJson.dependencies.zod } };
    writeFileSync(resolve(destination, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    staged.push(destination.slice(output.length + 1));
    stagePackage({ name: "zod", fromPackageJson: resolve(root, "package.json") }, destination);
  }

  for (const item of roots) {
    stagePackage({ fromPackageJson: desktopPackageJson, ...item }, output, true);
  }

  // Report package names with forward slashes on every host.
  return staged.map((entry) => entry.split(sep).join("/")).sort();
}

// Release jobs cross-package ARM64 on x64 runners (and Intel macOS on Apple
// silicon). TARGET names the packaged CPU, as for the sidecar and guest image.
export function targetArch(target = process.env.TARGET ?? "", hostArch = process.arch) {
  return target.startsWith("x86_64-") ? "x64" : target.startsWith("aarch64-") ? "arm64" : hostArch;
}

const outdirIndex = process.argv.indexOf("--outdir");
if (outdirIndex !== -1) {
  const outdir = process.argv[outdirIndex + 1];
  if (!outdir) throw new Error("--outdir requires a path.");
  const { root } = packageRoot("@openwork/agent-rules", resolve(desktopRoot, "../server/package.json"));
  const tsc = createRequire(pathToFileURL(resolve(root, "package.json"))).resolve("typescript/bin/tsc");
  rmSync(resolve(root, "dist/runtime"), { recursive: true, force: true });
  const compile = spawnSync(process.execPath, [tsc, "-p", "tsconfig.runtime.json"], { cwd: root, stdio: "inherit" });
  if (compile.error) throw compile.error;
  if (compile.status !== 0) process.exit(compile.status ?? 1);
  process.stdout.write(`${JSON.stringify({ staged: stageRuntimeNodeModules(outdir, { arch: targetArch() }) })}\n`);
}
