import { spec } from "@openwork/testkit";
import { meetingOwner } from "../worlds/extension-workspaces.ts";

const test = spec.world(meetingOwner, {
  timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});
const ready = { timeoutMs: 45_000 };

test("a meeting owner can check which saved items a teammate and their assistant can read", async ({ world, step, user }) => {
  const check = { role: "button", label: "Check access" } as const;
  await step("before: a direct editor can edit the saved note and ask about it", async () => {
    await world.share();
    await user.resizeViewport({ width: 1200, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see({ text: "Meetings" }, ready);
    await user.click({ text: "Meetings" });
    await user.see({ role: "button", label: "Open Design review" }, ready);
    await user.click({ role: "button", label: "Open Design review" });
    await user.see({ text: world.initial }, ready);
    await user.click({ text: "Share meeting · 2 members" });
    await user.click({ role: "button", label: "Manage access" });
    await user.see(check, ready);
    await user.click(check);
    await user.see({ text: "Direct access · editor." }, ready);
    await user.see({ text: "Can view, edit, and delete this item." }, ready);
    await user.see({ text: "Can ask the assistant about 1 item. Whole-workspace questions can include the member list." }, ready);
    await user.screenshot();
  });
  await step("after: a new assistant limit changes the answer without taking away editing", async () => {
    await world.hideNotesFromAssistant();
    await user.see({ text: "The meeting changed. Check access again." }, ready);
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.click(check);
    await user.see({ text: "Can ask questions without including any saved items. The member list stays private." }, ready);
    await user.see({ text: "Can view, edit, and delete this item." }, ready);
    await user.screenshot();
  });
  await step("a read-only grant and removal clear previous explanations", async () => {
    await world.restrict();
    await user.see({ text: "The meeting changed. Check access again." }, ready);
    await user.click(check);
    await user.see({ text: "Can view this item." }, ready);
    await user.see({ text: "Cannot ask the shared assistant." }, ready);
    await world.revoke();
    await user.see({ text: "The meeting changed. Check access again." }, ready);
    await user.click(check);
    await user.see({ text: "No direct or team access." }, ready);
    await user.screenshot();
  });
});
