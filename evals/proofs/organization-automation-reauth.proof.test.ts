import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { automationSettingsPath, organizationAutomationReauthWorld } from "../worlds/organization-automation-reauth.ts";

const test = spec.world(organizationAutomationReauthWorld, {
  resources: { surfaces: ["web"], services: ["den"] },
  timeout: 300_000,
});

const confirmation = { role: "dialog", label: /^Confirm your identity/ } as const;
const password = { label: "Password" } as const;
const verify = { role: "button", label: "Verify password" } as const;
const refused = { status: 403, reason: "fresh_auth_required" };
const saved = { status: 200, reason: null };

for (const [kind, label] of [["desktop", "Desktop Automations"], ["cloud", "Cloud Automations"]] as const) {
  test(`${label}: cancel keeps the setting and verifying saves the pending change`, async ({ world, user, probe, step }) => {
    const settings = user.on(world[kind]);
    const page = probe.on(world[kind]);
    const toggle = { role: "switch", label } as const;
    const selector = `[role="switch"][aria-label="${label}"]`;
    const readWrites = world.writes[kind];
    const waitForWrites = (length: number) => probe.eventually(readWrites, {
      within: 15_000, label: `${label} has ${length} settings PUT responses`, until: responses => responses.length >= length,
    });
    const waitForSwitch = (checked: boolean) => page.eventually(
      async () => (await page.dom(`${selector}[aria-checked="${checked}"]:enabled`)).elements.length,
      { within: 60_000, label: `${label} is enabled and ${checked ? "on" : "off"}`, until: count => count === 1 },
    );
    const readSettings = async () => {
      const result = await probe.api(world.den.admin, automationSettingsPath);
      expect(result.response.status).toBe(200);
      const body = result.body as { settings: { desktop: boolean; cloud: boolean }; headlessRunnerConfigured: boolean };
      expect(body.headlessRunnerConfigured).toBe(true);
      expect(body.settings).toEqual({ desktop: expect.any(Boolean), cloud: expect.any(Boolean) });
      return body.settings;
    };
    const before = await readSettings();
    expect(before).toEqual({ desktop: true, cloud: true });
    await waitForSwitch(true);

    await step(`${label}: the stale session opens the identity check`, async () => {
      await settings.click(toggle);
      expect(await waitForWrites(1)).toEqual([refused]);
      await settings.see(confirmation, { timeoutMs: 8_000 });
      await settings.see(verify);
      expect(await readSettings()).toEqual(before);
      await settings.screenshot();
    });

    await step(`${label}: cancel leaves the switch unchanged`, async () => {
      await settings.click({ role: "button", label: "Cancel" });
      await settings.notSee(confirmation);
      await waitForSwitch(true);
      const afterCancel = await readSettings();
      expect(afterCancel).toEqual(before);
      expect(readWrites()).toEqual([refused]);
    });

    await step(`${label}: verifying retries just the pending change`, async () => {
      await settings.click(toggle);
      expect(await waitForWrites(2)).toEqual([refused, refused]);
      await settings.see(confirmation);
      await settings.type(password, world.password, { sensitive: true });
      await settings.click(verify);
      const writes = await waitForWrites(3);
      expect(writes).toEqual([refused, refused, saved]);
      await settings.notSee(confirmation);
      await waitForSwitch(false);
      const afterVerify = await readSettings();
      expect(afterVerify).toEqual({ ...before, [kind]: false });
      await settings.reload();
      await waitForSwitch(false);
      expect(readWrites()).toEqual([refused, refused, saved]);
      await settings.see(toggle);
      await settings.screenshot();
    });
  });
}
