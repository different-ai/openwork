import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { enterpriseInstallHeading, enterpriseInstallerVersion } from "../worlds/enterprise-install-heading.ts";

const test = spec.world(enterpriseInstallHeading, { needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den"] }, timeout: 300_000 });
const brandName = "Studio";
const heading = '[data-testid="install-page"] h1';
const installLinks = '[data-testid="install-page"] a[href*="/v1/me/install/"]';

test("a signed-in Enterprise member sees the configured app name on the install page", async ({ world, user, probe, step, evidence }) => {
  const install = user.on(world.install);
  const settings = user.on(world.settings);
  const page = probe.on(world.install);

  const defaultLinks = await step("an unbranded workspace keeps the default install heading", async () => {
    const expected = "Set up OpenWork Enterprise.";
    await install.see({ role: "heading", label: expected }, { timeoutMs: 60_000 });
    const shown = (await page.dom(heading)).elements[0]?.text;
    const links = (await page.linkTargets(installLinks)).sort();
    expect(shown).toBe(expected);
    expect(links.length).toBeGreaterThan(0);
    evidence.recordAssertionEvidence("Default install heading", shown ?? "No heading", shown === expected);
    await install.screenshot();
    return links;
  });

  await step("the owner sets the display name to Studio", async () => {
    await settings.see({ role: "textbox", label: /Application name/ }, { timeoutMs: 60_000 });
    await settings.type({ role: "textbox", label: /Application name/ }, brandName);
    await settings.click({ role: "button", label: "Save brand appearance" });
    const config = await probe.eventually(() => probe.api(world.session, "/v1/me/install-config"), {
      within: 15_000, label: "Display name is saved", until: value => value.response.ok && value.text.includes(brandName),
    });
    expect(config.response.status).toBe(200);
    expect(config.body).toMatchObject({ distribution: "enterprise", appName: brandName, desktopVersion: enterpriseInstallerVersion });
    evidence.recordAssertionEvidence("Install configuration contains the new display name", "Enterprise · Studio · unchanged release", config.response.ok);
  });

  await step("a signed-out visitor is asked to sign in before seeing the install page", async () => {
    const visitor = user.on(world.signedOut);
    await visitor.reload();
    const visitorPage = probe.on(world.signedOut);
    const mode = await visitorPage.eventually(async () => new URL(await visitorPage.url()).searchParams.get("mode"), {
      within: 15_000, label: "Sign-in page", until: value => value === "sign-in",
    });
    await visitor.notSee({ role: "heading", label: "Set up Studio." });
    evidence.recordAssertionEvidence("Signed-out visitors do not see the configured name", "Sign-in required; no branded heading", mode === "sign-in");
  });

  await step("after: the install heading says Studio and the installer stays the same", async () => {
    await install.reload();
    const shown = await page.eventually(async () => (await page.dom(heading)).elements[0]?.text, {
      within: 30_000, label: "Install guide is loaded", until: value => value?.startsWith("Set up ") === true,
    });
    await install.screenshot();
    expect(shown).toBe("Set up Studio.");
    expect((await page.linkTargets(installLinks)).sort()).toEqual(defaultLinks);
    const download = await probe.api(world.session, "/v1/me/install/win-x64", { redirect: "manual" });
    expect(download.response.status).toBe(302);
    expect(download.response.headers.get("location")?.endsWith(`/openwork-enterprise-win-x64-${enterpriseInstallerVersion}.exe`)).toBe(true);
    evidence.recordAssertionEvidence("Only the install heading changes", "Set up Studio. · same platform links · standard approved installer", shown === "Set up Studio.");
  });
});
