import type { Seed } from "@openwork/env";
import { createServer } from "node:http";
import { once } from "node:events";
import { launcherAssets } from "../../examples/modules/workbench/launcher.mjs";
import { sessionAssets } from "../../examples/modules/workbench/session-assets.mjs";
import { previewWorkspace } from "./local-module-preview.ts";

export async function moduleViews(seed: Seed) {
  const requests: { url?: string; hasCredentials: boolean }[] = [];
  const shells = new Map([...sessionAssets(), ...launcherAssets()]);
  const site = createServer((req, res) => {
    requests.push({ url: req.url, hasCredentials: Boolean(req.headers.authorization || req.headers.cookie || req.headers.referer) });
    const asset = shells.get(req.url ?? "");
    if (!asset || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": asset.type, "referrer-policy": "no-referrer" }).end(asset.body);
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("The view did not start.");
    const url = "http://127.0.0.1:" + address.port + "/inbox";
    const workspace = await previewWorkspace(seed, undefined, JSON.stringify([{ binding: "inbox", url }]));
    return { ...workspace, url, requests, async [Symbol.asyncDispose]() { site.close(); site.closeAllConnections(); } };
  } catch (error) { site.close(); throw error; }
}
