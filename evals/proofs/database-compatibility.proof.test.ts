import { spec, expect } from "@openwork/testkit";
import { databaseCompatibilityDiagnostics } from "../worlds/den-settings-diagnostics.ts";

const test = spec.world(databaseCompatibilityDiagnostics, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den"] },
});

const row = '[data-testid="diagnostics-database-compatibility"]';

test("an installation admin checks database compatibility without running SQL", async ({ world, user, probe, step, evidence }) => {
  const operator = user.on(world.operator);
  const adminPage = probe.on(world.operator);
  const owner = user.on(world.owner);
  await step("given: the installation admin opens Diagnostics", async () => {
    await operator.click({ role: "link", label: "Diagnostics" }, { timeoutMs: 90_000 });
    await operator.see({ testId: "diagnostics-installation" }, { timeoutMs: 90_000 });
    const title = (await adminPage.dom("main h1")).elements[0]?.text.trim();
    evidence.recordAssertionEvidence("The admin is on Diagnostics", title ?? "No title", title === "Diagnostics");
    expect(title).toBe("Diagnostics");
  });
  await step("after: the database row shows its engine, session time zone and text encoding", async () => {
    await operator.click({ text: "Database compatibility" });
    await operator.see({ text: "Session time zone" });
    const facts = (await adminPage.dom(`${row} dl`)).elements[0]?.text ?? "";
    const visible = /MySQL\s+\d+\.\d+\.\d+/.test(facts) && facts.includes("utf8mb4") && facts.includes("Text columns not using utf8mb4");
    evidence.recordAssertionEvidence("The admin can read the database facts", facts, visible);
    await operator.screenshot();
    expect(visible).toBe(true);
  });
  await step("then: the admin can copy the report to share it by hand", async () => {
    await operator.click({ testId: "diagnostics-copy-report" });
    await operator.see({ text: "Copied" });
    const copied = (await adminPage.dom('[data-testid="diagnostics-copy-report"]')).elements[0]?.text.trim();
    evidence.recordAssertionEvidence("Copy confirms the report was copied", copied ?? "No confirmation", copied === "Copied");
    expect(copied).toBe("Copied");
  });
  await step("then: the workspace owner cannot open installation details", async () => {
    await owner.click({ role: "link", label: "Diagnostics" });
    await owner.see({ testId: "diagnostics-installation-locked" }, { timeoutMs: 90_000 });
    await owner.notSee({ testId: "diagnostics-database-compatibility" });
    const count = (await probe.on(world.owner).dom(row)).elements.length;
    evidence.recordAssertionEvidence("The owner sees no compatibility row", `${count} database compatibility rows`, count === 0);
    await owner.screenshot();
    expect(count).toBe(0);
  });
});
