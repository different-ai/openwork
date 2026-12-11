import { browserScript, evaluateOnSurface, setViewport } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { realQuestionThreads, type ReplayThread } from "../fixtures/question-real-threads.ts";
import { configureProvider } from "./chat.ts";
import { startQuestionFilm } from "./question-film.ts";

// The scripted model answers each turn with the text a real session produced.
// A turn is matched by the person's latest message, so every message in the
// fixture must be found in exactly one turn.
function workloads(threads: ReplayThread[]) {
  const turns = threads.flatMap(thread => thread.turns);
  for (const turn of turns) {
    const matches = turns.filter(other => turn.user.includes(other.user)).length;
    if (matches !== 1 || /\n/.test(turn.user)) throw new Error(`Replay message is not a unique single line: ${turn.user}`);
  }
  return turns.map(turn => ({
    promptMarker: turn.user,
    latestUserTurn: true,
    // The engine ends a turn whose question was skipped or stopped, so this text is never sent.
    finalReply: turn.reply ?? "This question was not answered.",
    finalReplyChunkSize: 16,
    steps: turn.ask ? [{
      tool: "question",
      say: turn.say,
      arguments: { questions: turn.ask.map(question => ({ ...question, multiple: question.multiple === true })) },
    }] : [],
  }));
}

export async function questionRealThreads(seed: Seed) {
  const threads = realQuestionThreads;
  const workspacePath = seed.tmpPath("question-real-threads");
  const app = await seed.appWeb({ name: "question-real-threads", workspacePath, engine: "v2", headless: true, mocks: {
    // "NONE" keeps the scripted model from suggesting a follow-up in the message box.
    agent: seed.mock({ isolatedProcessEnv: true, agentUtilityReply: "NONE", agentWorkloads: workloads(Object.values(threads)) }),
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
  const session = async (thread: ReplayThread) => ({ ...thread, ...await seed.session(app, { title: thread.title }) });
  return {
    app,
    disk: await session(threads.disk),
    finder: await session(threads.finder),
    search: await session(threads.search),
    node: await session(threads.node),
    formats: await session(threads.formats),
    formatsExplained: await session(threads.formatsExplained),
    installer: await session(threads.installer),
    // How many pieces of the open question's options the layout cuts off instead of showing in full.
    cutOffOptionText: () => evaluateOnSurface(app, browserScript(() => {
      const options = '[data-thread-scroll] section[data-question-variant="thread"] [data-question-options] button';
      return [...document.querySelectorAll(`${options}, ${options} *`)].filter((node) => {
        const style = getComputedStyle(node);
        return style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none"
          || (style.overflowX !== "visible" && node.scrollWidth > node.clientWidth + 1);
      }).length;
    }, [])),
    startFilm: () => startQuestionFilm(app),
  };
}
