import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedManagedOpencodePluginDeps } from "../src/selfhost-web.js";

test("managed plugin dependencies only probe the engine before a needed, compatible install", async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-plugin-deps-"));
  const globalConfig = join(root, ".config", "opencode");
  const projectConfig = join(root, ".opencode");
  const explicitConfig = join(root, "extra");
  const input = {
    archive: join(root, "deps.tgz"),
    cwd: root,
    env: { HOME: root, OPENCODE_CONFIG_DIR: explicitConfig },
    workspaceDirs: [root],
    bin: process.execPath,
    expectedVersion: Bun.version,
  };
  const phases: string[] = [];
  const extracts: string[] = [];
  const startup = channel("openwork.desktop.startup-phase");
  const record = (event: unknown) => {
    const { name, type } = event as { name: string; type: string };
    if (type === "start") phases.push(name);
    if (name === "plugin-deps.extract") extracts.push(type);
  };
  startup.subscribe(record);
  try {
    await mkdir(join(globalConfig, "node_modules"), { recursive: true });
    await mkdir(projectConfig);
    await mkdir(explicitConfig);
    await writeFile(join(projectConfig, "package.json"), "local");
    await writeFile(join(explicitConfig, "package-lock.json"), "local");
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(join(root, "package-lock.json"), "{}");
    execFileSync("tar", ["-czf", input.archive, "node_modules", "package.json", "package-lock.json"], { cwd: root });

    expect(await seedManagedOpencodePluginDeps(input)).toEqual([]);
    expect(phases).toEqual([]);

    await rm(join(projectConfig, "package.json"));
    await rm(join(explicitConfig, "package-lock.json"));
    phases.length = 0;
    expect(await seedManagedOpencodePluginDeps({ ...input, expectedVersion: "mismatch" })).toEqual([]);
    expect(phases).toEqual(["engine.version-probe"]);

    phases.length = 0;
    const results = await seedManagedOpencodePluginDeps(input);
    expect(phases.filter(name => name === "engine.version-probe")).toHaveLength(1);
    expect(phases.indexOf("plugin-deps.extract")).toBeGreaterThan(phases.indexOf("engine.version-probe"));
    expect(results.filter(({ result }) => result.seeded)).toHaveLength(2);
    // Both folders unpack at the same time: the second starts before the first ends.
    expect(extracts.slice(0, 2)).toEqual(["start", "start"]);
    for (const dir of [projectConfig, explicitConfig]) {
      expect(await readFile(join(dir, "package.json"), "utf8")).toBe("{}");
    }
  } finally {
    startup.unsubscribe(record);
    await rm(root, { recursive: true, force: true });
  }
});
