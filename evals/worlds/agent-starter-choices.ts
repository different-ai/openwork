import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

export async function agentStarterChoices(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { env: { DEN_DEPLOYMENT: "cloud" } });
  await enableOrganizationCapabilities(seed, den.admin, { personalAgents: true });
  const { app } = await signedInAppWeb(seed, { den, webPort, name: "agent-starters", workspacePath: seed.tmpPath("agent-starters") });
  return { app };
}
