import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { orgSettingsNavigationWorld } from "../worlds/org-settings-navigation.ts";

const test = spec.world(orgSettingsNavigationWorld, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den"] },
});

test("an owner sees connectors directly after desktop diagnostics", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.owner);
  const page = probe.on(world.owner);
  await step("the owner opens Diagnostics from Settings", async () => {
    await owner.click({ role: "link", label: "Diagnostics" });
    await owner.see({ testId: "diagnostics-desktop" }, { timeoutMs: 90_000 });
    const title = (await page.dom("main h1")).elements.map(item => item.text.trim());
    evidence.recordAssertionEvidence("Desktop checks are still on Diagnostics", title.join(", "), title.includes("Diagnostics"));
    expect(title).toContain("Diagnostics");
  });
  await step("after: Connectors follows Desktop app without a provider list", async () => {
    await owner.see({ testId: "diagnostics-connectors" });
    const count = (await page.dom("#diagnostics-providers")).elements.length;
    await owner.screenshot();
    evidence.recordAssertionEvidence("No provider list appears above Connectors", `${count} provider sections`, count === 0);
    expect(count).toBe(0);
  });
  await step("the owner can still refresh checks and copy a report", async () => {
    await owner.see({ testId: "diagnostics-check-now" });
    await owner.see({ testId: "diagnostics-copy-report" });
    const actions = (await page.dom('[data-testid="diagnostics-check-now"], [data-testid="diagnostics-copy-report"]')).elements;
    evidence.recordAssertionEvidence("Both report actions are present", actions.map(item => item.text).join(", "), actions.length === 2);
    expect(actions).toHaveLength(2);
  });
});
