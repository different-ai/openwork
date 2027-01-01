import { spec } from "@openwork/testkit";
import { extensionWorkspaces } from "../worlds/extension-workspaces.ts";

const test = spec.world(extensionWorkspaces, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("a teammate reviews the saved notes for a question in Meetings", async ({ world, step, user }) => {
  const second = "I will send the brief on Thursday.";
  await step("before: an editor has two saved notes and the whole-meeting assistant", async () => {
    await world.share();
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    await user.see({ role: "button", label: "Open Design review" }, ready);
    await user.click({ role: "button", label: "Open Design review" });
    await user.see({ text: world.initial }, ready);
    await user.type({ label: "Meeting notes" }, second);
    await user.click({ role: "button", label: "Add note" });
    await user.see({ text: second }, ready);
    await user.notSee({ text: "1 note selected" });
    await user.screenshot();
  });

  await step("after: one selected note excludes previous messages and the directory", async () => {
    await user.click({ role: "button", label: "Ask about this note", nth: 0 });
    await user.see({ text: "1 note selected" });
    await user.see({ text: "No member list or prior messages." });
    await user.see({ text: /of 98,?304 bytes/ });
    await user.screenshot();
    await user.click({ role: "button", label: "Include note" });
    await user.see({ text: "2 notes selected" });
    await user.click({ role: "button", label: "Remove from question", nth: 1 });
    await user.see({ text: "1 note selected" });
  });

  await step("a changed note needs review before the editor can ask about the new version", async () => {
    await user.click({ role: "button", label: "Edit note", nth: 0 });
    await user.type({ label: "Meeting notes" }, " The cover needs a final check.");
    await user.click({ role: "button", label: "Save edit" });
    const warning = { text: "A selected note changed or is unavailable. Review your selection before asking." };
    await user.see(warning, ready);
    await user.screenshot();
    await user.click({ role: "button", label: "Use updated note" });
    await user.notSee(warning);
    await user.click({ role: "button", label: "Use whole meeting" });
    await user.notSee({ text: "1 note selected" });
    await user.click({ role: "button", label: "Ask about this note", nth: 1 });
    await world.restrict();
    await user.see({ text: "limited" }, ready);
    await user.notSee({ text: second });
    await user.notSee({ text: "Meeting assistant" });
    await user.notSee({ role: "button", label: "Ask about this note" });
  });
});
