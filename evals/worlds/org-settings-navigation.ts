import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

export async function orgSettingsNavigationWorld(seed: Seed) {
  const den = await seed.den({ web: true, org: { name: "Acme", admin: { name: "Preview owner" } } });
  await enableOrganizationCapabilities(seed, den.admin, { computers: true, sandboxLink: true, orgSettingsNavigation: true });
  const owner = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/org-settings", headless: true, viewport: { width: 1280, height: 900 } });
  return { den, owner };
}
