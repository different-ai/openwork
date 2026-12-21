import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SkipError } from "@openwork/env";
import { bootServer, close, engineBinary, isRecord, listen, readBody, sendJson, sendStream, stopChild } from "./openwork-server-cli.ts";

const provider = "fixture-provider";
const model = "fixture-model";
const answer = "The custom provider answered.";

export async function v2FileProviderReload() {
  const binary = engineBinary();
  if (!binary) throw new SkipError("needs the OpenCode v1 sidecar to compare the two engine lanes");
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "v2-file-provider-")));
  const workspace = join(scratch, "workspace");
  const home = join(scratch, "home");
  const endpointFile = join(workspace, "provider-endpoint");
  const key = randomUUID();
  const requests: { modelMatches: boolean; keyMatches: boolean }[] = [];
  const upstream = createServer(async (request, response) => {
    const route = new URL(request.url ?? "/", "http://fixture.invalid").pathname;
    if (route.endsWith("/api.json")) return sendJson(response, 200, {});
    if (route !== "/v1/chat/completions") return sendJson(response, 404, { error: "not_found" });
    const data: unknown = await readBody(request).then(JSON.parse).catch(() => null);
    requests.push({ modelMatches: isRecord(data) && data.model === model, keyMatches: request.headers.authorization === `Bearer ${key}` });
    const chunk = { id: "fixture-chunk", object: "chat.completion.chunk", created: 1, model };
    sendStream(response, [
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } },
    ]);
  });
  let child: ReturnType<typeof bootServer>["child"] | undefined;
  const dispose = async () => {
    if (child) await stopChild(child);
    if (upstream.listening) await close(upstream);
    await rm(scratch, { recursive: true, force: true });
  };
  try {
    const origin = await listen(upstream);
    await Promise.all([mkdir(workspace), mkdir(home)]);
    if (spawnSync("git", ["init", "-q"], { cwd: workspace }).status !== 0) throw new Error("Could not initialize the provider fixture.");
    await writeFile(endpointFile, "\n");
    await writeFile(join(workspace, "provider-key"), `${key}\n`, { mode: 0o600 });
    await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify({
      provider: { [provider]: {
        name: "Custom provider", npm: "@ai-sdk/openai-compatible",
        options: { baseURL: "{file:./provider-endpoint}", apiKey: "{file:./provider-key}" },
        models: { [model]: { name: "Custom model", limit: { context: 200000, output: 8192 } } },
      } },
    }));
    const token = randomUUID();
    const booted = bootServer({
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
      XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
      TMPDIR: scratch,
      OPENWORK_MANAGE_OPENCODE: "1", OPENWORK_OPENCODE_BIN: binary,
      OPENWORK_OPENCODE2_BIN: process.env.OPENWORK_OPENCODE2_BIN,
      OPENWORK_ENGINE_V2_PREVIEW: "1", OPENWORK_DISABLE_FREE_INFERENCE: "1",
      OPENCODE_MODELS_URL: origin,
    }, token, workspace, () => undefined, { configPath: join(scratch, "server.json") });
    child = booted.child;
    const base = await booted.listening.catch(() => { throw new Error("The isolated OpenWork server did not start."); });

    async function request(method: string, path: string, body?: unknown): Promise<unknown> {
      const response = await fetch(`${base}${path}`, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`The fixture's ${method} request returned HTTP ${response.status}.`);
      }
      return response.status === 204 ? null : response.json();
    }
    const workspaces = await request("GET", "/workspaces");
    const row = isRecord(workspaces) && Array.isArray(workspaces.items) ? workspaces.items[0] : null;
    if (!isRecord(row) || typeof row.id !== "string") throw new Error("No fixture workspace was registered.");
    const mount = `/workspace/${encodeURIComponent(row.id)}`;
    const api = `${mount}/opencode2/api`;
    await request("GET", `${mount}/config`);
    const readyBy = Date.now() + 60_000;
    while (true) {
      const status = await request("GET", "/experimental/engine-v2-preview/status");
      if (isRecord(status) && status.running === true && status.chatRouting === true && typeof status.lastMirroredAt === "string") break;
      if (Date.now() >= readyBy) throw new Error("The isolated server did not finish starting OpenCode v2.");
      await delay(200);
    }
    const session = await request("POST", `${api}/session`, { title: "Custom provider chat", model: { providerID: provider, id: model } });
    if (!isRecord(session) || !isRecord(session.data) || typeof session.data.id !== "string") throw new Error("The fixture chat was not created.");
    const encodedSessionId = encodeURIComponent(session.data.id);
    const sessionPath = `${api}/session/${encodedSessionId}`;
    return {
      async modelIsListed() {
        const limit = Date.now() + 10_000;
        do {
          const catalog = await request("GET", `${api}/model`);
          if (isRecord(catalog) && Array.isArray(catalog.data) && catalog.data.some(item => isRecord(item) && item.id === model && item.providerID === provider)) return true;
          await delay(200);
        } while (Date.now() < limit);
        return false;
      },
      requestCount: () => requests.length,
      saveEndpoint: () => writeFile(endpointFile, `${origin}/v1\n`),
      async reload() {
        const receipt = await request("POST", `${mount}/engine/reload`);
        return isRecord(receipt) && receipt.ok === true;
      },
      async chat() {
        await request("POST", `${sessionPath}/prompt`, { text: "Say hello." });
        await request("POST", `${api}/experimental/session/${encodedSessionId}/wait`);
        const context = JSON.stringify(await request("GET", `${sessionPath}/context`));
        return {
          answered: context.includes(answer),
          missingEndpoint: context.includes("requires an endpoint baseURL"),
          sentOnce: requests.length === 1 && requests[0]?.modelMatches === true && requests[0]?.keyMatches === true,
        };
      },
      [Symbol.asyncDispose]: dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
