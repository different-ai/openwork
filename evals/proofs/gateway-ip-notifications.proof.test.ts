import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { enableOrganizationCapabilities } from "../worlds/organization-capabilities.ts";

const path = "/v1/org/gateway-ip-notifications";
const test = spec.world(async seed => {
  const den = await seed.den({ env: { DEN_DEPLOYMENT: "cloud" }, org: { name: "Demo network", admin: { name: "Demo owner" }, members: { teammate: { name: "Team member" } } } });
  await enableOrganizationCapabilities(seed, den.admin, { gatewayIpNotifications: true });
  const web = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/org-settings", headless: true, viewport: { width: 1280, height: 960 } });
  return { web, den };
}, { needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den"] }, timeout: 420_000 });

const field = { testId: "gateway-ip-contacts" };
test("an owner adds an infrastructure contact without inviting a member", async ({ user, probe, world, step, evidence }) => {
  await step("before: only owners and admins get IP change notices", async () => {
    await user.see(field, { timeoutMs: 60000 });
    await user.click(field);
    const result = await probe.api(world.den.admin, path);
    expect(result.body).toEqual({ notifyAdmins: true, contacts: [] });
    evidence.recordAssertionEvidence("Default recipients", "Owners and admins, no extra addresses", result.response.ok);
    await user.screenshot();
  });
  await step("after: the network team stays on the list after a reload", async () => {
    await user.type(field, "network@example.com");
    await user.click({ role: "button", label: "Save recipients" });
    await user.see({ text: "Recipients saved" });
    await user.reload();
    await user.see(field, { timeoutMs: 60000 });
    await user.click(field);
    const result = await probe.api(world.den.admin, path);
    expect(result.body).toEqual({ notifyAdmins: true, contacts: ["network@example.com"] });
    evidence.recordAssertionEvidence("One distribution list saved", "network@example.com plus owners and admins", result.response.ok);
    await user.screenshot();
  });
  await step("a regular member cannot read the contact list", async () => {
    const result = await probe.api(world.den.members.teammate!, path);
    evidence.recordAssertionEvidence("Private contact list", `HTTP ${result.response.status}`, result.response.status === 403);
    expect(result.response.status).toBe(403);
  });
});
