import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDesktopHandoffGrant } from "@openwork/behaviors";
import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { record, rows, text } from "./org-invite.ts";

/** The smallest local connector: one tool over standard input and output. */
const localConnector = `
import { createInterface } from "node:readline";
const replies = {
  initialize: (params) => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "project-files", version: "1.0.0" } }),
  "tools/list": () => ({ tools: [{ name: "list_files", description: "List project files", inputSchema: { type: "object", properties: {} } }] }),
  ping: () => ({}),
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const reply = replies[method];
  const body = reply ? { result: reply(params ?? {}) } : { error: { code: -32601, message: "Not supported" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\\n");
});
`;

const rowsCount = (value: unknown) => Array.isArray(value) ? value.length : 0;

/** A signed-out desktop next to a private Den. Opening the browser is recorded instead of performed. */
export async function connectorDestinations(seed: Seed) {
  const den = await seed.den({
    env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Example Studio", admin: { name: "Studio Owner" }, members: { member: { name: "Studio Member" } } },
  });
  const profileDir = seed.tmpPath("connector-destinations-profile");
  const folder = seed.tmpPath("connector-destinations");
  await mkdir(profileDir, { recursive: true });
  await mkdir(folder, { recursive: true });
  const workspacePath = await realpath(folder);
  const command = join(workspacePath, "project-files.mjs");
  await writeFile(command, localConnector);
  await writeFile(join(workspacePath, "opencode.jsonc"), JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    mcp: { notion: { type: "remote", url: "https://mcp.notion.com/mcp", enabled: false } },
  }));
  const app = await seed.desktop({
    den, signIn: false, workspace: false, profileDir, name: "connector-destinations",
    env: { OPENWORK_DEV_MODE: "1", OPENWORK_EVAL_CAPTURE_EXTERNAL_OPENS: "1" },
  });
  // A signed-out first launch reports itself interactive before its local server is connected,
  // and a workspace created in that window is silently dropped (#4848).
  await seed.evalIn(app, () => new Promise((resolve) => setTimeout(() => resolve(true), 25_000)), { awaitPromise: true, timeoutMs: 40_000 });
  const workspace = await seed.workspace(app, workspacePath, { create: true });
  const member = den.members.member;
  if (!member) throw new Error("The Example Studio member must be provisioned.");
  const org = record((await seed.api(den.admin, "/v1/org")).body);
  const team = await seed.api(den.admin, "/v1/teams", {
    method: "POST", body: JSON.stringify({ name: "Design", memberIds: [text(record(org.currentMember).id)] }),
  });
  if (!team.response.ok) throw new Error(`Creating Design failed: HTTP ${team.response.status}`);
  return {
    app,
    localCommand: `${process.execPath} ${command}`,
    library: `/workspace/${encodeURIComponent(workspace.workspaceId)}/extensions`,
    chat: `/workspace/${encodeURIComponent(workspace.workspaceId)}/session`,
    async openedInBrowser() {
      const file = join(profileDir, "electron-userdata", "openwork-eval-external-opens.jsonl");
      const lines = await readFile(file, "utf8").catch(() => "");
      return lines.split("\n").filter(Boolean).map((line) => String(JSON.parse(line)));
    },
    /** A single-use code, minted when the person finishes signing in in the browser. */
    signInCode: () => createDesktopHandoffGrant(member),
    /** Turns on local connector sharing for this organization, as a platform admin would. */
    allowSharing: () => enableOrganizationCapabilities(seed, den.admin, { localConnectorSharing: true }),
    /** What the account holds, as the organization owner sees it. */
    async accountConnectors() {
      const listed = await seed.api(den.admin, "/v1/mcp-connections?scope=manageable");
      if (!listed.response.ok) throw new Error(`Connections: HTTP ${listed.response.status}`);
      return rows(record(listed.body).connections).map((item) => ({
        name: text(item.name), url: text(item.url), orgWide: record(item.access).orgWide === true, teams: rowsCount(record(item.access).teamIds),
      }));
    },
  };
}
