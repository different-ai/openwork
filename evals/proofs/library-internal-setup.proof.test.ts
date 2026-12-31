import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "../worlds/organization-capabilities.ts";

const test = spec.world(async seed => {
  const { den, webPort } = await denForAppWeb(seed, {
    org: { name: "Example Studio", admin: { name: "Studio Owner" } },
  });
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, name: "library-internal-setup", workspacePath: seed.tmpPath("library-internal-setup"), headless: true,
  });
  return { app, workspace, enable: () => enableOrganizationCapabilities(seed, den.admin, { organizationSetting: true }) };
}, { resources: { surfaces: ["appWeb"], services: ["den"] }, timeout: 480_000 });

test("an owner opens Google Workspace setup without leaving OpenWork", async ({ world, user, probe, step, evidence }) => {
  const wait = { timeoutMs: 60_000 };
  const button = (label: string) => ({ role: "button", label } as const);
  const google = button("See setup for Google Workspace");
  await step("before: without embedded Admin the owner gets the Cloud setup option", async () => {
    await user.navigate(`${world.app.webUrl}/workspace/${encodeURIComponent(world.workspace.workspaceId)}/extensions`);
    await user.see(google, wait);
    await user.click(google);
    await user.see(button("Set up in OpenWork Cloud"), wait);
    await user.notSee(button("Set up in Admin"));
    await user.screenshot();
  });
  await step("after: with embedded Admin the owner can start setup in the app", async () => {
    await world.enable();
    await user.reload();
    await user.see(google, wait);
    await user.click(google);
    await user.see(button("Set up in Admin"), wait);
    await user.notSee(button("Set up in OpenWork Cloud"));
    await user.screenshot();
  });
  await step("the Google Workspace form opens in this organization", async () => {
    await user.click(button("Set up in Admin"));
    await user.see({ testId: "native-provider-google-workspace" }, wait);
    const url = new URL(await probe.url());
    const inside = url.origin === new URL(world.app.webUrl).origin && url.pathname.endsWith("/settings/organization/mcp-connections/new/google-workspace");
    evidence.recordAssertionEvidence("Setup stayed inside OpenWork", url.pathname, inside);
    expect(inside).toBe(true);
    await user.screenshot();
  });
});
