import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import constants from "../../../constants.json" with { type: "json" };
import { createAutomationEngines } from "../src/automation-engines.js";
import { createManagedOpencodeV2Server, installOpencodeV2Binary, type ManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";

test("two Cloud runs use independent Connect catalogs despite a rejected interactive credential", { timeout: 180_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "automation-engines-")));
  const directory = join(root, "workspace");
  const home = join(root, "home");
  const rejected = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    const auth = request.headers.authorization;
    const name = auth === "Bearer first" ? "alpha" : auth === "Bearer second" ? "beta" : null;
    if (!name) {
      if (auth === "Bearer stale") rejected.resolve();
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "POST") return response.writeHead(405).end();
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const { id, method } = JSON.parse(raw);
    const result = method === "server/discover"
      ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }
      : { tools: [{ name, inputSchema: { type: "object", properties: {} } }] };
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      jsonrpc: "2.0", id, result: { ...result, resultType: "complete", ttlMs: 0, cacheScope: "private",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } } },
    }));
  });
  const runs = createAutomationEngines();
  let engine: ManagedOpencodeV2Server | undefined;
  try {
    await Promise.all([mkdir(directory), mkdir(home)]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/mcp/agent`;
    const bin = process.env.OPENWORK_TEST_OPENCODE2 ?? await installOpencodeV2Binary(join(root, "bin"), constants.opencodeV2Version);
    const parent = engine = await createManagedOpencodeV2Server({
      bin, rootDir: join(root, "engine"),
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
    });
    await parent.injectProvider({ id: "fixture", name: "Fixture", apiKey: "fixture", baseUrl: `http://127.0.0.1:${address.port}/v1`,
      models: [{ id: "selected", name: "Selected", config: { limit: { context: 128000, output: 4096 }, tool_call: true } }] });
    const remote = (token: string) => ({ type: "remote", protocol: "auto", url, oauth: false, headers: { Authorization: `Bearer ${token}` } });
    const saved = await parent.fetchJson("/api/experimental/mcp/openwork-cloud", { method: "PUT", directory, body: { config: remote("stale") } });
    assert.equal(saved.status, 204, JSON.stringify(saved.json));
    await Promise.race([rejected.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("No interactive probe")), 10_000).unref())]);
    const catalog = async (target: ManagedOpencodeV2Server) => {
      const result = await target.fetchJson("/api/rpc/openwork.mcp-readiness/catalog", {
        directory, method: "POST", body: { input: { server: "openwork-cloud" } },
      });
      return z.object({ output: z.object({ tools: z.array(z.string()) }) }).parse(result.json).output.tools;
    };
    const open = async (token: string, previous?: string) => {
      const lease = randomUUID();
      await runs.acquire(parent, directory, { lease, previous, expiresAt: Date.now() + 60_000, token, url,
        provider: "fixture", model: "selected" }, remote(token), new AbortController().signal);
      return lease;
    };
    const [first, second] = await Promise.all([open("first"), open("second")]);
    assert.deepEqual(await catalog(runs.connection(first, directory)), ["openwork-cloud_alpha"]);
    assert.deepEqual(await catalog(runs.connection(second, directory)), ["openwork-cloud_beta"]);
    assert.deepEqual(await catalog(parent), []);
    assert.throws(() => runs.connection(first, home));
    const renewed = await open("second", first);
    await runs.release(first, directory);
    assert.throws(() => runs.connection(first, directory));
    assert.deepEqual(await catalog(runs.connection(renewed, directory)), ["openwork-cloud_beta"]);
    await runs.release(second, directory);
    assert.throws(() => runs.connection(second, directory));
    await assert.rejects(open("stale"));
  } finally {
    await runs.stop();
    await engine?.close();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
