import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

test("a client token cannot reach the Slack upload action without the chat approval", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "slack-upload-guard-")));
  await writeFile(join(root, "chart.png"), "not sent");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test-client", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/experimental/extensions/call`, {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        extensionId: "openwork-cloud-uploads", action: "slack_upload_files",
        args: { channelId: "C0TESTCHAN1", paths: ["chart.png"] }, context: { directory: root },
      }),
    });
    const text = await response.text();
    assert.equal(response.status, 403, text);
    assert.equal(JSON.parse(text).code, "file_send_approval_required");
    assert.match(text, /Nothing was uploaded to Slack/);
    assert.equal(await readFile(join(root, "chart.png"), "utf8"), "not sent");
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
});
