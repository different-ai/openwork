import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { configureProvider } from "../worlds/chat.ts";

const first = { prompt: "When is our next design review?", reply: "The design review is on Thursday.", model: "alpha" };
const switched = { prompt: "Who will lead the discussion?", reply: "Sam will lead the discussion.", model: "beta" };
const next = { prompt: "What should I bring to the workshop?", reply: "Please bring your sketches.", model: "beta" };
const wait = { timeoutMs: 45_000 };

const test = spec.world(async seed => {
  const workspacePath = seed.tmpPath("new-chat-model");
  const agent = seed.mock({ isolatedProcessEnv: true, agentWorkloads: [first, switched, next].map(turn => ({
    promptMarker: turn.prompt, latestUserTurn: true, steps: [], finalReply: turn.reply,
  })) });
  const app = await seed.appWeb({ name: "new-chat-model", workspacePath, engine: "v2", headless: true,
    env: { OPENWORK_DISABLE_FREE_INFERENCE: "1" }, mocks: { agent } });
  const workspace = await seed.workspace(app, workspacePath);
  const witness = app.mocks.agent;
  if (!witness) throw new Error("The local provider did not start.");
  await configureProvider(seed, app, workspace.workspaceId, "studio", "alpha", {
    enabled_providers: ["studio"],
    provider: { studio: {
      npm: "@ai-sdk/openai-compatible", name: "Studio", options: { baseURL: `${witness.url}/v1`, apiKey: "synthetic" },
      models: { alpha: { name: "Alpha", cost: { input: 0, output: 0 } }, beta: { name: "Beta", cost: { input: 1, output: 1 } } },
    } },
  }, "v2", "catalog-only");
  return { app, home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session`,
    models: async (promptMarker: string) => (await witness.agentRequests({ promptMarker }))
      .filter(request => request.kind === "final" && request.promptMarker === promptMarker).map(request => request.model) };
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("signed-out chats can send immediately and reuse the last model after a reload", async ({ world, user, step, evidence }) => {
  const send = async (turn: typeof first) => {
    await user.type("composer", turn.prompt);
    await user.press("Enter");
    await user.see({ text: turn.reply }, wait);
    const models = await world.models(turn.prompt);
    evidence.recordAssertionEvidence(`Reply from ${turn.model}`, `Provider received ${models.join(", ")}`, models.length === 1 && models[0] === turn.model);
    expect(models).toEqual([turn.model]);
  };
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await step("before: a fresh signed-out workspace shows Alpha without opening the model picker", async () => {
    await user.navigate(world.home);
    await user.see("composer", { ...wait, editable: true });
    await user.see({ text: "Sign in" }, wait);
    await user.see({ text: "Alpha" }, wait);
    await user.screenshot();
  });
  await step("the first message gets a reply and switching to Beta changes the next request", async () => {
    await send(first);
    await user.click({ label: "Change model" });
    const beta = { testId: "model-option-studio-beta" };
    await user.see(beta, wait);
    await user.click(beta);
    await user.see({ text: "Beta" }, wait);
    await send(switched);
    await user.screenshot();
  });
  await step("after: a new chat still uses Beta after reloading", async () => {
    await user.click({ role: "button", label: /^New (chat|session)$/i });
    await user.see({ text: "What do you need done?" }, wait);
    await user.notSee({ text: switched.reply }, wait);
    await user.see({ text: "Beta" }, wait);
    await user.reload();
    await user.see({ text: "What do you need done?" }, wait);
    await user.see("composer", { ...wait, editable: true });
    await user.see({ text: "Beta" }, wait);
    await send(next);
    await user.screenshot();
  });
});
