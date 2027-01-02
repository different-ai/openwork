import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { extensionRealtimeDesktop } from "../worlds/extension-realtime.ts";

const test = spec.world(extensionRealtimeDesktop, {
  timeout: 480_000,
  resources: { surfaces: ["desktop"], services: ["den"],
    nativeReason: "Verify the installed Desktop renderer, Electron session and workspace draft after the room process restarts." },
});
const ready = { timeoutMs: 60_000 };
const notes = { label: "Meeting notes" };

test("Desktop keeps a draft and catches up through a room process restart", async ({ world, step, user, probe, evidence }) => {
  const draft = "Review the crop marks.";
  await step("before: a member types a draft in the installed Desktop notebook", async () => {
    await user.resizeViewport({ width: 1220, height: 830, deviceScaleFactor: 1 });
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    const open = { role: "button", label: "Open Design review" } as const;
    await user.see(open, ready);
    await user.click(open);
    await user.see({ text: "The team picked the blue cover." }, ready);
    await probe.eventually(async () => world.joined(), { label: "Desktop joined a live room", within: 10_000, until: value => value });
    await user.type(notes, draft);
    await user.screenshot();
  });
  await step("after: a commit while the room is down arrives and the draft saves exactly once", async () => {
    const during = "The proof is ready for review.";
    await world.interrupt(during);
    await user.see({ text: during }, ready);
    await user.see(notes, { value: draft });
    await probe.eventually(async () => world.joined(), { label: "Desktop rejoined the new room process", within: 30_000, until: value => value });
    await world.change("Collect feedback by Friday.");
    await user.see({ text: "Collect feedback by Friday." }, ready);
    await user.click({ role: "button", label: "Add note" });
    await user.see({ text: draft }, ready);
    const saved = await world.count(draft);
    evidence.recordAssertionEvidence("The draft is saved once after the room restarts", `Saved copies: ${saved}`, saved === 1);
    expect(saved).toBe(1);
    await user.screenshot();
  });
  await step("revocation removes the active notebook on Desktop", async () => {
    await world.revoke();
    await user.see({ text: /Access ended/ }, ready);
    await user.notSee({ text: draft });
    await user.screenshot();
  });
});
