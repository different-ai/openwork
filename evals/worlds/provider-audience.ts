import { join } from "node:path";
import { allocateFreePorts } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { record, rows, text } from "./org-invite.ts";

export async function providerAudience(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL) throw new Error("This proof needs an isolated Den deployment");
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
  const rollout = await seed.api(den.admin, "/v1/admin/features/providerAudience", {
    method: "PUT", body: JSON.stringify({ enabled: true }),
  });
  if (!rollout.response.ok) throw new Error(`Test deployment rollout: HTTP ${rollout.response.status}`);
  const options = (name: string) => {
    const hostToken = crypto.randomUUID();
    return {
      name, engine: "v2" as const, headless: true, mouse: true,
      workspacePath: join(seed.tmpPath(name), "Studio"),
      env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    };
  };
  const owner = options("studio-admin");
  const app = await seed.appWeb({ ...owner, webPort, den: den.ref });
  const workspace = await seed.workspace(app, owner.workspacePath);
  const member = await signedInAppWeb(seed, { ...options("studio-member"), den, webPort: memberPort, as: "member" });
  return {
    app,
    settings: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/settings/ai`,
    chat: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session`,
    member: {
      app: member.app,
      url: `${member.app.webUrl}/workspace/${encodeURIComponent(member.workspace.workspaceId)}/settings/ai`,
      chat: `${member.app.webUrl}/workspace/${encodeURIComponent(member.workspace.workspaceId)}/session`,
    },
    async ownerGrant() {
      const response = await seed.api(den.admin, "/v1/auth/desktop-handoff", { method: "POST", body: JSON.stringify({ desktopScheme: "openwork" }) });
      if (!response.response.ok) throw new Error(`One-time handoff: HTTP ${response.response.status}`);
      return text(record(response.body).grant);
    },
    async shared() {
      const response = await seed.api(den.admin, "/v1/inference-providers?scope=manageable");
      if (!response.response.ok) throw new Error(`Provider inventory: HTTP ${response.response.status}`);
      return rows(record(response.body).inferenceProviders).length;
    },
  };
}
