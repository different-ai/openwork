import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { localModulePreview } from "../worlds/local-module-preview.ts";

const test = spec.world(localModulePreview, { timeout: 180_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a signed-out developer previews an example from the CLI, uses its control and removes it", async ({ world, agent, user, probe, step, evidence }) => {
  const button = { role: "button", label: "Add note" } as const;
  const nativeLabel = '[data-composer-actions] button[aria-label="Run task"] span:not(.sr-only):not([aria-hidden])';
  await step("before: the active workspace has no preview or installed modules", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    expect(await world.inspect()).toMatchObject({ preview: null, pending: null, installed: [] });
    await user.notSee(button);
    await user.screenshot();
  });
  await step("the CLI proposes a local module and the person approves its permissions", async () => {
    expect(await world.propose()).toEqual({ moduleId: "local-notes", status: "awaiting_review" });
    await user.see({ text: "Local notes" });
    expect(await world.inspect()).toMatchObject({ preview: null, pending: "local-notes" });
    await user.click({ role: "button", label: "Allow module" });
    await user.see(button);
    expect((await probe.dom(nativeLabel)).elements.map(element => element.text)).toContain("Run task");
    expect(await world.inspect()).toMatchObject({ preview: { id: "local-notes", actions: expect.arrayContaining([
      expect.objectContaining({ kind: "local", code: "return 'Characters: ' + input.text.length" }),
    ]) }, installed: [] });
  });
  await step("after: the example edits a real draft and disappears when discarded", async () => {
    await user.click(button);
    const state = await probe.eventually(() => probe.composer(), {
      within: 5_000, label: "a local note in the unsent draft", until: value => value.draftText.trim() === "Note:",
    });
    expect(state.userMessageCount).toBe(0);
    await user.screenshot();
    await agent.run("modules.discard");
    await user.notSee(button);
    expect((await probe.dom(nativeLabel)).elements.map(element => element.text)).not.toContain("Run task");
    expect(await world.inspect()).toMatchObject({ preview: null, pending: null, installed: [] });
    const retained = (await probe.composer()).draftText === state.draftText;
    evidence.recordAssertionEvidence("Removing the preview preserves the draft", `The caller supplied no Den account. Draft: ${state.draftText}`, retained);
    expect(retained).toBe(true);
    await user.screenshot();
  });
  await step("a replacement can send only the exact draft confirmed by the person", async () => {
    const replacement = { role: "button", label: "Review and send" } as const;
    await user.type("composer", "Review these notes");
    const draft = (await probe.composer()).draftText;
    expect(draft).toContain("Review these notes");
    await agent.run("modules.preview", { manifest: {
      id: "review-notes", name: "Review notes", version: "1", reason: "Review the full draft before sending.",
      permissions: ["composer.replace", "composer.read", "composer.send"],
      actions: [{ id: "review", kind: "send", input: "draft", title: replacement.label }],
      placements: [{ target: "composer.button.send", position: "replace", action: "review" }],
    } });
    await user.click({ role: "button", label: "Allow module" });
    await user.see(replacement);
    await user.notSee({ role: "button", label: "Run task" });
    const send = (await world.catalog()).find(item => item.title === replacement.label);
    expect(send).toMatchObject({ confirmation: "always", provider: { id: "review-notes", kind: "extension" } });
    await user.click(replacement);
    expect((await probe.dom('[role="alertdialog"]')).elements[0]?.text).toContain(draft);
    await user.screenshot();
    await user.click({ role: "button", label: "Cancel" });
    expect(await probe.composer()).toMatchObject({ userMessageCount: 0, draftText: draft });
    await user.click(replacement);
    await user.click({ role: "button", label: "Send message" });
    await user.see({ text: "The notes are ready for review." }, { timeoutMs: 45_000 });
    const sent = (await probe.composer()).userMessageCount;
    evidence.recordAssertionEvidence("Only the confirmed message reached the fixture chat", `Messages after cancel: 0. After confirmation: ${sent}.`, sent === 1);
    expect(sent).toBe(1);
    await user.screenshot();
    await agent.run("modules.discard");
    await user.see({ role: "button", label: "Run task" });
  });
  await step("switching workspace in the same window retires the preview and its agent actions", async () => {
    const before = await world.selection();
    expect(before.id).toEqual(world.workspaceId);
    await world.propose();
    await user.click({ role: "button", label: "Allow module" });
    await user.see(button);
    const prefix = "module.local-notes.";
    const hasPreviewAction = async () => (await world.catalog()).some(item => String(item.id).startsWith(prefix));
    expect(await hasPreviewAction()).toBe(true);
    await agent.run("workspace.create", { path: world.secondPath });
    const after = await probe.eventually(() => world.selection(), {
      label: "the second workspace is active", within: 45_000, until: value => !!value.id && value.id !== before.id,
    });
    expect(after.lifetime).toBe(before.lifetime);
    await user.notSee(button);
    expect(await world.inspect()).toMatchObject({ preview: null, pending: null, installed: [] });
    const retired = !await hasPreviewAction();
    evidence.recordAssertionEvidence("Preview stays in its original workspace", "Same window, second workspace, no local module commands.", retired);
    expect(retired).toBe(true);
    await user.screenshot();
  });
});
