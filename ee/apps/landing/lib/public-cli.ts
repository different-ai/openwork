import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { buildCliTarGz } from "../../../../packages/cli/scripts/pack-cli";

export async function buildPublicCli(cliRoot: string) {
  const wrapper = join(cliRoot, "node_modules", "node-pty");
  const { optionalDependencies } = JSON.parse(readFileSync(join(wrapper, "package.json"), "utf8"));
  const { packages } = parse(readFileSync(join(cliRoot, "../../pnpm-lock.yaml"), "utf8"));
  const stage = mkdtempSync(join(tmpdir(), "openwork-pty-"));
  try {
    const bindings = [];
    for (const os of ["linux", "darwin", "win32"]) {
      for (const arch of ["x64", "arm64"]) {
        const filename = `node-pty-${os}-${arch}`;
        const name = `@lydell/${filename}`;
        const version = optionalDependencies[name];
        const integrity = packages[`${name}@${version}`]?.resolution?.integrity;
        if (!integrity) throw new Error(`Missing locked terminal binding: ${name}`);
        const response = await fetch(`https://registry.npmjs.org/${name}/-/${filename}-${version}.tgz`, {
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`Cannot download ${name}: ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== integrity) {
          throw new Error(`Integrity mismatch for ${name}`);
        }
        const root = join(stage, filename);
        mkdirSync(root);
        execFileSync("tar", ["-xzf", "-", "-C", root, "--strip-components=1", "--exclude=*.pdb"], { input: bytes });
        bindings.push({ name, root });
      }
    }
    const repo = join(cliRoot, "../..");
    const binary = join(repo, "ee/apps/landing/node_modules/.bin/esbuild");
    const bundle = (entry: string) => execFileSync(binary, [
      join(repo, entry), "--bundle", "--platform=node", "--format=esm", "--conditions=development",
      "--external:bun:sqlite", "--external:drizzle-orm/bun-sqlite", "--external:microsandbox",
    ], { maxBuffer: 12 * 1024 * 1024 });
    const version = JSON.parse(readFileSync(join(repo, "packages/sandbox-microsandbox/package.json"), "utf8")).dependencies.microsandbox;
    const runtime = ["microsandbox", "@microsandbox/types", ...["darwin-arm64", "linux-arm64-gnu", "linux-x64-gnu", "win32-x64-msvc"]
      .map(platform => `@superradcompany/microsandbox-${platform}`)].map(name => {
      const integrity = packages[`${name}@${version}`]?.resolution?.integrity;
      if (!integrity?.startsWith("sha512-")) throw new Error(`Missing locked sandbox dependency: ${name}`);
      return { name, version, integrity };
    });
    return buildCliTarGz(cliRoot, [{ name: "node-pty", root: wrapper }, ...bindings], [
      { rel: "target-host.mjs", mode: 0o644, content: bundle("apps/server/src/computers/target-host.ts") },
      { rel: "sandbox-adapter.mjs", mode: 0o644, content: bundle("packages/sandbox-microsandbox/src/index.ts") },
      { rel: "sandbox-runtime.json", mode: 0o644, content: Buffer.from(JSON.stringify(runtime)) },
    ]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
