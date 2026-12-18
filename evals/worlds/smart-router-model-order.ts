import type { Seed } from "@openwork/env";
import { ACME_MODEL, gatewayEnvironment, startAcmeGateway, startAcmeUpstream } from "../../worlds/lib/acme-gateway.ts";
import { jevEnvironment } from "./auto-router.ts";
import { isRecord } from "./library.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

export async function smartRouterModelOrderWorld(seed: Seed) {
  const stack = new AsyncDisposableStack();
  try {
    const upstream = await startAcmeUpstream(stack);
    const gateway = await gatewayEnvironment(upstream.baseUrl);
    const env = { ...gateway.env, DEN_DEPLOYMENT: "cloud", ...jevEnvironment(undefined) };
    const den = stack.use(await seed.den({ env, org: { name: "Studio", admin: { name: "Studio owner" } } }));
    if (!den.database) throw new Error("The Smart Router editor needs a local database.");
    await startAcmeGateway(stack, den.database.url, { baseUrl: gateway.baseUrl, env });
    await enableOrganizationCapabilities(seed, den.admin, { smartRouterModelOrder: true });
    const models = [
      { modelId: "claude-sonnet-5", tasks: ["Writing", "Code review"] },
      { modelId: "claude-opus-5", tasks: ["Writing", "Research"] },
      { modelId: ACME_MODEL, tasks: ["Writing", "Summaries"] },
    ];
    const created = await seed.api(den.admin, "/v1/inference-providers", {
      method: "POST",
      body: JSON.stringify({
        name: "Studio models", providerId: "anthropic", modelIds: models.map((model) => model.modelId),
        credential: { kind: "api_key", secret: upstream.key }, settings: { upstreamBaseUrl: `${upstream.baseUrl}/v1` }, allMembers: true,
      }),
    });
    const provider = isRecord(created.body) && isRecord(created.body.inferenceProvider) ? created.body.inferenceProvider : null;
    if (!created.response.ok || typeof provider?.id !== "string") throw new Error(`Provider setup failed (HTTP ${created.response.status}).`);
    const rows = models.map((model) => ({ ...model, providerId: provider.id }));
    const saved = await seed.api(den.admin, "/v1/org/auto-routers", {
      method: "POST", body: JSON.stringify({ name: "Editorial", models: rows }),
    });
    const routerId = isRecord(saved.body) && typeof saved.body.routerId === "string" ? saved.body.routerId : null;
    if (!saved.response.ok || !routerId) throw new Error(`Router setup failed (HTTP ${saved.response.status}).`);
    const assigned = await seed.api(den.admin, `/v1/org/auto-routers/${routerId}/assignment`, {
      method: "PUT", body: JSON.stringify({ assignment: { everyone: true, memberIds: [], teamIds: [] } }),
    });
    if (!assigned.response.ok) throw new Error(`Router assignment failed (HTTP ${assigned.response.status}).`);
    const startPath = `/dashboard/ai-gateway/smart-routers/${routerId}`;
    const web = await seed.web({ den, signedInAs: den.admin, startPath, headless: true, viewport: { width: 1280, height: 960 } });
    async function dragHandle(x: number, from: number, to: number) {
      const mouse = (type: string, y: number) => web.client.send("Input.dispatchMouseEvent", {
        type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
      });
      await mouse("mousePressed", from);
      try {
        for (let step = 1; step <= 8; step++) await mouse("mouseMoved", from + (to - from) * step / 8);
      } finally {
        await mouse("mouseReleased", to);
      }
    }
    return { den, web, rows, routerId, dragHandle, async [Symbol.asyncDispose]() { await stack.disposeAsync(); } };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}
