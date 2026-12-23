import { createServer } from "node:http";
import { setViewport } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { close, listen, sendJson } from "./openwork-server-cli.ts";
import { configureProvider } from "./chat.ts";

const place = { header: "Place", question: "Where should the picnic be?", multiple: false, options: ["Park", "Beach"].map(label => ({ label, description: label })) };
const activities = { header: "Activities", question: "Which activities should we plan?", multiple: true, options: ["Games", "Music", "Crafts"].map(label => ({ label, description: label })) };

export async function inlineQuestionFlow(seed: Seed) {
  const server = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "authorization,content-type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.url === "/v1/features") return sendJson(res, 200, { features: { inlineQuestionFlow: true } });
    sendJson(res, req.url === "/api/auth/get-session" ? 200 : 404, null);
  });
  const origin = await listen(server);
  try {
    const chats = {
      resume: { title: "Plan the spring picnic", prompt: "Plan the spring picnic with me.", reply: "The spring picnic plan is ready." },
      typed: { title: "Plan the summer picnic", prompt: "Plan the summer picnic with me.", reply: "The summer picnic plan is ready." },
      skipped: { title: "Plan the autumn picnic", prompt: "Plan the autumn picnic with me.", reply: "The autumn picnic plan is ready." },
      stopped: { title: "Plan the winter picnic", prompt: "Plan the winter picnic with me.", reply: "The winter picnic plan is ready." },
    };
    const workspacePath = seed.tmpPath("inline-question-flow");
    const app = await seed.appWeb({ name: "inline-question-flow", workspacePath, engine: "v2", headless: true, den: { apiUrl: origin, webUrl: origin },
      env: { OPENWORK_DISABLE_FREE_INFERENCE: "1" }, mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: Object.values(chats).map(chat => ({
        promptMarker: chat.prompt, latestUserTurn: true, finalReply: chat.reply,
        steps: [{ tool: "question", arguments: { questions: [place, activities] } }],
      })) }) } });
    await setViewport(app, { width: 1280, height: 800, deviceScaleFactor: 1 });
    const workspace = await seed.workspace(app, workspacePath);
    const mock = app.mocks.agent;
    if (!mock) throw new Error("The isolated model did not start.");
    await configureProvider(seed, app, workspace.workspaceId, "question-test-provider", "question-test-model", {
      enabled_providers: ["question-test-provider"], model: "question-test-provider/question-test-model", permission: { question: "allow" },
      provider: { "question-test-provider": {
        npm: "@ai-sdk/openai-compatible", name: "Question test provider",
        options: { baseURL: `${mock.url}/v1`, apiKey: "synthetic-unused" },
        models: { "question-test-model": { name: "Question test model" } },
      } },
    }, "v2");
    const add = async (chat: typeof chats.resume) => ({ ...chat, ...await seed.session(app, { title: chat.title }) });
    return { app, place: place.question, activities: activities.question,
      resume: await add(chats.resume), typed: await add(chats.typed), skipped: await add(chats.skipped), stopped: await add(chats.stopped),
      async [Symbol.asyncDispose]() { await close(server); } };
  } catch (error) { await close(server); throw error; }
}
