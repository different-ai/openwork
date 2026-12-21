import { join } from "node:path";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { allocateFreePorts } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { record, rows, text } from "./org-invite.ts";

export async function providerAudience(seed: Seed, rolloutKey: "providerAudience" | "onboardingImprovement" = "providerAudience") {
  if (process.env.OPENWORK_EVAL_DEN_API_URL) throw new Error("This proof needs an isolated Den deployment");
  const [memberPort] = await allocateFreePorts(1);
  if (!memberPort) throw new Error("No port available for the second workspace");
  const key = crypto.randomUUID();
  const tests: { provider: string; accepted: boolean }[] = [];
  const gateway = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/provider-tests") return res.writeHead(404).end();
    const input = record(await json(req));
    const accepted = record(input.credential).secret === key;
    tests.push({ provider: text(input.providerId), accepted });
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        ok: accepted,
        model: input.model,
        status: accepted ? 200 : 401,
        code: accepted ? null : "provider_authentication_failed",
        message: accepted ? null : "Key rejected",
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    gateway.once("error", reject);
    gateway.listen(0, "127.0.0.1", resolve);
  });
  const stop = () => {
    gateway.closeAllConnections();
    gateway.close();
  };
  try {
    const address = gateway.address();
    if (!address || typeof address === "string") throw new Error("No isolated gateway address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const { den, webPort } = await denForAppWeb(seed, {
      web: false,
      trustedOrigins: [`http://127.0.0.1:${memberPort}`],
      env: {
        DEN_DEPLOYMENT: "cloud",
        GATEWAY_ENABLED: "true",
        GATEWAY_PROXY_BASE_URL: baseUrl,
        GATEWAY_PUBLIC_BASE_URL: baseUrl,
      },
      org: { name: "Example Studio", admin: { name: "Studio Owner" }, members: { member: { name: "Studio Member" } } },
    });
    const rollout = await seed.api(den.admin, `/v1/admin/features/${rolloutKey}`, {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    if (!rollout.response.ok) throw new Error(`Test deployment rollout: HTTP ${rollout.response.status}`);
    const org = record((await seed.api(den.admin, "/v1/org")).body);
    const ownerId = text(record(org.currentMember).id);
    const createdTeam = await seed.api(den.admin, "/v1/teams", {
      method: "POST",
      body: JSON.stringify({ name: "Design", memberIds: [ownerId] }),
    });
    const teamId = text(record(record(createdTeam.body).team).id);
    if (!createdTeam.response.ok || !teamId) throw new Error(`Creating Design failed: HTTP ${createdTeam.response.status}`);
    const options = (name: string) => {
      const hostToken = crypto.randomUUID();
      return {
        name,
        engine: "v2" as const,
        headless: true,
        mouse: true,
        workspacePath: join(seed.tmpPath(name), "Studio"),
        env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
      };
    };
    const owner = options("studio-admin");
    const app = await seed.appWeb({ ...owner, webPort, den: den.ref });
    if (rolloutKey === "onboardingImprovement") await seed.signIn(app, den.admin, "admin");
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
        const response = await seed.api(den.admin, "/v1/auth/desktop-handoff", {
          method: "POST",
          body: JSON.stringify({ desktopScheme: "openwork" }),
        });
        if (!response.response.ok) throw new Error(`One-time handoff: HTTP ${response.response.status}`);
        return text(record(response.body).grant);
      },
      key,
      tests,
      async inventory() {
        const response = await seed.api(den.admin, "/v1/inference-providers?scope=manageable");
        if (!response.response.ok) throw new Error(`Provider inventory: HTTP ${response.response.status}`);
        return rows(record(response.body).inferenceProviders).map((provider) => ({
          id: provider.providerId,
          grants: rows(provider.accessGrants).map((grant) => {
            const target = record(grant.audience);
            return target.type === "team" && target.teamId === teamId ? "Design" : text(target.type);
          }),
          models: Array.isArray(provider.modelIds) ? provider.modelIds.length : -1,
        }));
      },
      async shared() {
        return (await this.inventory()).length;
      },
      async [Symbol.asyncDispose]() {
        stop();
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
