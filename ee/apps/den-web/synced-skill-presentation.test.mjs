import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { countDiscoveryItems, githubDiscoveryResult } from "./app/(den)/dashboard/_components/github-discovery-result.ts";
import { itemMenuEntryState } from "./app/(den)/dashboard/_components/item-menu-entry.ts";
import { parseSkillCurrentSource } from "./app/(den)/dashboard/_components/skill-current-source.ts";
import { isSourceManagedSkill, skillShortcutLabel } from "./app/(den)/dashboard/_components/skill-preview-model.ts";

test("clean discovery keeps its success title and has no skipped section", () => {
  assert.deepEqual(githubDiscoveryResult(0, 10), { kind: "clean", title: "Discovery applied", skippedHeading: null, successSummary: null });
});

test("partial discovery separates the skipped count from the successful side", () => {
  assert.deepEqual(githubDiscoveryResult(1, 0), { kind: "partial", title: "Discovery applied with 1 skill skipped", skippedHeading: "Skipped skills", successSummary: "No items synced" });
  assert.deepEqual(githubDiscoveryResult(1, 1), { kind: "partial", title: "Discovery applied with 1 skill skipped", skippedHeading: "Skipped skills", successSummary: "1 item synced or already up to date" });
  assert.deepEqual(githubDiscoveryResult(2, 10), { kind: "partial", title: "Discovery applied with 2 skills skipped", skippedHeading: "Skipped skills", successSummary: "10 items synced or already up to date" });
});

test("the successful count deduplicates items and includes an unchanged existing version", () => {
  const existing = { id: "existing", latestVersion: { sourceRevisionRef: "previous-revision" } };
  assert.equal(countDiscoveryItems([existing, { ...existing }, { id: "new" }, null, {}]), 2);
  assert.equal(githubDiscoveryResult(1, countDiscoveryItems([existing])).successSummary, "1 item synced or already up to date");
});

function componentSource(filename) {
  return readFileSync(new URL(`./app/(den)/dashboard/_components/${filename}.tsx`, import.meta.url), "utf8");
}

test("the applied screen renders a warning, not a success icon, for partial results", () => {
  const screen = componentSource("github-integration-screen").split("function DiscoveryAppliedState(")[1];
  const icons = /\{partial\s*\?\s*\(([\s\S]*?)\)\s*:\s*\(([\s\S]*?)\)\}/.exec(screen);
  assert.ok(icons);
  assert.match(icons[1], /<TriangleAlert\b/);
  assert.doesNotMatch(icons[1], /<CheckCircle2\b/);
  assert.match(icons[2], /<CheckCircle2\b/);
  assert.match(screen, /<ItemSection\b[^>]*heading="h3"/);
  assert.match(screen, /partial\s*\?\s*result\.successSummary/);
});

test("both routes are safe if a synced skill is attached to a plugin from another repo", () => {
  for (const name of ["skill-detail-screen", "skill-editor-screen"]) {
    const source = componentSource(name);
    assert.match(source, /<SyncedSkillNotice source=\{skill\.syncedSource\} \/>/);
    assert.doesNotMatch(source, /sourceRepositoryUrl/);
  }
  const notice = componentSource("synced-skill-notice");
  assert.match(notice, /Synced from a connected repository/);
  assert.match(notice, /live=\{false\}/);
  assert.match(notice, /action=\{current \?/);
  assert.match(notice, /href=\{current\.href\}/);
});

test("the skill handoff uses the server file link, branch root, or no action", () => {
  const source = { provider: "github", repositoryOwner: "example-org", repositoryName: "writing-kit" };
  const file = "https://github.com/example-org/writing-kit/blob/docs%2Fcurrent/skills/Brand%20caf%C3%A9/SKILL.md";
  const root = "https://github.com/example-org/writing-kit/tree/docs%2Fcurrent";
  assert.deepEqual(parseSkillCurrentSource({ ...source, webUrl: file }), { repository: "example-org/writing-kit", href: file, actionLabel: "Open file" });
  assert.deepEqual(parseSkillCurrentSource({ ...source, webUrl: root }), { repository: "example-org/writing-kit", href: root, actionLabel: "Open repository" });
  assert.equal(parseSkillCurrentSource(undefined), null);
  assert.equal(parseSkillCurrentSource({ ...source, webUrl: file.replace("writing-kit", "other-repo") }), null);
  assert.equal(parseSkillCurrentSource({ ...source, webUrl: file.replace("github.com", "github.com.example.test") }), null);
});

test("a disabled reason disables an item and wins over its link or an explicit false", () => {
  assert.deepEqual(itemMenuEntryState({ disabledReason: "Change it in the repository" }), { href: undefined, disabled: true });
  assert.deepEqual(itemMenuEntryState({ href: "/edit", disabled: false, disabledReason: "Change it in the repository" }), { href: undefined, disabled: true });
  assert.deepEqual(itemMenuEntryState({ href: "/edit" }), { href: "/edit", disabled: undefined });
  assert.deepEqual(itemMenuEntryState({ disabled: true }), { href: undefined, disabled: true });
});

test("only source-managed skills show the View skill shortcut", () => {
  assert.equal(skillShortcutLabel(isSourceManagedSkill("connector", null)), "View skill");
  assert.equal(skillShortcutLabel(isSourceManagedSkill("cloud", "connector-id")), "View skill");
  assert.equal(skillShortcutLabel(isSourceManagedSkill("cloud", " ")), "Edit skill");
  assert.equal(skillShortcutLabel(isSourceManagedSkill("cloud", null)), "Edit skill");
});
