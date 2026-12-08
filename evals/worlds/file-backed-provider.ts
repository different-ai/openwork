import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootManagedOpenworkServer, close, isRecord, listen, readBody, sendJson, sendStream } from "./openwork-server-cli.ts";

const provider = "fixture-provider";
const model = "fixture-model";
const answer = "The custom provider answered.";
const key = "synthetic-provider-key";
const modelChoice = { providerID: provider, modelID: model };

export async function fileBackedProvider() {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "file-backed-provider-")));
  const workspace = join(scratch, "workspace");
  await mkdir(workspace);
  const requests: { path: string; authenticated: boolean; model: unknown }[] = [];
  const mock = createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions") return sendJson(response, 404, { error: "not_found" });
    const body: unknown = JSON.parse(await readBody(request));
    requests.push({ path: request.url, authenticated: request.headers.authorization === `Bearer ${key}`, model: isRecord(body) ? body.model : undefined });
    const chunk = { id: "fixture-response", object: "chat.completion.chunk", created: 1, model };
    sendStream(response, [
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } },
    ]);
  });
  let managed: Awaited<ReturnType<typeof bootManagedOpenworkServer>> | undefined;
  try {
    const endpoint = `${await listen(mock)}/v1`;
    const repository = spawnSync("git", ["init", "-q"], { cwd: workspace });
    if (repository.status !== 0) throw new Error("Could not isolate the fixture from parent workspace configuration.");
    const endpointFile = join(workspace, "provider-endpoint");
    await writeFile(endpointFile, "\n");
    await writeFile(join(workspace, "provider-key"), `${key}\n`, { mode: 0o600 });
    await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: { [provider]: {
        npm: "@ai-sdk/openai-compatible", name: "Custom provider",
        options: { baseURL: "{file:./provider-endpoint}", apiKey: "{file:./provider-key}" },
        models: { [model]: { name: "Custom model", limit: { context: 200000, output: 8192 } } },
      } },
    }));
    const engine = managed = await bootManagedOpenworkServer({
      scratch, workspace, token: "fixture-owner", sink: () => undefined,
      env: { OPENWORK_ENGINE_V2_PREVIEW: "0", OPENWORK_DISABLE_FREE_INFERENCE: "1", OPENCODE_DISABLE_MODELS_FETCH: "true" },
    });
    return {
      async catalogHasModel() {
        const result = await engine.engine("GET", "/config/providers");
        return isRecord(result) && Array.isArray(result.providers) && result.providers.some(entry =>
          isRecord(entry) && entry.id === provider && isRecord(entry.models) && model in entry.models);
      },
      saveEndpoint: () => writeFile(endpointFile, `${endpoint}\n`),
      sentRequests: () => requests.slice(),
      async chat() {
        const session = await engine.engine("POST", "/session", { title: "Custom provider chat" });
        if (!isRecord(session) || typeof session.id !== "string") throw new Error("The engine did not create a chat");
        const sessionPath = `/session/${encodeURIComponent(session.id)}`;
        await engine.engine("POST", `${sessionPath}/prompt_async`, {
          model: modelChoice, parts: [{ type: "text", text: "Say hello" }],
        });
        const deadline = Date.now() + 15_000;
        do {
          const messages = await engine.engine("GET", `${sessionPath}/message`);
          for (const message of Array.isArray(messages) ? messages : []) {
            if (!isRecord(message) || !isRecord(message.info) || message.info.role !== "assistant") continue;
            const info = message.info;
            if (isRecord(info.error)) {
              const data = isRecord(info.error.data) ? info.error.data : {};
              return { answered: false, error: typeof data.message === "string" && data.message.includes('"/chat/completions" cannot be parsed as a URL')
                ? '"/chat/completions" cannot be parsed as a URL.' : "The engine returned an unexpected model error." };
            }
            if (Array.isArray(message.parts) && message.parts.some(part => isRecord(part) && part.type === "text" && part.text === answer)) {
              return { answered: true, error: undefined };
            }
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        return { answered: false, error: "The first chat did not receive a reply." };
      },
      async [Symbol.asyncDispose]() { await engine.stop(); await close(mock); await rm(scratch, { recursive: true, force: true }); },
    };
  } catch (error) {
    await managed?.stop(); await close(mock); await rm(scratch, { recursive: true, force: true }); throw error;
  }
}
