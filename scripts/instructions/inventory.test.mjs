import assert from "node:assert/strict";
import test from "node:test";
import { documentKind, isTextCandidate, textBlocks } from "./inventory.mjs";

test("inventory includes nested rules and architecture, not just root AGENTS", () => {
  for (const file of ["AGENTS.md", ".cursor/rules/source.mdc", ".cursorrules", "docs/a.mdx", ".clinerules"]) assert.equal(isTextCandidate(file), true);
  assert.equal(isTextCandidate("src/a.ts"), false);
  assert.equal(isTextCandidate(""), false);
  assert.equal(documentKind("apps/foo/AGENTS.md"), "instructions");
  assert.equal(documentKind(".opencode/skills/a/SKILL.md"), "skill-or-rule");
  assert.equal(documentKind("docs/architecture/foo.md"), "architecture-or-spec");
});

test("prose blocks preserve exact text and source lines, excluding frontmatter and fences", () => {
  const text = "---\nname: test\n---\n# Rule\n\n- First rule\n  continued\n- Second rule\n\n~~~ts\nconst fake = 'must';\n~~~\n\nJudgment.\n";
  assert.deepEqual(textBlocks(text), [
    { line: 6, text: "- First rule\n  continued" },
    { line: 8, text: "- Second rule" },
    { line: 14, text: "Judgment." },
  ]);
});

test("a shorter fence and a different fence character do not expose code as prose", () => {
  assert.deepEqual(textBlocks("````md\n```\n~~~\nnot prose\n````\nRetain."), [{ line: 6, text: "Retain." }]);
});
