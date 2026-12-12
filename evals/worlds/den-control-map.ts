import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

export async function denControlMapWorld(seed: Seed) {
  const den = await seed.den({
    env: { DEN_DEPLOYMENT: "cloud", DEN_AUTOMATIONS_ENABLED: "true", DEN_AUTOMATIONS_RUNTIME_ENABLED: "true", DEN_WORKBOT_URL: "https://chat.example.test" },
    org: { name: "Acme workspace", admin: { name: "Workspace Admin" }, members: {} },
  });
  const policy = await seed.api(den.admin, "/v1/org/workbot-settings/everyone", { method: "PUT", body: JSON.stringify({ enabled: false }) });
  if (!policy.response.ok) throw new Error(`Workbot policy: ${policy.response.status}`);
  const web = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/capabilities", headless: true, viewport: { width: 1440, height: 960 } });
  return {
    den, web,
    enable: () => enableOrganizationCapabilities(seed, den.admin, { deploymentCapabilitiesView: true }),
  };
}
export const supportedTargets = ["local/host"];
