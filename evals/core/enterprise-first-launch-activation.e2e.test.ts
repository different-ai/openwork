import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { enterpriseFirstLaunchActivationWorld } from "../worlds/enterprise-first-launch-activation.ts";

const test = spec.world(enterpriseFirstLaunchActivationWorld, {
  resources: {
    surfaces: ["desktop"],
    services: [],
    nativeReason: "The packaged Electron process enforces Enterprise activation and writes the bootstrap file over IPC.",
  },
  timeout: 120_000,
  needs: { platform: "linux", env: ["OPENWORK_EVAL_ELECTRON_BINARY", "OPENWORK_EVAL_ENTERPRISE_ACTIVATION_SMOKE"] },
});

test("a fresh Enterprise desktop activates against HTTPS Den and opens the single organization's session", async ({ world, user, probe, step }) => {
  await step("the unpacked Enterprise binary shows the activation screen with no prior activation", async () => {
    await user.see({ role: "heading", text: "Link this app to your organization" });
    expect(await world.flavor()).toBe("enterprise");
    expect(await world.diskActivation()).toBeNull();
    expect(world.exceptions()).toEqual([]);
  });

  await step("the code requires explicit origin confirmation before exchange", async () => {
    await user.type({ testId: "organization-server-input" }, world.den.code);
    await user.click({ testId: "organization-server-continue" });
    await user.see({ text: world.den.origin });
    await user.see({ role: "button", text: "Confirm and finish sign-in" });
    expect(world.den.exchanges()).toBe(0);
    expect(await world.diskActivation()).toBeNull();
    await user.click({ testId: "organization-server-confirm" });
  });

  await step("activation persists and the renderer enters organization onboarding", async () => {
    await probe.eventually(() => probe.hash(), {
      within: 30_000, label: "organization onboarding", until: hash => hash === "#/onboarding",
    });
    await user.notSee({ testId: "enterprise-activation-root" });
    expect(world.den.exchanges()).toBe(1);
    expect(await world.diskActivation()).toEqual({
      denBaseUrl: world.den.origin,
      denApiBaseUrl: world.den.apiBaseUrl,
      activatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
  });

  await step("the only organization is selected automatically and its session composer is ready", async () => {
    world.den.offerSingleOrg();
    await probe.eventually(() => probe.hash(), {
      within: 30_000, label: "workspace session", until: hash => /^#\/(?:workspace\/[^/]+\/)?session$/.test(hash),
    });
    await user.see("composer", { editable: true });
    expect(world.den.selectedOrg()).toBe("fixture-org");
    expect(await world.bootError()).toBeNull();
    expect(await world.rootText()).not.toMatch(/OpenWork hit an unexpected error|OpenWork couldn't start/);
    expect(world.exceptions()).toEqual([]);
  });
});
