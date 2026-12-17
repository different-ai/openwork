import { setViewport } from "@openwork/cdp";
import type { AppWeb, Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";
import { startQuestionFilm } from "./question-film.ts";

const captions = {
  direct: "A · Normal task — the agent just does it, no question (scripted model)",
  pending: "B · A question it really needs — compact, inline in the conversation",
  answer: "C · Answer it — the question clears and the work continues",
  stop: "D · Stop while it waits — no question left behind, even after reload",
  multi: "E · Pick several — multi-choice question",
};

async function startFilm(app: AppWeb) {
  const film = await startQuestionFilm(app);
  return film && { caption: (beat: keyof typeof captions) => film.caption(captions[beat]), hold: () => film.hold(), stop: film.stop };
}

export async function questionInlineLifecycle(seed: Seed) {
  const direct = {
    title: "Draft a product update",
    prompt: "Draft a two-sentence product update about the new workspace view.",
    marker: "two-sentence product update",
    reply: "The new workspace view puts recent projects in one place. It will roll out to everyone next week.",
  };
  const ask = {
    title: "Pick a launch format",
    prompt: "Help me pick a format for the launch update.",
    marker: "format for the launch update",
    reply: "Going with that format. I will draft the launch update next.",
    question: "Which format should the launch update use?",
    options: ["Video", "Blog post", "Slides"],
  };
  const stop = {
    title: "Pause the release plan",
    prompt: "Help me choose how to share the release plan.",
    marker: "share the release plan",
    question: "How should we share the release plan?",
  };
  const multi = {
    title: "Plan the weekly digest",
    prompt: "Plan the weekly digest with me.",
    marker: "weekly digest with me",
    reply: "The digest will cover the topics you picked. I will draft the first issue next.",
    question: "Which topics should the weekly digest cover?",
    options: ["Product", "Sales", "Hiring", "Finance", "Support"],
  };
  const questionStep = (header: string, question: string, options: string[], multiple = false) => ({
    tool: "question",
    arguments: { questions: [{ header, question, multiple, options: options.map(label => ({ label, description: label })) }] },
  });
  const workspacePath = seed.tmpPath("question-inline-lifecycle");
  const app = await seed.appWeb({ name: "question-inline-lifecycle", workspacePath, engine: "v2", headless: true, mocks: {
    agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: [
      { promptMarker: direct.marker, latestUserTurn: true, finalReply: direct.reply, steps: [] },
      { promptMarker: ask.marker, latestUserTurn: true, finalReply: ask.reply, steps: [questionStep("Format", ask.question, ask.options)] },
      { promptMarker: stop.marker, latestUserTurn: true, finalReply: "The release plan is ready.", steps: [questionStep("Format", stop.question, ask.options)] },
      { promptMarker: multi.marker, latestUserTurn: true, finalReply: multi.reply, steps: [questionStep("Topics", multi.question, multi.options, true)] },
    ] }),
  } });
  await setViewport(app, { width: 1280, height: 800, deviceScaleFactor: process.env.QUESTION_UX_FILM ? 2 : 1 });
  const workspace = await seed.workspace(app, workspacePath);
  const mock = app.mocks.agent;
  if (!mock) throw new Error("The isolated model did not start.");
  const provider = "question-test-provider";
  const model = "question-test-model";
  await configureProvider(seed, app, workspace.workspaceId, provider, model, {
    enabled_providers: [provider], model: `${provider}/${model}`, permission: { question: "allow" },
    provider: { [provider]: {
      npm: "@ai-sdk/openai-compatible", name: "Question test provider",
      options: { baseURL: `${mock.url}/v1`, apiKey: "synthetic-unused" },
      models: { [model]: { name: "Question test model" } },
    } },
  }, "v2");
  return {
    app,
    direct: { ...direct, ...await seed.session(app, { title: direct.title }) },
    ask: { ...ask, ...await seed.session(app, { title: ask.title }) },
    stop: { ...stop, ...await seed.session(app, { title: stop.title }) },
    multi: { ...multi, ...await seed.session(app, { title: multi.title }) },
    startFilm: () => startFilm(app),
  };
}
