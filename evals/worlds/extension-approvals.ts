import { allocateFreePort } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { installWorkspaceExample } from "./extension-realtime.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

const team = ["teams", "design"];

export async function extensionApprovals(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const secondPort = await allocateFreePort();
  const { den, webPort } = await denForAppWeb(seed, {
    trustedOrigins: ["http://127.0.0.1:" + secondPort], web: false, env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Design studio", admin: { name: "Maya" }, members: { editor: { name: "Alex" } } },
  });
  const org = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
  const board = await installWorkspaceExample(seed, den, org, "examples/modules/approvals");
  await board.call({ op: "create", name: "Launch requests" });
  await board.call({ op: "create", name: "Hiring requests", workspaceId: crypto.randomUUID() });
  await board.add("requests", { title: "Print the sample", status: "pending" }, team);
  await board.add("costs", { title: "Printer invoice", status: "pending" }, team);
  const browser = async (as: "editor" | "admin", port: number) => {
    const { app, workspace } = await signedInAppWeb(seed, {
      den, webPort: port, as, name: "approvals-" + as, workspacePath: seed.tmpPath(as), engine: "v2", headless: true,
      mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
    });
    return { app, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session" };
  };
  return {
    owner: await browser("admin", webPort), reviewer: await browser("editor", secondPort), reviewerEmail: board.email,
    update: board.replace,
    decision: async () => (await board.snapshot()).rows.find(row => row.data.title === "Print the sample")?.data.status,
  };
}
