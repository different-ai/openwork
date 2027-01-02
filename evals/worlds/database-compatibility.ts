import type { Seed } from "@openwork/env";
import { freshSession } from "@openwork/behaviors";

export async function databaseCompatibilityDiagnostics(seed: Seed) {
  const den = await seed.den({
    org: {
      name: "Diagnostics settings",
      admin: { name: "Installation Operator" },
      members: { workspaceAdmin: { name: "Workspace Admin" } },
    },
    env: {
      DEN_DEPLOYMENT: "self_hosted",
      DEN_FEATURE_DATABASE_COMPATIBILITY_DIAGNOSTICS: "true",
      GATEWAY_ENABLED: "false", GATEWAY_PROXY_BASE_URL: "", GATEWAY_PUBLIC_BASE_URL: "",
    },
  });
  const context = await seed.api(den.members.workspaceAdmin, "/v1/org");
  const body = context.body;
  const currentMember: unknown = typeof body === "object" && body !== null && Reflect.get(body, "currentMember");
  const memberId: unknown = typeof currentMember === "object" && currentMember !== null && Reflect.get(currentMember, "id");
  if (typeof memberId !== "string") throw new Error("Missing workspace membership");
  const promote = await seed.api(den.admin, `/v1/members/${memberId}/role`, { method: "POST", body: JSON.stringify({ role: "admin" }) });
  if (!promote.response.ok) throw new Error(`Workspace admin promotion failed: ${promote.response.status}`);
  const workspaceAdmin = await freshSession(den.members.workspaceAdmin);
  const viewport = { width: 1280, height: 900, deviceScaleFactor: 2 };
  return {
    operator: await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/org-settings", headless: true, viewport }),
    workspaceAdmin: await seed.web({ den, signedInAs: workspaceAdmin, startPath: "/dashboard/org-settings", headless: true, viewport }),
  };
}
