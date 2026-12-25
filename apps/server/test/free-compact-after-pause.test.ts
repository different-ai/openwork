import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DESKTOP_FREE_MODEL_ID, DESKTOP_FREE_PROVIDER_ID, DESKTOP_FREE_STATUS_PATH } from "@openwork/free-auto";
import { ACTIVATION_IDLE_MS } from "../src/free-auto/activation.js";
import { isRecord } from "../src/free-auto/http.js";
import { AnonymousInferenceService } from "../src/free-auto/service.js";
import { readGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import type { ServerConfig } from "../src/types.js";

const sessionID = "ses_fixture";

test("a chat on the free model can be compacted after a pause", async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-free-compact-"));
  const relay = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url === DESKTOP_FREE_STATUS_PATH
      ? { state: "ready", allowance: { limitUsd: 1, usedUsd: 0, remainingUsd: 1, resetsAt: "2030-01-01T00:00:00Z" } }
      : { choices: [] }));
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const address = relay.address();
  assert.ok(address && typeof address === "object");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated",
    logFormat: "json", logRequests: false,
  };
  let now = Date.now();
  const service = new AnonymousInferenceService(config, { log: () => undefined },
    { NODE_ENV: "test", OPENWORK_FREE_INFERENCE_ORIGIN: `http://127.0.0.1:${address.port}` }, () => now);
  try {
    await service.initialize(1);
    const provider = (await readGlobalRuntimeOpencodeConfig(config)).provider?.[DESKTOP_FREE_PROVIDER_ID];
    assert.ok(isRecord(provider) && isRecord(provider.options));
    const key = provider.options.apiKey;
    const send = async (action: string, body: object) => {
      const path = `/opencode2/api/session/${sessionID}/${action}`;
      await service.assertTaskAccess(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), path);
    };
    const ask = async () => {
      const response = await service.handle(new Request("http://127.0.0.1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "x-openwork-session-id": sessionID },
        body: JSON.stringify({ model: DESKTOP_FREE_MODEL_ID, messages: [] }),
      }), "chat/completions");
      await response.text();
      return response.status;
    };
    await send("model", { model: { providerID: DESKTOP_FREE_PROVIDER_ID, id: DESKTOP_FREE_MODEL_ID } });
    await send("prompt", {});
    assert.equal(await ask(), 200);
    now += ACTIVATION_IDLE_MS;
    assert.equal(await ask(), 403);
    await send("compact", {});
    assert.equal(await ask(), 200);
  } finally {
    service.stop();
    relay.close();
    await rm(root, { recursive: true, force: true });
  }
});
