import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { organizationSettingsWeb } from "../worlds/organization-settings.ts";

const test = spec.world(organizationSettingsWeb, {
  timeout: 600_000,
  resources: { surfaces: ["appWeb", "web"], services: ["den"] },
  needs: { commands: ["bun"] },
});

test("an owner edits their organization in OpenWork and finds the change in Den", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.app);
  const app = probe.on(world.app);
  const dashboard = user.on(world.dashboard);
  const den = probe.on(world.dashboard);
  const wait = { timeoutMs: 90_000 };
  const account = { testId: "account-status-menu" };
  const entry = { role: "menuitem", label: "Organization setting" } as const;
  const renamed = "Example Design Studio";
  const draft = "Finish preparing the team update";
  const rows = async () => (await app.dom('[role="menuitem"]')).elements.map(row => row.text);
  await owner.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });

  await step("before: personal Settings is available and organization controls are in Den", async () => {
    await dashboard.see({ role: "textbox", label: "Name" }, wait);
    await owner.see(account, wait);
    await owner.click(account);
    await owner.see({ role: "menuitem", label: "Settings" }, wait);
    await owner.notSee(entry);
    const menu = await rows();
    const ok = menu.includes("Settings") && !menu.includes(entry.label);
    evidence.recordAssertionEvidence("Personal settings works independently", menu.join(" · "), ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });

  await step("after: the owner can open Organization setting directly below Settings", async () => {
    await world.enable();
    await owner.reload();
    await owner.see("composer", { ...wait, editable: true });
    await owner.type("composer", draft);
    await owner.click(account);
    await owner.see(entry, wait);
    const menu = await rows();
    const index = menu.indexOf("Settings");
    const ok = index >= 0 && menu[index + 1] === entry.label;
    evidence.recordAssertionEvidence("The two settings entries are adjacent", menu.join(" · "), ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });

  await step("the owner saves a new name without leaving the app", async () => {
    await owner.click(entry);
    const field = { role: "textbox", label: "Name" } as const;
    await owner.see(field, { ...wait, editable: true });
    await owner.type(field, renamed, { replace: true });
    await owner.click({ role: "button", label: /^Back$/ });
    await owner.see({ testId: "workbot-draft-dialog" }, wait);
    await owner.click({ role: "button", label: "Stay" });
    await owner.see({ testId: "org-settings-save-bar" }, wait);
    await owner.click({ role: "button", label: "Save changes" });
    await probe.eventually(async () => (await app.dom('[data-testid="org-settings-save-bar"]')).elements.length, {
      within: 30_000, label: "The server confirms the save", until: n => n === 0,
    });
    const current = await app.url();
    const ok = current.includes("/settings/organization/org-settings");
    evidence.recordAssertionEvidence("General stays open", "In-app General page: " + ok, ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });

  await step("the standalone dashboard reads the saved name", async () => {
    await dashboard.reload();
    await dashboard.see({ role: "textbox", label: "Name" }, wait);
    const count = await probe.eventually(async () => (await den.dom('#identity input[value="Example Design Studio"]')).elements.length,
      { within: 30_000, until: n => n === 1 });
    evidence.recordAssertionEvidence("The dashboard independently loaded the new name", count + " matching name field", count === 1);
    await dashboard.screenshot();
    expect(count).toBe(1);
  });

  await step("the owner retraces Members, General and the original chat in both directions", async () => {
    const back = { role: "button", label: /^Back$/ } as const;
    const forward = { role: "button", label: /^Forward$/ } as const;
    const general = { role: "textbox", label: "Name" } as const;
    await owner.click({ role: "link", label: "Members" });
    await owner.see({ text: "Studio Teammate" }, wait);
    await owner.click(back);
    await owner.see(general, wait);
    await owner.screenshot();
    await owner.click(back);
    await owner.see("composer", wait);
    await owner.click(forward);
    await owner.see(general, wait);
    await owner.resizeViewport({ width: 680, height: 820, deviceScaleFactor: 1 });
    await owner.click(forward);
    await owner.see({ text: "Studio Teammate" }, wait);
    const current = await app.url();
    const ok = current.includes("/settings/organization/members");
    evidence.recordAssertionEvidence("Forward returns to Members in a narrow window", current.split("/settings/").at(-1) ?? "", ok);
    await owner.screenshot();
    expect(ok).toBe(true);
    await owner.click(back);
    await owner.see(general, wait);
    await owner.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  });

  await step("the owner checks membership and returns to the unsent message", async () => {
    await world.watchMembers();
    await owner.click({ role: "link", label: "Members" });
    await owner.see({ text: "Studio Teammate" }, wait);
    const marks = await probe.eventually(world.membersPaint, {
      within: 10_000, label: "Members heading and seeded directory are painted",
      until: value => value?.headingMs != null && value?.directoryMs != null,
    });
    const painted = marks?.headingMs != null && marks?.directoryMs != null;
    evidence.recordAssertionEvidence("Members painted after click", JSON.stringify(marks), painted);
    expect(painted).toBe(true);
    const role = { role: "button", label: "Role for Studio Teammate" } as const;
    await owner.click(role);
    await owner.click({ role: "option", label: /^Admin/ });
    await owner.see({ testId: "den-toast" }, wait);
    await owner.click({ role: "button", label: "Undo" });
    const reverted = await probe.eventually(async () =>
      (await app.dom('button[aria-label="Role for Studio Teammate"]')).elements[0]?.text.trim(),
      { within: 15_000, label: "Undo restores the original member role", until: text => text === "Member" });
    expect(reverted).toBe("Member");
    await owner.click({ role: "button", label: "Back to OpenWork" });
    await owner.see("composer", { ...wait, editable: true });
    const restored = await probe.eventually(async () => (await app.composer()).draftText, {
      within: 15_000, label: "The previous workspace and its draft are restored", until: text => text === draft,
    });
    evidence.recordAssertionEvidence("The original draft is intact", restored, restored === draft);
    await owner.screenshot();
    expect(restored).toBe(draft);
  });
});
