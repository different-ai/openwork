import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { unassignedDraft } from "../worlds/unassigned-draft.ts";

const test = spec.world(unassignedDraft, {
  timeout: 300_000,
  resources: {
    surfaces: ["desktop"], services: ["den"],
    nativeReason: "The desktop can open the first composer without a workspace.",
  },
});

test("personal Settings keeps the first draft and returns typing to the composer", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.app);
  const app = probe.on(world.app);
  const wait = { timeoutMs: 60_000 };
  const draft = "Plan the next workshop";
  await step("before: type a draft before choosing a workspace", async () => {
    await owner.see("composer", { ...wait, editable: true });
    await owner.type("composer", draft);
    expect((await app.composer()).draftText).toBe(draft);
    await owner.screenshot();
    await owner.click({ testId: "account-status-menu" });
    await owner.click({ role: "menuitem", label: "Settings" });
    await owner.see({ role: "button", label: "Back to app" }, wait);
  });
  await step("after: keep typing without clicking the composer again", async () => {
    await owner.click({ role: "button", label: "Back to app" });
    await owner.see("composer", { ...wait, editable: true });
    const returned = await probe.eventually(async () => (await app.composer()).draftText,
      { within: 5_000, label: "The original draft returns", until: value => value === draft });
    expect(returned).toBe(draft);
    await probe.eventually(async () => (await app.dom("[data-composer-editor]:focus")).elements.length,
      { within: 10_000, label: "The draft has keyboard focus", until: count => count === 1 });
    await owner.press("s");
    const restored = await probe.eventually(async () => (await app.composer()).draftText,
      { within: 5_000, label: "Typing continues after the original draft", until: text => text === draft + "s" });
    evidence.recordAssertionEvidence("The original draft and the next keystroke are present", String(restored.length), restored === draft + "s");
    expect(restored).toBe(draft + "s");
    await owner.screenshot();
  });
});
