import { go } from "@openwork/behaviors";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";
import { close, listen, sendJson } from "./openwork-server-cli.ts";

export async function productAnalytics(seed: Seed) {
  return analyticsWorld(seed);
}

export async function feedbackAnalytics(seed: Seed) {
  const server = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "authorization,content-type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.url === "/v1/features") return sendJson(res, 200, { features: { taskOutcomeFeedback: true } });
    sendJson(res, req.url === "/api/auth/get-session" ? 200 : 404, null);
  });
  const origin = await listen(server);
  try {
    return { ...await analyticsWorld(seed, { apiUrl: origin, webUrl: origin }), async [Symbol.asyncDispose]() { await close(server); } };
  } catch (error) { await close(server); throw error; }
}

async function analyticsWorld(seed: Seed, den?: { apiUrl: string; webUrl: string }) {
  const workspacePath = seed.tmpPath("product-analytics");
  const app = await seed.appWeb({
    name: "product-analytics", workspacePath, engine: "v2", den,
    env: { OPENWORK_HOST_TOKEN: "analytics-fixture-host-token", VITE_OPENWORK_HOST_TOKEN: "analytics-fixture-host-token" },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{
      promptMarker: "Say hello", latestUserTurn: true, finalReply: "Hello from the fixture.", steps: [],
    }] }) },
  });
  const mock = app.mocks.agent;
  if (!mock) throw new Error("The deterministic model did not start");
  const workspace = await seed.workspace(app, workspacePath);
  await seed.evalIn(app, () => localStorage.removeItem("openwork.analytics.launch.v1"));
  await configureProvider(seed, app, workspace.workspaceId, "analytics-fixture", "first", {
    provider: { "analytics-fixture": {
      npm: "@ai-sdk/openai-compatible", name: "Analytics fixture",
      options: { baseURL: `${mock.url}/v1`, apiKey: "fixture-only" },
      models: { first: { name: "First fixture model" }, second: { name: "Second fixture model" } },
    } },
  }, "v2");
  await go(app, "/session");
  // The app still uses its real session endpoint. Fault just one create
  // request so the retry exercises the normal draft handoff.
  const failNextConversation = () => seed.evalIn(app, () => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method === "POST" && /\/(?:opencode2\/api|opencode)\/session\/?$/.test(url.pathname)) {
        window.fetch = send;
        return Promise.resolve(Response.json({ message: "private synthetic refusal" }, { status: 400 }));
      }
      return send.call(window, input, init);
    };
  });
  const additionalWorkspacePath = join(workspacePath, "additional-workspace");
  await mkdir(additionalWorkspacePath, { recursive: true });
  return {
    app, additionalWorkspacePath, failNextConversation,
    // The inspector is the local analytics sink; this observes captures without sending telemetry.
    events: () => seed.evalIn(app, () => (window.__openwork?.events(200) ?? [])
      .filter(event => event.name.startsWith("analytics."))),
  };
}
