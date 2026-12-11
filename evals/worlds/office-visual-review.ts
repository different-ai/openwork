import { copyFile, mkdir, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { browserScript } from "@openwork/cdp";
import { evalIn, waitFor } from "@openwork/behaviors";
import type { Seed } from "@openwork/env";
import { close, listen, sendJson } from "./openwork-server-cli.ts";
import { configureProvider } from "./chat.ts";

export async function officeReview(seed: Seed, enabled: boolean) {
  const server = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "authorization,content-type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.url === "/v1/features") return sendJson(res, 200, { features: { officeVisualReview: enabled } });
    sendJson(res, req.url === "/api/auth/get-session" ? 200 : 404, null);
  });
  const origin = await listen(server);
  try {
    const folder = seed.tmpPath("office-review");
    await mkdir(folder, { recursive: true });
    const workspacePath = await realpath(folder);
    await copyFile(new URL("../fixtures/office-visual-review.pptx", import.meta.url), `${workspacePath}/Roadmap.pptx`);
    const prompt = "Link me to the roadmap presentation.";
    const agent = seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{ promptMarker: prompt, latestUserTurn: true, finalReply: "Here is the [Roadmap.pptx](Roadmap.pptx) for review.", steps: [] }] });
    const app = await seed.appWeb({ workspacePath, name: "office-review", den: { apiUrl: origin, webUrl: origin }, headless: true, engine: "v2", mocks: { agent }, env: { OPENWORK_DISABLE_FREE_INFERENCE: "1" } });
    const workspace = await seed.workspace(app, workspacePath);
    const mock = app.mocks.agent;
    if (!mock) throw new Error("Missing local provider");
    const started = await evalIn(app, () => performance.timeOrigin);
    await configureProvider(seed, app, workspace.workspaceId, "office-mock", "review-model", {
      provider: { "office-mock": { npm: "@ai-sdk/openai-compatible", name: "Office mock", options: { baseURL: `${mock.url}/v1`, apiKey: "sk-office-mock" }, models: { "review-model": { name: "Review model" } } } },
    }, "v2");
    await waitFor(app, browserScript((before) => performance.timeOrigin !== before && Boolean(window.__openworkControl), [started]), { timeoutMs: 30000, label: "local provider loaded" });
    return { app, workspace, prompt, async [Symbol.asyncDispose]() { await close(server); } };
  } catch (error) { await close(server); throw error; }
}
