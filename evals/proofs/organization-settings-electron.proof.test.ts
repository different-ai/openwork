import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { organizationSettingsDesktop } from "../worlds/organization-settings.ts";

const test = spec.world(organizationSettingsDesktop, {
  timeout: 600_000,
  resources: {
    surfaces: ["desktop"], services: ["den"],
    nativeReason: "Exercise the native hash route and load the directory through the desktop main process after reload.",
  },
});

test("an owner can return to the directory after reloading the desktop window", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.app);
  const desktop = probe.on(world.app);
  const wait = { timeoutMs: 90_000 };
  const row = { role: "menuitem", label: "Organization setting" } as const;

  const draft = "Keep this unsent desktop draft"
  await owner.see("composer", { editable: true, ...wait })
  await owner.type("composer", draft)
  expect((await desktop.composer()).draftText).toBe(draft)

  await step("before: the owner finds organization controls next to personal Settings", async () => {
    await owner.see({ testId: "account-status-menu" }, wait);
    await owner.click({ testId: "account-status-menu" });
    await owner.see(row, wait);
    const rows = (await desktop.dom('[role="menuitem"]')).elements.map(item => item.text);
    const index = rows.indexOf("Settings");
    const ok = index >= 0 && rows[index + 1] === row.label;
    evidence.recordAssertionEvidence("Organization setting immediately follows Settings", rows.join(" · "), ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });

  await step("the owner opens Members in this window", async () => {
    await owner.click(row);
    await owner.see({ role: "textbox", label: "Name" }, wait);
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
    const hash = await desktop.hash();
    const ok = hash.startsWith("#/settings/organization/members");
    evidence.recordAssertionEvidence("The native route points to Members", "Members open: " + ok, ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });

  await step("the unassigned composer keeps its draft across a settings visit", async () => {
    await owner.click({ role: "button", label: "Back to OpenWork" })
    await owner.see("composer", { editable: true, ...wait })
    expect((await desktop.composer()).draftText).toBe(draft)
    await owner.click({ testId: "account-status-menu" })
    await owner.click(row)
    await owner.click({ role: "link", label: "Members" })
    await owner.see({ text: "Studio Teammate" }, wait)
  })

  await step("after: a reload brings back the same people in Members", async () => {
    await owner.reload();
    await owner.see({ text: "Studio Teammate" }, wait);
    await owner.see({ text: "Studio Owner" }, wait);
    const hash = await desktop.hash();
    const ok = hash.startsWith("#/settings/organization/members");
    evidence.recordAssertionEvidence("The desktop restored the directory", "Both people loaded on Members: " + ok, ok);
    await owner.screenshot();
    expect(ok).toBe(true);
  });
});
