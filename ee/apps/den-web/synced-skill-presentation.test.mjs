import assert from "node:assert/strict";
import { test } from "node:test";
import { githubDiscoveryResult } from "./app/(den)/dashboard/_components/github-discovery-result.ts";
import { itemMenuEntryState } from "./app/(den)/dashboard/_components/item-menu-entry.ts";
import { isSourceManagedSkill, skillShortcutLabel } from "./app/(den)/dashboard/_components/skill-preview-model.ts";

test("clean discovery keeps its success title and has no skipped section", () => {
  assert.deepEqual(githubDiscoveryResult(0), { kind: "clean", title: "Discovery applied", skippedHeading: null });
});

test("partial discovery uses the skipped count (not a retention claim)", () => {
  assert.deepEqual(githubDiscoveryResult(1), { kind: "partial", title: "Sync finished with 1 skill skipped", skippedHeading: "Skipped skills" });
  assert.deepEqual(githubDiscoveryResult(2), { kind: "partial", title: "Sync finished with 2 skills skipped", skippedHeading: "Skipped skills" });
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
