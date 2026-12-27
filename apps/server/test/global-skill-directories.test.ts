import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkills } from "../src/skills.js";

const saved = { dir: process.env.OPENCODE_CONFIG_DIR, xdg: process.env.XDG_CONFIG_HOME };
afterEach(() => {
  for (const [key, value] of [["OPENCODE_CONFIG_DIR", saved.dir], ["XDG_CONFIG_HOME", saved.xdg]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function withSkill(run: (root: string, workspace: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "global-skills-"));
  try {
    const workspace = join(root, "project");
    await mkdir(workspace);
    await run(root, workspace);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeSkill(configDir: string, name: string) {
  await mkdir(join(configDir, "skills", name), { recursive: true });
  await writeFile(join(configDir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: A shared skill\n---\nBody\n`);
}

test("global skills are listed from OPENCODE_CONFIG_DIR", () => withSkill(async (root, workspace) => {
  process.env.OPENCODE_CONFIG_DIR = join(root, "custom");
  await writeSkill(join(root, "custom"), "from-config-dir");
  expect((await listSkills(workspace, true)).map((skill) => skill.name)).toContain("from-config-dir");
}));

test("global skills are listed from XDG_CONFIG_HOME", () => withSkill(async (root, workspace) => {
  delete process.env.OPENCODE_CONFIG_DIR;
  process.env.XDG_CONFIG_HOME = join(root, "xdg");
  await writeSkill(join(root, "xdg", "opencode"), "from-xdg");
  expect((await listSkills(workspace, true)).map((skill) => skill.name)).toContain("from-xdg");
}));
