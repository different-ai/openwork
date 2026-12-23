import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { connectorProvisioning } from "../worlds/connector-provisioning.ts";

const test = spec.world(connectorProvisioning, { timeout: 600_000, resources: { surfaces: ["web"], services: ["den", "mock"] } });

test("an admin assigns a read-only OAuth request to one recruiter without a provider account", async ({ user, world, probe, evidence, step }) => {
  const admin = user.on(world.web);
  const page = probe.on(world.web);
  const wait = { timeoutMs: 60_000 };
  const assign = { testId: "connector-route-assign" };
  await step("admins can assign or test without enabling a workspace setting", async () => {
    await admin.see({ role: "button", label: "Sign in and test" }, wait);
    await admin.see({ role: "button", label: "Assign without signing in" }, wait);
    await admin.screenshot();
  });
  await step("the admin requests only the read scope before sign-in", async () => {
    await admin.see(assign, wait);
    await admin.see({ text: "mcp:read" }, wait);
    await admin.click({ testId: "connector-scope-override" });
    await admin.type({ testId: "connector-scope-input" }, "mcp:read", { replace: true });
    await admin.screenshot();
    await admin.click(assign);
    await admin.see({ text: "Assign Hiring" }, wait);
    const disabled = (await page.dom("button:disabled")).elements.some(el => el.text.includes("Save and assign"));
    evidence.recordAssertionEvidence("No audience is selected by default", "Save requires an audience", disabled);
    expect(disabled).toBe(true);
  });
  await step("the admin picks Maya instead of the whole organization", async () => {
    await admin.click({ role: "button", label: "Add person" });
    await admin.click({ role: "option", label: /Maya Chen/ });
    await admin.click({ role: "button", label: "Add Maya Chen" });
    await admin.see({ role: "button", label: "Remove Maya Chen" }, wait);
    await admin.screenshot();
  });
  await step("after: only the assigned teammate can start the scoped sign-in", async () => {
    await admin.click({ role: "button", label: "Save and assign" });
    await admin.see({ text: "Pending first sign-in" }, wait);
    const result = await world.assignment();
    const ok = !result.outsider && !result.adminSignedIn && result.recipientSignedIn && result.scopes === "mcp:read";
    evidence.recordAssertionEvidence("The recruiter receives a read-only request; the other member has no access", JSON.stringify(result), ok);
    expect(ok).toBe(true);
    await admin.screenshot();
  });
  if (process.env.CAPTURE_CONNECTOR_DOCS === "1") {
    await admin.resizeViewport({ width: 1280, height: 1280, deviceScaleFactor: 2 });
    await admin.navigate(world.ashby);
    await admin.see({ text: "openid" }, wait);
    await world.capture("ashby-permissions", ["Elevated Access", "offline_access", "Assign without signing in"]);
    await admin.click(assign);
    await admin.click({ role: "button", label: "Add person" });
    await admin.click({ role: "option", label: /Maya Chen/ });
    await admin.click({ role: "button", label: "Add Maya Chen" });
    await world.capture("ashby-assignment", ["Assign Ashby", "Maya Chen", "Save and assign"]);
  }
});
