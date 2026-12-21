import { mkdir, realpath } from "node:fs/promises";
import { addInitScript } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

export async function cloudChatsWorld(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { web: false, env: { DEN_DEPLOYMENT: "cloud" }, org: { name: "Planning team" } });
  const root = seed.tmpPath("research");
  await mkdir(root, { recursive: true });
  const { app } = await signedInAppWeb(seed, { den, webPort, workspacePath: await realpath(root), name: "cloud-chats", engine: "v1", env: { PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false" } });
  await addInitScript(app.client, () => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method === "GET" && path.endsWith("/v1/org")) {
        const response = await original(input, init);
        if (!response.ok) return response;
        const org = await response.json();
        document.documentElement.dataset.cloudFeatureDelivered = "true";
        return Response.json({ ...org, features: { ...org.features, cloudChats: true } });
      }
      if (method === "GET" && path.endsWith("/v1/cloud/chats")) {
        document.documentElement.dataset.cloudDirectoryRequested = "true";
        return Response.json({ chats: [{ sessionId: "ses_planning", title: "Plan the team offsite" }], nextCursor: null });
      }
      return original(input, init);
    };
  });
  return { app, den };
}
