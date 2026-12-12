import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { orgSettingsNavigationWorld } from "../worlds/org-settings-navigation.ts";

const test = spec.world(orgSettingsNavigationWorld, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den"] },
});

test("an owner jumps to sandbox settings without losing an organization draft", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.owner);
  const page = probe.on(world.owner);
  await step("General lists the available settings above the first field", async () => {
    await owner.see({ role: "link", label: "Sandboxes" }, { timeoutMs: 90_000 });
    const links = (await page.dom('nav[aria-label="On this page"] a')).elements.map((link) => link.text.trim());
    const ok = links.includes("Computers") && links.includes("Sandboxes") && links.includes("Owner controls");
    await owner.screenshot();
    evidence.recordAssertionEvidence("The owner can jump to computer rules, sandboxes and owner controls", links.join(", "), ok);
    expect(ok).toBe(true);
  });
  await step("editing the organization name keeps one set of computer rules", async () => {
    await owner.type({ role: "textbox", label: "Name" }, " Draft");
    await owner.see({ testId: "org-settings-save-bar" });
    const count = (await page.dom('#computers')).elements.length;
    await owner.screenshot();
    evidence.recordAssertionEvidence("Computers appears once while editing", `${count} sections`, count === 1);
    expect(count).toBe(1);
  });
  await step("after: Sandboxes takes the owner to the connection settings with the draft still available", async () => {
    await owner.click({ role: "link", label: "Sandboxes" });
    await owner.see({ testId: "sandbox-link-section" });
    const url = await page.url();
    const ok = url.endsWith("#sandboxes") && (await page.dom('#sandboxes:target [data-testid="sandbox-link-section"]')).elements.length === 1;
    await owner.screenshot();
    evidence.recordAssertionEvidence("The selected section contains the sandbox connection", `Destination: ${url.split("#").pop()}`, ok);
    expect(ok).toBe(true);
    await owner.click({ role: "button", label: "Discard" });
    await owner.notSee({ testId: "org-settings-save-bar" });
  });
});
