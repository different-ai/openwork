import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionWorkspaces } from "../worlds/extension-workspaces.ts";

const test = spec.world(extensionWorkspaces, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("an assigned teammate can edit only the meetings the owner shares with them", async ({ world, step, user, evidence }) => {
  const note = "I will send the brief on Thursday.";
  await step("before sharing, the teammate has the extension but sees no meeting", async () => {
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    await user.see({ text: "Create a meeting or ask a teammate to share one." }, ready);
    await user.notSee({ text: "Design review" });
    await user.screenshot();
  });

  await step("before: the editor sees both saved notes and the whole-meeting assistant", async () => {
    await world.share();
    const open = { role: "button", label: "Open Design review" } as const;
    await user.see(open, ready);
    await user.click(open);
    await user.see({ text: world.initial }, ready);
    await user.type({ label: "Meeting notes" }, note);
    await user.click({ role: "button", label: "Add note" });
    await user.see({ text: note }, ready);
    const saved = await world.editorNotes();
    evidence.recordAssertionEvidence("The owner's copy includes the editor's change", saved.join(" "), saved.includes(note));
    expect(saved).toEqual([note]);
    await user.screenshot();
  });

  await step("after: the editor selects one saved note and sees which inputs the question will include", async () => {
    await user.click({ role: "button", label: "Ask about this note", nth: 0 });
    await user.see({ text: "1 note selected" });
    await user.see({ text: "No member list or prior messages." });
    await user.screenshot();
    await user.click({ role: "button", label: "Include note" });
    await user.see({ text: "2 notes selected" });
    await user.click({ role: "button", label: "Remove from question", nth: 1 });
    await user.see({ text: "1 note selected" });
    await world.revise();
    await user.see({ text: "A selected note changed or is unavailable. Review your selection before asking." }, ready);
    await user.click({ role: "button", label: "Use updated note" });
    await user.notSee({ text: "A selected note changed or is unavailable. Review your selection before asking." });
    await user.click({ role: "button", label: "Use whole meeting" });
    await user.notSee({ text: "1 note selected" });
  });

  await step("the owner limits this open meeting to one note and the second note and assistant disappear", async () => {
    await world.restrict();
    await user.see({ text: "limited" }, ready);
    await user.see({ text: world.revised });
    await user.notSee({ text: note });
    await user.notSee({ label: "Meeting notes" });
    await user.notSee({ text: "Meeting assistant" });
    await user.notSee({ role: "button", label: "Edit note" });
    await user.screenshot();
  });

  await step("the owner revokes access and the open page hides the notes without a reload", async () => {
    await world.revoke();
    await user.see({ text: "Access ended. Ask the meeting owner to share it again." }, ready);
    await user.notSee({ text: note });
    await user.notSee({ text: world.initial });
    await user.notSee({ text: world.revised });
    await user.notSee({ label: "Meeting notes" });
    await user.screenshot();
  });
});
