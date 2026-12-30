import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { localModulePreview } from "../worlds/local-module-preview.ts";

const test = spec.world(localModulePreview, { timeout: 150_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a reviewed local rewrite replaces only this selection and refuses a stale editor revision", async ({ world, user, probe, agent, step }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const original = "NOTES about NOTES";
  const apply = button("Replace selection");
  const select = async () => {
    await user.click("composer");
    await user.press("Meta+ArrowRight");
    for (let i = 0; i < 5; i++) await user.press("Shift+ArrowLeft");
    await user.click(button("Sentence case"));
    await user.see(apply, { timeoutMs: 10_000 });
  };
  await step("preview only the last of two matching words and cancel", async () => {
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await world.propose("rewrite-selection");
    await user.click(button("Allow module"));
    await user.type("composer", original);
    await select();
    expect((await probe.dom('[aria-label="Review selection edit"] del')).elements[0]?.text).toBe("NOTES");
    expect((await probe.dom('[aria-label="Review selection edit"] ins')).elements[0]?.text).toBe("Notes");
    await user.screenshot();
    await user.click(button("Cancel edit"));
    expect((await probe.composer()).draftText).toBe(original);
  });
  await step("apply a precise edit and undo it with the native editor", async () => {
    await select();
    await user.click(apply);
    expect((await probe.composer()).draftText).toBe("NOTES about Notes");
    await user.screenshot();
    await user.click("composer");
    await user.press("Meta+Z");
    expect((await probe.composer()).draftText).toBe(original);
  });
  await step("do not apply a proposal after the paragraph has changed", async () => {
    await select();
    await user.click("composer");
    await user.press("Meta+ArrowRight");
    await user.press("x");
    const changed = (await probe.composer()).draftText;
    expect(changed).not.toBe(original);
    await user.click(apply);
    await user.see({ text: /The text changed/ });
    await user.screenshot();
    await agent.run("modules.discard");
    await user.notSee(button("Sentence case"));
    expect(await probe.composer()).toMatchObject({ draftText: changed, userMessageCount: 0 });
  });
});
