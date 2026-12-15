// Runs only inside the guest, from /workspace/worlds. Use the checked-out revision's real drivers.
import { mkdir } from "node:fs/promises";
import { bootDenPreview } from "./lib/preview.ts";
import { resolvePlace } from "../evals/packages/env/src/place.ts";
import { app } from "../evals/packages/env/src/desktop-app.ts";
import { hold } from "../packages/world/src/hold.ts";
import { secret } from "../packages/world/src/outputs.ts";
import { createAndSelectWorkspace } from "../evals/packages/behaviors/src/desktop-boot.ts";

async function enableFeatures(den) {
  const origin = new URL(den.ref.apiUrl);
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !den.database)
    throw new Error("Expected an owned loopback Den");
  async function request(path, body) {
    const r = await fetch(new URL(path, origin), {
      method: body ? "PUT" : "GET",
      redirect: "error",
      headers: {
        origin: den.ref.webUrl,
        "content-type": "application/json",
        authorization: `Bearer ${den.admin.token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error(`Preview Den ${path}: HTTP ${r.status}`);
    return r.json();
  }
  const org = (await request("/v1/org")).organization.id;
  const { features, deployment } = await request("/v1/admin/features");
  const available = features.filter((f) => f.available);
  if (!org || !available.length) throw new Error("No available organization features");
  const path = `/v1/admin/organizations/${encodeURIComponent(org)}/capabilities`;
  const capabilities = Object.fromEntries(
    available.filter((f) => !f.killed && f.lock !== false).map((f) => [f.key, true]),
  );
  await request(path, { capabilities });
  const { featureStates } = await request(path);
  const unavailable = features.filter((f) => !f.available).map((f) => f.key);
  const effective = Object.entries(featureStates);
  const off = effective.filter(([key, state]) => !state.enabled && !unavailable.includes(key)).map(([key]) => key);
  const enabled = effective.filter(([, state]) => state.enabled).length;
  return `${deployment}: ${enabled}/${effective.length} effective; ${available.length} configurable${unavailable.length ? "; unavailable: " + unavailable.join(", ") : ""}${off.length ? "; off: " + off.join(", ") : ""}`;
}

async function main() {
  const [name, scenario, flags] = process.argv.slice(2);
  if (!["preview-full", "preview-den"].includes(name) || !["team", "workspace", "restricted"].includes(scenario))
    throw new Error("Expected a seeded Den scenario");
  await using stack = new AsyncDisposableStack();
  const place = resolvePlace();
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL)
    throw new Error("Cua guest requires an isolated local Den");
  if (flags === "--all-features") process.env.DEN_DEPLOYMENT = "cloud";
  const { den, outputs } = await bootDenPreview(stack, place, "den", scenario);
  if (name === "preview-full") {
    // A cold enterprise desktop has no workspace client until its organization is resolved.
    const desktop = stack.use(
      await app({
        den,
        place,
        as: "admin",
        enterpriseActivated: true,
        workspace: false,
        env: { VITE_DISABLE_OPENWORK_MODELS: "0", OPENWORK_AUTOMATION_RUNNER: "on" },
      }),
    );
    const path = "/home/world/Project";
    await mkdir(path, { recursive: true });
    // Let the organization's first route and local server settle before submitting a folder.
    const { waitFor } = await import("../evals/packages/behaviors/src/desktop.ts");
    await waitFor(desktop, () => {
      const text = document.body.innerText;
      return location.hash.includes("/onboarding") || (text.includes("Preview owner") && text.includes("What do you need done?"));
    }, { timeoutMs: 90000, label: "signed-in preview owner" });
    await createAndSelectWorkspace(desktop, { path });
    outputs.cdp = secret(desktop.handle.cdpUrl);
    if (flags === "--all-features") {
      outputs.features = await enableFeatures(den);
      await desktop.client.send("Page.reload", { ignoreCache: true });
      await waitFor(desktop, () => document.body.innerText.includes("Preview owner") && document.body.innerText.includes("Project"),
        { timeoutMs: 90000, label: "signed-in desktop after feature refresh" });
    }
  } else if (flags === "--all-features") outputs.features = await enableFeatures(den);
  await hold({ name, outputs });
}
await main();
