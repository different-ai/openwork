import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionWorkspaces } from "../worlds/extension-workspaces.ts";

const test = spec.world(extensionWorkspaces, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("an assigned teammate can edit only the meetings the owner shares with them", async ({ world, step, user, evidence, probe }) => {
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

  await step("after the owner grants editor access, the teammate can save a note the owner can read", async () => {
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

  await step("the teammate mentions the meeting in chat and the model receives what they can read", async () => {
    await user.click({ role: "button", label: "Back to chat" });
    await user.see("composer", { ...ready, editable: true });
    await user.type("composer", "@Design");
    await user.see({ text: "Design review" }, ready);
    await user.screenshot();
    await user.click({ text: "Design review" });
    await user.type("composer", world.question);
    const draft = await probe.eventually(async () => (await probe.dom('[data-composer-editor] [data-composer-badge="extension-item"]')).elements.length,
      { within: 10_000, label: "The meeting is a chip in the message", until: count => count === 1 });
    expect(draft).toBe(1);
    await user.see({ text: "@Design review" }, ready);
    await user.screenshot();
    await user.press("Enter");
    await user.see({ text: "The blue cover." }, ready);
    const received = world.modelInput();
    evidence.recordAssertionEvidence("The model received both saved notes", String(received.length), received.includes(world.initial) && received.includes(note));
    expect(received).toContain("@Design review");
    expect(received).toContain(world.initial);
    expect(received).toContain(note);
    await user.screenshot();
    await user.click({ text: "Meetings" });
    await user.click({ role: "button", label: "Open Design review" });
    await user.see({ text: note }, ready);
  });

  await step("the owner limits this open meeting to one note and the second note and assistant disappear", async () => {
    await world.restrict();
    await user.see({ text: "limited" }, ready);
    await user.see({ text: world.initial });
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
    await user.notSee({ label: "Meeting notes" });
    await user.screenshot();
  });
});
