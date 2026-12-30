import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Seed } from "@openwork/env";
import { isRecord } from "./library.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

export async function moduleStudio(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Studio needs a disposable Den.");
  const drafts: string[] = [];
  let modelOffline = false;
  let alias = "";
  const gateway = createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) return res.writeHead(404).end();
    const request = await json(req);
    const messages = isRecord(request) && Array.isArray(request.messages) ? request.messages : [];
    const last = messages.at(-1);
    if (!isRecord(request) || !alias || request.model !== alias || !req.headers.authorization?.startsWith("Bearer ow_gw_") ||
      !isRecord(last) || last.role !== "user" || typeof last.content !== "string") return res.writeHead(400).end();
    drafts.push(last.content);
    if (modelOffline) return res.writeHead(503).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "Please send the notes by Friday." } }],
    }));
  });
  await new Promise<void>((resolve, reject) => {
    gateway.once("error", reject);
    gateway.listen(0, "127.0.0.1", resolve);
  });
  const stop = () => { gateway.closeAllConnections(); gateway.close(); };
  try {
    const address = gateway.address();
    if (!address || typeof address === "string") throw new Error("No local model fixture.");
    const base = `http://127.0.0.1:${address.port}`;
    const { den, webPort } = await denForAppWeb(seed, {
      web: false,
      env: {
        DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "true", GATEWAY_PROXY_BASE_URL: base,
        GATEWAY_PUBLIC_BASE_URL: base, GATEWAY_EGRESS_ALLOWED_ORIGINS: base,
      },
      org: { name: "Editing workspace", members: { writer: { name: "Workspace writer" } } },
    });
    const orgId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true, personalAgents: true });
    const assigned = await seed.api(den.admin, "/v1/inference-providers", {
      method: "POST", body: JSON.stringify({
        name: "Editing model", providerId: "openai", modelIds: ["gpt-4o-mini"], allMembers: true,
        settings: { upstreamBaseUrl: `${base}/v1` }, credential: { kind: "api_key", secret: crypto.randomUUID() },
      }),
    });
    const provider = isRecord(assigned.body) && isRecord(assigned.body.inferenceProvider) ? assigned.body.inferenceProvider : null;
    const model = provider && Array.isArray(provider.models) ? provider.models.find(item => item.upstreamModelId === "gpt-4o-mini") : null;
    if (!assigned.response.ok || !isRecord(model) || typeof model.id !== "string") {
      throw new Error(`Configuring the Studio model failed: HTTP ${assigned.response.status}`);
    }
    alias = model.id;
    const dir = seed.tmpPath("studio-example");
    await mkdir(dir, { recursive: true });
    const manifest = JSON.parse(await readFile(new URL("../../examples/modules/studio/openwork.json", import.meta.url), "utf8"));
    await writeFile(join(dir, "openwork.json"), JSON.stringify({ ...manifest, models: [alias] }));
    const cli = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../../packages/cli/bin/openwork.mjs", import.meta.url)), ...args, "--force", "--json",
      ], { env: { HOME: dir, OPENWORK_API_URL: den.ref.apiUrl, OPENWORK_API_TOKEN: den.admin.token, OPENWORK_ORG_ID: orgId } });
      return JSON.parse(stdout);
    };
    const host = crypto.randomUUID();
    const { app } = await signedInAppWeb(seed, {
      den, webPort, as: "writer", name: "module-studio", workspacePath: seed.tmpPath("writing"),
      engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: host, VITE_OPENWORK_HOST_TOKEN: host },
    });
    return {
      app, drafts: () => [...drafts],
      takeModelOffline: () => { modelOffline = true; },
      publish: () => cli("publish", dir),
      remove: () => cli("modules", "remove", "studio"),
      async [Symbol.asyncDispose]() { stop(); },
    };
  } catch (error) { stop(); throw error; }
}
