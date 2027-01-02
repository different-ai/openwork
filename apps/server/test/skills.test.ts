import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSkillContent, listSkills } from "../src/skills.js";

const skillFile = "---\nname: weekly-report\ndescription: Write the weekly report\n---\n\nSteps\n";

async function workspaceWithSkill(content: string) {
  const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-"));
  await mkdir(join(workspace, ".git"));
  const folder = join(workspace, ".opencode", "skills", "weekly-report");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), content, "utf8");
  return workspace;
}

test("lists a skill saved with a UTF-8 byte order mark", async () => {
  const plain = await listSkills(await workspaceWithSkill(skillFile), false);
  const marked = await listSkills(await workspaceWithSkill(`\uFEFF${skillFile}`), false);
  expect(plain.map((skill) => skill.name)).toEqual(["weekly-report"]);
  expect(marked.map((skill) => [skill.name, skill.description])).toEqual([["weekly-report", "Write the weekly report"]]);
});

test("does not add a second frontmatter block to a skill that starts with a byte order mark", () => {
  const payload = { name: "weekly-report", description: "Write the weekly report" };
  expect(buildSkillContent({ ...payload, content: `\uFEFF${skillFile}` })).toEqual(buildSkillContent({ ...payload, content: skillFile }));
});
