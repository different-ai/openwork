import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { evaluate } from "@openwork/cdp";
import type { Place, Seed } from "@openwork/env";
import { chrome } from "@openwork/hosts";
import { z } from "zod";
import { guide, guidePage } from "../../examples/modules/workbench/browser/guide.mjs";
import { providerServer } from "../../examples/modules/workbench/browser/http.mjs";
import { createProvider } from "../../packages/module-host/backend/index.mjs";
import { close, listen } from "./openwork-server-cli.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

const releaseInfo = z.object({
  id: z.string(), digest: z.string(), servicePermissions: z.array(z.string()).optional(),
  backend: z.object({ digest: z.string() }).optional(),
});
async function build(seed: Seed, directory: string) {
  const file = seed.tmpPath("browser-" + directory) + ".json";
  const { stdout } = await promisify(execFile)(process.execPath, [
    "packages/cli/bin/openwork.mjs", "extensions", "build", "examples/modules/workbench/browser/" + directory,
    "--out", file, "--json",
  ], { cwd: resolve(import.meta.dirname, "../..") });
  const release: unknown = JSON.parse(await readFile(file, "utf8"));
  return { ...releaseInfo.parse(JSON.parse(stdout)), release };
}

// A disposable second Chrome renders the real example site. Only the demo's
// address navigation is needed here. The example's Playwright test drives its
// full provider including keyboard, pointer, files and control handoff.
export async function extensionBrowser(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Use a disposable local Den.");
  const stack = new AsyncDisposableStack();
  try {
    const client = await build(seed, "client");
    const lab = await build(seed, "provider");
    const policy = seed.tmpPath("browser-policy") + ".json";
    await writeFile(policy, "[]", { mode: 0o600 });
    const { den, webPort } = await denForAppWeb(seed, {
      web: false, env: { DEN_DEPLOYMENT: "cloud", DEN_EXTENSION_BINDINGS_FILE: policy },
      org: { name: "Field team", members: { reviewer: { name: "Pilot reviewer" }, other: { name: "Teammate" } } },
    });
    const { reviewer, other } = den.members;
    if (!reviewer || !other) throw new Error("The two test members are required.");
    const organizationId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
    const context = z.object({ currentMember: z.object({ id: z.string() }) });
    const memberId = context.parse((await seed.api(reviewer, "/v1/org")).body).currentMember.id;
    const site = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(guidePage(req.url === "/headland" ? "/headland" : "/"));
    });
    const home = await listen(site);
    stack.defer(() => close(site));
    const tab = stack.use(await chrome({ host: place.host(), name: "browser-provider", startUrl: home, headless: true }));
    await tab.client.send("Emulation.setDeviceMetricsOverride", { width: 960, height: 570, deviceScaleFactor: 1, mobile: false });
    const token = crypto.randomUUID();
    const descriptor = z.object({ backend: z.object({ descriptor: z.unknown() }) }).parse(lab.release).backend.descriptor;
    let visits = 0, frames = 0, navigated = false, trailFrames = 0;
    const provider = createProvider({
      organizationId, token, descriptor,
      functions: { async describeTab() {
        const info = await evaluate(tab.client, () => ({ path: location.pathname, title: document.title }));
        return { title: info.title, url: guide + info.path, site: guide };
      } },
      channels: { viewport({ actor, mode }) {
        if (actor.memberId !== memberId) throw new Error("Wrong browser owner.");
        return {
          async next(signal) {
            await delay(150, undefined, { signal });
            const image = await tab.client.send("Page.captureScreenshot", { format: "jpeg", quality: 85 });
            frames++;
            if (navigated) trailFrames++;
            return Buffer.from(z.object({ data: z.string() }).parse(image).data, "base64");
          },
          async send(input, signal) {
            if (mode !== "control" || input.type !== "visit" || input.url !== guide + "/headland") throw new Error("Outside the test site.");
            visits++;
            await tab.client.send("Page.navigate", { url: home + "/headland" });
            while (!await evaluate(tab.client, () => location.pathname === "/headland" && document.readyState === "complete").catch(() => false)) {
              await delay(30, undefined, { signal });
            }
            navigated = true;
          },
        };
      } },
    });
    const server = providerServer(provider);
    const origin = await listen(server);
    stack.defer(() => close(server));
    stack.defer(() => provider.close());
    await writeFile(policy, JSON.stringify([{
      organizationId, extensionId: lab.id, binding: "chromium", origin, token, descriptorDigest: lab.backend?.digest,
      functions: ["describeTab"], reads: ["describeTab"], permissions: [], requiredPermissions: [],
      publication: { digest: lab.digest, consumers: [{ id: client.id, digest: client.digest, permissions: client.servicePermissions }] },
    }]));
    const root = "/v1/org/extensions";
    for (const { digest, release, id } of [lab, client]) {
      const install = await seed.api(den.admin, root, { method: "PUT", body: JSON.stringify({
        id, organizationId, expectedRevision: 0, release, approvedDigest: digest, audience: { mode: "members", members: [memberId] },
      }) });
      if (!install.response.ok) throw new Error("Browser installation failed with HTTP " + install.response.status);
    }
    const hostToken = crypto.randomUUID();
    const { app, workspace } = await signedInAppWeb(seed, {
      den, webPort, as: "reviewer", name: "extension-browser", workspacePath: seed.tmpPath("reviewer"),
      engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
      mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
    });
    return {
      app, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session",
      visits: () => visits, frames: () => frames, trailFrames: () => trailFrames,
      async otherApps() {
        const catalog = await seed.api(other, root);
        if (!catalog.response.ok) throw new Error("Could not check the excluded teammate.");
        return z.object({ installations: z.array(z.unknown()) }).parse(catalog.body).installations;
      },
      async revoke() {
        const result = await seed.api(den.admin, root + "/" + lab.id + "/audience", { method: "PUT", body: JSON.stringify({
          organizationId, approvedDigest: lab.digest, expectedRevision: 1, expectedAudienceRevision: 1, audience: { mode: "members", members: [] },
        }) });
        if (!result.response.ok) throw new Error("Provider withdrawal failed.");
      },
      async [Symbol.asyncDispose]() { await stack.disposeAsync(); },
    };
  } catch (error) { await stack.disposeAsync(); throw error; }
}
