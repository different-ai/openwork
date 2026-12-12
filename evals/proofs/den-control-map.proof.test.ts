import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { denControlMapWorld } from "../worlds/den-control-map.ts";

const test = spec.world(denControlMapWorld, { timeout: 450_000, resources: { surfaces: ["web"], services: ["den"] } });

test("a workspace admin distinguishes a missing runner from a workspace policy", async ({ world, user, probe, step, evidence }) => {
  const text = async (selector: string) => (await probe.dom(selector)).elements.map(element => element.text).join(" ");
  await step("before: the workspace has no control map", async () => {
    await user.see({ text: "Control map is off for this workspace." }, { timeoutMs: 90_000 });
    const hidden = !(await text('[data-testid="control-map"]'));
    await user.screenshot();
    evidence.recordAssertionEvidence("No setup details before rollout", `Hidden: ${hidden}`, hidden);
    expect(hidden).toBe(true);
  });
  await step("after: Desktop Automations are configured but Cloud needs a runner", async () => {
    await world.enable();
    await user.reload();
    await user.see({ testId: "control-map" }, { timeoutMs: 90_000 });
    const desktop = await text('[data-testid="control-desktopAutomations"] summary');
    const cloud = await text('[data-testid="control-cloudAutomations"] summary');
    const ok = desktop.includes("Configured") && desktop.includes("Allowed") && cloud.includes("Runner missing") && cloud.includes("Allowed");
    await user.screenshot();
    evidence.recordAssertionEvidence("The same workspace allows both types but only Cloud needs a runner", `${desktop} | ${cloud}`, ok);
    expect(ok).toBe(true);
  });
  await step("a platform admin can check services without leaving the map", async () => {
    await user.see({ testId: "check-services" });
    await user.see({ text: "Last service check:" }, { timeoutMs: 40_000 });
    await user.click({ testId: "check-services" });
    await user.see({ text: "Checked recently" });
    const ok = (await text('[data-testid="control-map"]')).includes("Last service check:");
    evidence.recordAssertionEvidence("Service check completed", `Timestamp present: ${ok}`, ok);
    expect(ok).toBe(true);
  });
  await step("the admin sees both setup and policy steps for Workbot", async () => {
    await user.click({ testId: "expand-workbot" });
    await user.see({ text: "A workspace admin can enable Workbot for Everyone or a specific team." });
    await user.see({ testId: "copy-workbot" });
    const row = await text('[data-testid="control-workbot"]');
    const ok = row.includes("headless runner") && row.includes("specific team") && !row.includes("example.test");
    await user.screenshot();
    evidence.recordAssertionEvidence("Instructions explain both blockers without exposing service addresses", row, ok);
    expect(ok).toBe(true);
  });
  await step("the admin copies the explanation without changing the policy", async () => {
    await user.click({ testId: "copy-workbot" });
    await user.see({ text: "Copied" });
    const state = await text('[data-testid="control-workbot"] summary');
    const ok = state.includes("Off") && state.includes("Runner missing");
    evidence.recordAssertionEvidence("Copy leaves Workbot off and the runner unchanged", state, ok);
    expect(ok).toBe(true);
  });
  await step("the admin opens the real Workbot controls for Everyone in place", async () => {
    await user.see({ testId: "team-workbot-off" });
    const policy = await text('[data-testid="control-workbot"] [data-testid="workbot-policy"]');
    const ok = policy.includes("Workbot for Everyone") && !policy.includes("Default model");
    await user.screenshot();
    evidence.recordAssertionEvidence("Workbot policy opens without unrelated model controls", policy, ok);
    expect(ok).toBe(true);
  });
  await step("the admin changes only Desktop Automations and reloads to confirm", async () => {
    await user.click({ testId: "expand-workbot" });
    await user.click({ testId: "expand-desktopAutomations" });
    await user.see({ testId: "automation-policy-desktop" });
    await user.click({ testId: "automation-policy-desktop" });
    await probe.eventually(() => text('[data-testid="expand-desktopAutomations"]'), { within: 10_000, until: value => value.includes("Off") });
    await user.screenshot();
    await user.reload();
    await user.see({ testId: "control-map" });
    const desktop = await text('[data-testid="expand-desktopAutomations"]');
    const cloud = await text('[data-testid="expand-cloudAutomations"]');
    const ok = desktop.includes("Off") && cloud.includes("Allowed");
    evidence.recordAssertionEvidence("Only Desktop changed", `${desktop} | ${cloud}`, ok);
    expect(ok).toBe(true);
  });
});
