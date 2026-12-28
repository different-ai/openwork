import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";
import { configureProvider } from "../worlds/chat.ts";

const test = spec.world(async seed => {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Studio", members: { member: { name: "Studio member" } } },
  });
  const flag = await seed.api(den.admin, "/v1/admin/features/extensionRuntime", {
    method: "PUT", body: JSON.stringify({ enabled: true }),
  });
  if (!flag.response.ok) throw new Error(`Enable extensions: ${flag.response.status}`);
  const path = "/v1/org/extensions/installation";
  const saved = await seed.api(den.admin, path, { method: "PUT", body: JSON.stringify({
    expectedRevision: 0, extensions: [{ id: "voice", release: "one", attachments: "deny",
      views: { composer: "combined", session: { title: "Vocal studio", layout: "mixer",
        items: [{ label: "Review balance", command: "Review the balance of the two voices." }] } } }],
  }) });
  if (!saved.response.ok) throw new Error(`Install vocal studio: ${saved.response.status}`);
  const host = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "member", name: "extension-runtime", workspacePath: seed.tmpPath("studio"),
    engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: host, VITE_OPENWORK_HOST_TOKEN: host },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  const provider = app.mocks.agent;
  if (!provider) throw new Error("Missing local studio model");
  await configureProvider(seed, app, workspace.workspaceId, "local-studio", "studio", { provider: { "local-studio": {
    npm: "@ai-sdk/openai-compatible", name: "Local studio", options: { baseURL: `${provider.url}/v1`, apiKey: "local-fixture" },
    models: { studio: { name: "Studio model" } },
  } } }, "v2");
  return { app, den, path, home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session` };
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("a member can work in the installed vocal studio without gaining installation access", async ({ user, world, probe, step, evidence }) => {
  await step("the member opens a new chat with both vocal tracks", async () => {
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see("composer", { timeoutMs: 45000 });
    await user.see({ text: "Vocal studio" }, { timeoutMs: 30000 });
    const tracks = (await probe.dom('input[type="range"][aria-label$=" level"]')).elements.length;
    evidence.recordAssertionEvidence("Lead and Harmony both have level controls", `${tracks} faders`, tracks === 2);
    expect(tracks).toBe(2);
    const pickers = (await probe.dom('input[type="file"]:enabled')).elements.length;
    evidence.recordAssertionEvidence("The studio allows local recording but blocks uploads", `${pickers} enabled file inputs`, pickers === 0);
    expect(pickers).toBe(0);
    await user.screenshot();
  });
  await step("the review command leaves an editable draft", async () => {
    await user.click({ role: "button", label: "Review balance" });
    await user.see({ text: "Review the balance of the two voices." });
    const draft = (await probe.dom('[contenteditable="true"]')).elements.map(el => el.text).join(" ");
    evidence.recordAssertionEvidence("The draft waits for Send", draft, draft.includes("two voices"));
    expect(draft).toContain("two voices");
    await user.screenshot();
  });
  await step("the member cannot inspect administrator installation details", async () => {
    await user.see({ text: "Vocal studio" });
    const { response } = await probe.api(world.den.members.member!, world.path);
    evidence.recordAssertionEvidence("Only administrators can review the installation", `HTTP ${response.status}`, response.status === 403);
    expect(response.status).toBe(403);
  });
});
