import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

const org = {
  name: "Example Studio",
  admin: { name: "Studio Owner" },
  members: { member: { name: "Studio Teammate" } },
};

export async function organizationSettingsWeb(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { web: true, org });
  const id = await enableOrganizationCapabilities(seed, den.admin, { orgSettingsNavigation: true });
  const { app } = await signedInAppWeb(seed, { den, webPort, name: "organization-settings", workspacePath: seed.tmpPath("organization-settings"), engine: "v2", headless: true });
  const dashboard = await seed.web({
    den, signedInAs: den.admin, startPath: "/dashboard/org-settings",
    headless: true, viewport: { width: 1280, height: 900 },
  });
  return {
    den, app, dashboard,
    enable: () => enableOrganizationCapabilities(seed, den.admin, { organizationSetting: true }, id),
  };
}

export async function organizationSettingsDesktop(seed: Seed) {
  const den = await seed.den({ web: true, org });
  await enableOrganizationCapabilities(seed, den.admin, { organizationSetting: true });
  const app = await seed.desktop({ den, as: "admin", workspacePath: seed.tmpPath("organization-settings") });
  return { den, app };
}
