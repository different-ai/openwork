import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { setup } from "../../examples/modules/composition/test/setup.mjs";
import { isRecord } from "../worlds/library.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";
import { seededOrganizationId } from "../worlds/organization-capabilities.ts";

const test = spec.world(async (seed, { place }) => {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Use a disposable local Den.");
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Sales team", members: { member: { name: "Sales member" } } },
  });
  const org = await seededOrganizationId(seed, den.admin);
  const member = den.members.member;
  if (!org || !member) throw new Error("Missing the sales workspace.");
  async function enable(enabled: boolean) {
    const flag = await seed.api(den.admin, "/v1/admin/features/openworkModules", { method: "PUT", body: JSON.stringify({ enabled }) });
    if (!flag.response.ok) throw new Error("Cannot set the disposable feature.");
  }
  await enable(true);
  const payload = (await seed.api(member, "/v1/org?view=settings")).body;
  if (!isRecord(payload) || !isRecord(payload.currentMember) || typeof payload.currentMember.userId !== "string") throw new Error("Missing the member.");
  const actor = payload.currentMember.userId;
  const services = await setup({ actor, scope: { organizationId: org, denOrigin: new URL(den.ref.apiUrl).origin, userId: actor } });
  try {
    const hostToken = crypto.randomUUID();
    const { app, workspace } = await signedInAppWeb(seed, {
      den, webPort, as: "member", name: "reviewed-apps", workspacePath: seed.tmpPath("sales"), engine: "v2", headless: true,
      env: { ...services.env, OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
      mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
    });
    const headers = { "x-openwork-host-token": hostToken, "content-type": "application/json" };
    async function bind(token: string) {
      const response = await fetch(app.openworkUrl + "/den-session", {
        method: "PUT", headers, redirect: "error", body: JSON.stringify({ baseUrl: den.ref.apiUrl, token, orgId: org }),
      });
      if (!response.ok) throw new Error("The local server could not verify the test session. HTTP " + response.status);
    }
    await bind(member.token);
    return {
      app, actor, home: app.webUrl + "/workspace/" + workspace.workspaceId + "/session",
      switchPrincipal: async () => bind(den.admin.token),
      restore: async () => bind(member.token),
      disable: async () => enable(false),
      status: async () => (await fetch(app.openworkUrl + "/modules/services/" + services.release, { headers })).status,
      async [Symbol.asyncDispose]() { await services.close(); },
    };
  } catch (error) { await services.close(); throw error; }
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("reviewed apps share a verified organization member and lose access when the identity or deployment changes", async ({ user, world, step, probe }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  await step("one signed-in member uses both apps in an operator-reviewed release", async () => {
    await user.navigate(world.home);
    await user.see(button("Visit reports"), { timeoutMs: 45_000 });
    expect(await world.status()).toBe(200);
    await user.click(button("Visit reports"));
    await user.see({ text: "Office · " + world.actor }, { timeoutMs: 10_000 });
    await user.screenshot();
    await user.click(button("Switch OpenWork app"));
    await user.click({ role: "menuitem", label: "Field Sales" });
    await user.click(button("Log a visit"));
    await user.see({ text: "Field Sales · " + world.actor }, { timeoutMs: 10_000 });
    await user.screenshot();
  });
  await step("a new host principal cannot borrow the previous member's installation", async () => {
    await world.switchPrincipal();
    expect(await world.status()).toBe(403);
    await world.restore();
    expect(await world.status()).toBe(200);
  });
  await step("the organization can turn off the app and the server refuses further service calls", async () => {
    await world.disable();
    await probe.eventually(world.status, { label: "organization policy is enforced", within: 15_000, until: code => code === 403 });
    await user.reload();
    await user.see(button("New session"), { timeoutMs: 45_000 });
    await user.notSee(button("Switch OpenWork app"));
    await user.notSee(button("Log a visit"));
    await user.screenshot();
  });
});
