import { execFile } from "node:child_process";
import { join } from "node:path";
import { browserScript } from "@openwork/cdp";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";
import { isRecord } from "./library.ts";

export const localModulePreview = (seed: Seed) => previewWorkspace(seed);

export async function previewWorkspace(seed: Seed, speech?: { binding: string; correctors: string; wav: true | string }, views?: string, env?: Record<string, string>,
  files?: { workspace: string; reads: string[] }) {
  const token = crypto.randomUUID();
  const host = crypto.randomUUID();
  const workspacePath = files?.workspace ?? seed.tmpPath("local-preview");
  const app = await seed.appWeb({
    name: "local-module-preview", workspacePath, engine: "v2", headless: true, mouse: true,
    fakeMicrophone: speech?.wav,
    env: { ...env, ...(views ? { OPENWORK_MODULE_VIEWS: views } : {}), ...(speech ? { OPENWORK_LOCAL_TRANSCRIBERS: speech.binding, OPENWORK_TRANSCRIPT_CORRECTORS: speech.correctors } : {}), OPENWORK_TOKEN: token, VITE_OPENWORK_MODULES_DEV: "1", OPENWORK_HOST_TOKEN: host, VITE_OPENWORK_HOST_TOKEN: host },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{
      promptMarker: "Review these notes", latestUserTurn: true, finalReply: "The notes are ready for review.",
      steps: files?.reads.map(path => ({ tool: "read", arguments: { path, filePath: path } })) ?? [],
    }] }) },
  });
  const workspace = await seed.workspace(app, workspacePath);
  const secondPath = join(workspacePath, "second-workspace");
  const provider = app.mocks.agent;
  if (!provider) throw new Error("Missing local fixture model");
  await configureProvider(seed, app, workspace.workspaceId, "local", "notes", {
    enabled_providers: ["local"], model: "local/notes",
    provider: { local: {
      npm: "@ai-sdk/openai-compatible", name: "Local fixture", options: { baseURL: `${provider.url}/v1`, apiKey: "local-fixture" },
      models: { notes: { name: "Notes fixture model" } },
    } },
  }, "v2");
  const uiCLI = async (...args: string[]) => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../../packages/cli/bin/openwork.mjs", import.meta.url)), ...args, "--json",
      ], { env: { OPENWORK_SERVER_URL: app.openworkUrl, OPENWORK_SERVER_TOKEN: token }, maxBuffer: 8 * 1024 * 1024 });
      return JSON.parse(stdout);
    } catch (error) {
      const stderr = isRecord(error) && typeof error.stderr === "string" ? error.stderr : "";
      const code = /"error":"([a-z_]+)"/.exec(stderr)?.[1] ?? "cli_error";
      throw new Error(code);
    }
  };
  return {
    app, secondPath, workspaceId: workspace.workspaceId, uiCLI,
    selection: () => seed.evalIn(app, browserScript(() => ({
      id: window.__openwork?.slice("route")?.selectedWorkspaceId,
      lifetime: performance.timeOrigin,
    }), [])),
    async catalog() {
      const response = await fetch(`${app.openworkUrl}/experimental/ui-control/request`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ kind: "context" }),
      });
      const reply: unknown = await response.json();
      if (!response.ok || !isRecord(reply) || !isRecord(reply.context) || !Array.isArray(reply.context.availableAffordances)) {
        throw new Error("Could not read the app’s action catalog.");
      }
      return reply.context.availableAffordances.filter(isRecord);
    },
    async propose(example = "local-notes") {
      const { stdout } = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../../packages/cli/bin/openwork.mjs", import.meta.url)),
        "dev", fileURLToPath(new URL("../../examples/modules/" + example, import.meta.url)), "--preview", "--once", "--json",
      ], { env: { OPENWORK_SERVER_URL: app.openworkUrl, OPENWORK_SERVER_TOKEN: token } });
      return JSON.parse(stdout);
    },
    inspectCLI: () => uiCLI("inspect", "ui"),
    async inspect(id = "modules.inspect") {
      const response = await fetch(`${app.openworkUrl}/experimental/ui-control/request`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ kind: "query", input: { id } }),
      });
      const reply: unknown = await response.json();
      if (!response.ok || !isRecord(reply) || !reply.ok) throw new Error("Could not inspect the local module catalog.");
      return reply.result;
    },
  };
}
