import { allocateFreePort } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { z } from "zod";
import { modelProbeFixture } from "../../ee/apps/headless-runner/scripts/model-probe-fixture.ts";

const organizationResult = z.object({ organization: z.object({ id: z.string() }) });
const teamResult = z.object({ team: z.object({ id: z.string(), name: z.string() }) });

/** A real Den and two signed-in browsers. Only this disposable Den gets the flag and team. */
export async function workbotAdminPaneWorld(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) {
    throw new Error("The Workbot settings proof must provision its own Den; attached Dens are not allowed.");
  }
  const providerPort = await allocateFreePort();
  const runner = await modelProbeFixture({ protocol: "openai-responses", providerPort });
  try {
    return await provision(seed, runner, `http://127.0.0.1:${providerPort}`);
  } catch (error) {
    await runner.close();
    throw error;
  }
}

async function provision(seed: Seed, runner: Awaited<ReturnType<typeof modelProbeFixture>>, gatewayUrl: string) {
  const den = await seed.den({
    web: true,
    org: {
      name: "Workbot settings workspace",
      admin: { name: "Workspace Owner" },
      members: { teammate: { name: "Workspace Member" } },
    },
    env: {
      DEN_FEATURE_WORKBOT_ADMIN_PANE: "true",
      DEN_DEPLOYMENT: "self_hosted",
      GATEWAY_ENABLED: "true",
      GATEWAY_PROXY_BASE_URL: gatewayUrl,
      GATEWAY_PUBLIC_BASE_URL: gatewayUrl,
      GATEWAY_EGRESS_ALLOWED_ORIGINS: gatewayUrl,
      DEN_WORKBOT_URL: "http://localhost:3020",
      DEN_HEADLESS_RUNNER_URL: runner.url,
      DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32),
      RESEND_API_KEY: "",
      LOOPS_API_KEY: "",
    },
  });
  const { teammate } = den.members;
  if (!teammate) throw new Error("The workspace member was not provisioned.");

  const context = await seed.api(den.admin, "/v1/org");
  if (!context.response.ok) throw new Error(`Reading the workspace failed: HTTP ${context.response.status}`);
  const { organization } = organizationResult.parse(context.body);
  const provider = await seed.api(den.admin, "/v1/inference-providers", {
    method: "POST",
    headers: { "x-openwork-org-id": organization.id },
    body: JSON.stringify({
      name: "Local models", providerId: "openai", modelIds: ["gpt-6-luna", "gpt-4o-mini"],
      settings: { upstreamBaseUrl: `${gatewayUrl}/v1` },
      credential: { kind: "api_key", secret: "fixture-model-key" }, allMembers: true,
    }),
  });
  if (!provider.response.ok) throw new Error(`Model fixture failed: HTTP ${provider.response.status}`);
  const teamResponse = await seed.api(den.admin, "/v1/teams", {
    method: "POST",
    headers: { "x-openwork-org-id": organization.id },
    body: JSON.stringify({ name: "Engineering" }),
  });
  if (!teamResponse.response.ok) throw new Error(`Seeding Engineering failed: HTTP ${teamResponse.response.status}`);
  const { team } = teamResult.parse(teamResponse.body);

  const teamPath = `/dashboard/members/teams/${encodeURIComponent(team.id)}`;
  const viewport = { width: 1440, height: 1000, deviceScaleFactor: 1 };
  const owner = await seed.web({ den, signedInAs: den.admin, startPath: teamPath, headless: true, viewport });
  const member = await seed.web({ den, signedInAs: teammate, startPath: "/dashboard", headless: true, viewport });
  return {
    owner, member, team,
    async [Symbol.asyncDispose]() { await runner.close(); },
    webUrl: den.ref.webUrl,
    legacyTeamUrl: new URL(`${teamPath}?tab=workbot`, den.ref.webUrl).href,
    legacyEveryoneUrl: new URL("/dashboard/members/teams/everyone?tab=workbot#agent-health", den.ref.webUrl).href,
  };
}
