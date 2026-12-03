import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { configureProvider } from "../worlds/chat.ts";

const prompt = "Summarize the release notes.";
const draft = "Keep it to one paragraph.";
const reply = "The release makes it easier to keep track of ongoing work.";
const stop = { role: "button", label: "Stop" } as const;

const test = spec.world(async (seed) => {
  const engine = "v2";
  const workspacePath = seed.tmpPath("composer-without-shortcut-hint");
  const mock = seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{
    promptMarker: prompt, latestUserTurn: true, steps: [], finalReply: reply,
    finalReplyChunks: [reply], finalReplyInitiallyReleasedChunks: 0,
  }] });
  const app = await seed.appWeb({ name: "composer-without-shortcut-hint", workspacePath, engine, mocks: { agent: mock } });
  const witness = app.mocks.agent;
  if (!witness) throw new Error("The model witness did not start");
  const workspace = await seed.workspace(app, workspacePath);
  const providerId = "release-notes-mock";
  const modelId = "release-notes-model";
  await configureProvider(seed, app, workspace.workspaceId, providerId, modelId, {
    provider: { [providerId]: {
      npm: "@ai-sdk/openai-compatible", name: "Release notes mock",
      options: { baseURL: `${witness.url}/v1`, apiKey: "sk-release-notes-fixture" },
      models: { [modelId]: { name: "Release notes model" } },
    } },
  }, engine);
  const session = await seed.session(app, { title: "Release notes" });
  return {
    app, session,
    replyState: () => witness.agentReplyState(prompt),
    releaseReply: () => witness.releaseAgentReply(prompt),
  };
}, { timeout: 180_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

test("a person can draft a follow-up without shortcut instructions while the agent works", async ({ world, user, probe, step, evidence }) => {
  await step("given: the agent is working on a release summary", async () => {
    await user.click({ testId: `sidebar-session-${world.session.sessionId}` });
    await user.see("composer", { editable: true, timeoutMs: 45_000 });
    await user.type("composer", prompt);
    await user.press("Enter");
    await user.see(stop, { timeoutMs: 30_000 });
    const state = await probe.eventually(() => world.replyState(), {
      within: 30_000, label: "the agent is still working", until: (value) => value.waiting > 0,
    });
    evidence.recordAssertionEvidence("The agent is still working", `Held replies: ${state.waiting}. Stop is visible.`, state.waiting > 0);
  });

  await step("after: the follow-up draft is visible without shortcut instructions", async () => {
    await user.type("composer", draft);
    await user.see(stop);
    const hints = (await probe.dom("[data-composer-follow-up-chords]")).elements.length;
    evidence.recordAssertionEvidence("The busy composer has no shortcut hint", `Shortcut hint rows: ${hints}. Stop is still visible.`, hints === 0);
    await user.screenshot();
    expect(hints).toBe(0);
  });

  await step("then: the agent finishes without sending the draft", async () => {
    await world.releaseReply();
    await user.see({ text: reply }, { timeoutMs: 30_000 });
    await user.see({ role: "button", label: "Run task" });
    const messages = (await probe.dom('[data-message-role="user"]')).elements.map((element) => element.text);
    evidence.recordAssertionEvidence("The follow-up remains unsent", `Sent messages: ${messages.join(", ")}`, messages.length === 1 && messages[0]?.includes(prompt) === true);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(prompt);
    await user.screenshot();
  });
});
