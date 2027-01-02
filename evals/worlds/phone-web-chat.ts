import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addInitScript, allocateFreePorts, navigate } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { z } from "zod";
import { startChatHost } from "../../ee/apps/headless-runner/cloud-chats/host.mjs";
import { startTestModel } from "../../ee/apps/headless-runner/cloud-chats/test-model.mjs";

export async function phoneWebChat(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL) throw new Error("The phone journey needs an isolated Den.");
  const stack = new AsyncDisposableStack();
  try {
    const [api, web, webPort] = await allocateFreePorts(3);
    if (!api || !web || !webPort) throw new Error("Three local ports are required.");
    const root = await mkdtemp(join(tmpdir(), "phone-web-chat-"));
    stack.defer(() => rm(root, { recursive: true, force: true }));
    const cellToken = crypto.randomUUID();
    const denToken = crypto.randomUUID();
    const model = await startTestModel();
    stack.defer(() => model.close());
    const host = await startChatHost({ root, env: {
      OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken, OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${api}`,
      OPENWORK_CHAT_MODEL_URL: model.url, OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "local-no-key",
    } });
    stack.defer(() => host.close());
    const den = await seed.den({
      web: false, ports: { api, web }, trustedOrigins: [`http://127.0.0.1:${webPort}`],
      org: { name: "Planning team", members: { teammate: { name: "Teammate" } } },
      env: {
        DEN_DEPLOYMENT: "cloud", DEN_OPENWORK_WEB_ENABLED: "true", DEN_FEATURE_CLOUD_CHATS: "true",
        DEN_FEATURE_COMPUTERS: "true", DEN_FEATURE_CHAT_AND_PROJECTS: "true", DEN_FEATURE_REMOTE_DEVICES: "true",
        DEN_FEATURE_ACTIVATION_CHECKLIST: "true", DEN_FEATURE_ONBOARDING_IMPROVEMENT: "true",
        OPENWORK_CHAT_CELL_URL: host.url, OPENWORK_CHAT_CELL_TOKEN: cellToken, OPENWORK_CHAT_DEN_TOKEN: denToken,
        OPENWORK_CHAT_MODEL_ID: "local-test", STRIPE_SECRET_KEY: "",
      },
    });
    const app = await seed.appWeb({
      name: "phone-web-chat", workspacePath: seed.tmpPath("planning"), webPort, den: den.ref, headless: true, engine: "v1",
      env: { OPENWORK_DEV_HEADLESS_DEN_API_TARGET: den.ref.apiUrl, VITE_OPENWORK_DEPLOYMENT: "web" },
    });
    await seed.signIn(app, den.admin, "Workspace owner");
    await app.client.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36" });
    await app.client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await app.client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await addInitScript(app.client, () => { Reflect.set(window, "__OPENWORK_GATEWAY__", { version: 1 }); });
    await navigate(app.client, app.webUrl);
    const chats = async (account: typeof den.admin) => {
      const result = await seed.api(account, "/v1/cloud/chats");
      return z.object({ chats: z.array(z.object({ sessionId: z.string() })) }).parse(result.body).chats;
    };
    return {
      app,
      mine: () => chats(den.admin),
      teammate: () => chats(den.members.teammate),
      async billing() {
        const result = await seed.api(den.admin, "/v1/billing/web");
        return z.object({ billing: z.object({ stripe: z.object({ web: z.object({
          memberCanChat: z.boolean(), memberHasAccess: z.boolean(),
        }) }) }) }).parse(result.body).billing.stripe.web;
      },
      [Symbol.asyncDispose]: () => stack.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}
