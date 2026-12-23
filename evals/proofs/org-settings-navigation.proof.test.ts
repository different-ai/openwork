import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { orgSettingsNavigationWorld } from "../worlds/org-settings-navigation.ts";

const test = spec.world(orgSettingsNavigationWorld, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den"] },
});

test("an owner manages remote access and sandbox hosting from Computers instead of General", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.owner);
  const page = probe.on(world.owner);
  const wait = { timeoutMs: 90_000 };
  await step("General only loads organization settings", async () => {
    await owner.see({ role: "link", label: "Email domains" }, wait);
    const count = (await page.dom('#computers, #sandboxes, nav[aria-label="On this page"] a[href="#computers"], nav[aria-label="On this page"] a[href="#sandboxes"]')).elements.length;
    await owner.screenshot();
    evidence.recordAssertionEvidence("No computer controls or dead links remain in General", `${count} computer sections or links`, count === 0);
    expect(count).toBe(0);
  });
  await step("the owner finds Computer settings on the inventory page", async () => {
    await owner.click({ role: "link", label: "Computers" });
    await owner.see({ role: "link", label: "Computer settings" }, wait);
    const count = (await page.dom('a[href="/dashboard/computers?tab=settings"]')).elements.length;
    await owner.screenshot();
    evidence.recordAssertionEvidence("The inventory has one link to its settings", `${count} links`, count === 1);
    expect(count).toBe(1);
  });
  await step("after: one loaded remote access control and one sandbox section", async () => {
    await owner.click({ role: "link", label: "Computer settings" });
    await owner.see({ role: "button", label: "What other devices can do on computers" }, wait);
    await owner.see({ testId: "sandbox-link-section" }, wait);
    const count = (await page.dom('#computers')).elements.length;
    const sandboxes = (await page.dom('#sandboxes')).elements.length;
    await owner.screenshot();
    const ok = count === 1 && sandboxes === 1;
    evidence.recordAssertionEvidence("Both settings are present exactly once", `${count} computer rules section, ${sandboxes} sandbox section`, ok);
    expect(ok).toBe(true);
  });
});
