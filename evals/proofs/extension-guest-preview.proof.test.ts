import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { meetingOwner } from "../worlds/extension-workspaces.ts";

const test = spec.world(meetingOwner, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("an owner previews the fields a guest will receive before issuing or replacing a link", async ({ world, step, user, probe }) => {
  const preview = { role: "button", label: "Preview guest access" } as const;
  const create = { role: "button", label: "Create guest link" } as const;
  const guest = "reviewer@example.test";
  await step("before: the guest has no link while the owner reviews all saved fields", async () => {
    await user.resizeViewport({ width: 1180, height: 840, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    await user.see({ role: "button", label: "Open Design review" }, ready);
    await user.click({ role: "button", label: "Open Design review" });
    await user.see({ text: world.initial }, ready);
    await user.click({ text: "Share meeting · 1 member" });
    await user.type({ label: "Guest email" }, guest);
    await user.click(preview);
    await user.see({ text: "All current and future notes · Read only" }, ready);
    const panel = await probe.on(world.app).dom('section[aria-label="Guest preview"]');
    expect(panel.elements[0].text).toContain(world.initial);
    expect(panel.elements[0].text).toContain("Sponsored by");
    await user.notSee({ label: "Guest link" });
    await user.screenshot();
  });
  await step("after: confirming creates one revocable link and replacing it takes a separate decision", async () => {
    await user.click(create);
    await user.see({ label: "Guest link" }, ready);
    await user.type({ label: "Guest email" }, guest);
    await user.click(preview);
    await user.see({ text: "Replacing the invitation will stop the existing link immediately." }, ready);
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.screenshot();
    await user.click({ role: "button", label: "Back to editing" });
    await user.notSee({ role: "button", label: "Replace guest link" });
    await user.click({ role: "button", label: "Revoke link" });
    await user.see({ text: "Guest link revoked." }, ready);
    await user.notSee({ label: "Guest link" }, ready);
  });
  await step("an app preview shows both visible records, all fields and only granted writes", async () => {
    await world.shareForReview(guest);
    await user.see({ role: "button", label: "Change guest access" }, ready);
    await user.click({ role: "button", label: "Change guest access" });
    await user.click(preview);
    await user.see({ text: "Visible now · 2" }, ready);
    const panel = await probe.on(world.app).dom('section[aria-label="Guest preview"]');
    const text = panel.elements[0].text;
    for (const field of [world.initial, "Send the proof", "assignedTo", "done", "false", "notes · View · Edit", "tasks · View"]) {
      expect(text).toContain(field);
    }
    expect(text).not.toContain("Private follow-up");
    expect(text).not.toContain("tasks · View · Edit");
    await user.screenshot();
    await world.share();
    await user.see({ text: "The invitation or workspace changed. Review the new preview before sharing." }, ready);
    await user.notSee({ role: "button", label: "Confirm guest changes" });
  });
});
