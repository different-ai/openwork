import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";

const test = spec.world(async seed => {
  const { den, webPort } = await denForAppWeb(seed, { web: false, org: { name: "Example workspace" } });
  const host = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, name: "onboarding-off", workspacePath: seed.tmpPath("starter-workspace"), engine: "v2", headless: true,
    env: { OPENWORK_HOST_TOKEN: host, VITE_OPENWORK_HOST_TOKEN: host },
  });
  return { app, den, home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session` };
}, { timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["den"] } });

const wait = { timeoutMs: 45_000 };

test("an owner outside the rollout keeps the existing home and Library", async ({ user, world, probe, evidence, step }) => {
  await step("before: the original four suggestions appear in a new chat", async () => {
    await user.navigate(world.home);
    await user.see({ text: "Summarize my week" }, wait);
    const starters = (await probe.dom("[data-empty-suggestions] button")).elements.map(item => item.text);
    const legacy = starters.length === 4 && !starters.some(title => title.includes("Connect an app"));
    evidence.recordAssertionEvidence("The original suggestions remain", starters.join(", "), legacy);
    expect(legacy).toBe(true);
    await user.screenshot();
  });
  await step("the existing Library still uses Add to library", async () => {
    await user.click({ role: "button", label: "Library" });
    await user.see({ role: "button", label: "Add to library" }, wait);
    const count = (await probe.dom("[data-library-toolbar]")).elements.length;
    evidence.recordAssertionEvidence("The new toolbar stays off", `${count} onboarding toolbars.`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("connector requests are unavailable even to an owner", async () => {
    await user.see({ role: "button", label: "Connectors" }, wait);
    const { response } = await probe.api(world.den.admin, "/v1/mcp-connections/access-requests?scope=admin");
    evidence.recordAssertionEvidence("No admin queue outside the rollout", `HTTP ${response.status}`, response.status === 404);
    expect(response.status).toBe(404);
  });
});
