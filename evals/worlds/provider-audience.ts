import { join } from "node:path";
import { allocateFreePorts } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { record, rows } from "./org-invite.ts";

export async function providerAudience(seed: Seed) {
  const [memberPort] = await allocateFreePorts(1);
  if (!memberPort) throw new Error("No port available for the second workspace");
  const { den, webPort } = await denForAppWeb(seed, {
    web: false,
    trustedOrigins: [`http://127.0.0.1:${memberPort}`],
    env: {
      DEN_DEPLOYMENT: "cloud",
      GATEWAY_ENABLED: "true",
      GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:1",
      GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    },
    org: { name: "Example Studio", admin: { name: "Studio Owner" }, members: { member: { name: "Studio Member" } } },
  });
  await enableOrganizationCapabilities(seed, den.admin, { providerAudience: true });
  const workspace = async (as: string, port: number) => {
    const hostToken = crypto.randomUUID();
    const { app, workspace } = await signedInAppWeb(seed, {
      den,
      webPort: port,
      as,
      name: `provider-audience-${as}`,
      engine: "v2",
      workspacePath: join(seed.tmpPath(`studio-${as}`), "Studio"),
      env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    });
    return { app, url: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/settings/ai` };
  };
  const owner = await workspace("admin", webPort);
  const member = await workspace("member", memberPort);
  return {
    app: owner.app,
    settings: owner.url,
    member,
    async shared() {
      const response = await seed.api(den.admin, "/v1/inference-providers?scope=manageable");
      if (!response.response.ok) throw new Error(`Provider inventory: HTTP ${response.response.status}`);
      return rows(record(response.body).inferenceProviders).filter((p) => p.providerId === "openai").length;
    },
  };
}
