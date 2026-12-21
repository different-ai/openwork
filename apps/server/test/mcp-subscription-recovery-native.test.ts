import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import constants from "../../../constants.json" with { type: "json" };
import { createManagedOpencodeV2Server, type ManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { installOpencodeV2Binary } from "../src/opencode-v2-binary.js";

const protocol = "2026-07-28";
const subscriptionId = "io.modelcontextprotocol/subscriptionId";
const serverInfo = { name: "catalog-fixture", version: "1.0.0" };
const rpcRequest = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.object({ notifications: z.object({ toolsListChanged: z.boolean().optional() }).optional() }).optional(),
});
const mcpStatus = z.object({ data: z.array(z.object({ name: z.string(), status: z.object({ status: z.string() }) })) });

type Subscription = { id: string | number; response: ServerResponse };

function notify({ id, response }: Subscription, method: string, params = {}) {
  response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method,
    params: { ...params, _meta: { [subscriptionId]: id } },
  })}\n\n`);
}

function catalogFixture() {
  const active = new Set<Subscription>();
  const methods: string[] = [];
  const listedTools: string[] = [];
  let tool = "ping";
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    try {
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const { id, method, params } = rpcRequest.parse(JSON.parse(body));
      methods.push(method);
      if (method === "subscriptions/listen" && params?.notifications?.toolsListChanged) {
        const subscription = { id, response };
        active.add(subscription);
        response.once("close", () => active.delete(subscription));
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        notify(subscription, "notifications/subscriptions/acknowledged", { notifications: { toolsListChanged: true } });
        return;
      }
      if (method === "tools/list") listedTools.push(tool);
      const result = method === "server/discover"
        ? { supportedVersions: [protocol], capabilities: { tools: { listChanged: true } } }
        : method === "tools/list" ? { tools: [{ name: tool, inputSchema: { type: "object", properties: {} } }] } : undefined;
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id,
        ...(result ? { result: { ...result, resultType: "complete", ttlMs: 0, cacheScope: "private",
          _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } }
          : { error: { code: -32601, message: `Unexpected fixture method: ${method}` } }),
      }));
    } catch {
      response.writeHead(400).end();
    }
  });
  return {
    active,
    methods,
    listedTools,
    async start() {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      return `http://127.0.0.1:${address.port}/mcp/agent`;
    },
    changeTool(name: string, subscription?: Subscription) {
      tool = name;
      if (!subscription) return;
      assert.ok(active.has(subscription), "notification must use a live subscription");
      notify(subscription, "notifications/tools/list_changed");
    },
    async close() {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

async function until<T>(observe: () => T | undefined | Promise<T | undefined>, timeoutMs: number, failure: () => string | Promise<string>): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  do {
    const value = await observe();
    if (value !== undefined) return value;
    await delay(100);
  } while (performance.now() < deadline);
  throw new Error(await failure());
}

test("OpenCode V2 replaces a reset MCP subscription and refreshes the tool catalog without an explicit reconnect", { timeout: 240_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mcp-subscription-recovery-")));
  const directory = join(root, "workspace");
  const home = join(root, "home");
  const fixture = catalogFixture();
  const name = "openwork-cloud";
  let engine: ManagedOpencodeV2Server | undefined;
  try {
    await Promise.all([mkdir(directory), mkdir(home)]);
    const url = await fixture.start();
    const bin = process.env.OPENWORK_TEST_OPENCODE2 ?? await installOpencodeV2Binary(join(root, "sidecars"), constants.opencodeV2Version);
    const native = engine = await createManagedOpencodeV2Server({
      bin, rootDir: join(root, "engine"),
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
    });
    assert.equal((await native.health()).version, constants.opencodeV2Version);
    const status = async () => {
      const result = await native.fetchJson("/api/mcp", { directory, timeoutMs: 5_000 });
      assert.equal(result.status, 200);
      return mcpStatus.parse(result.json).data.find(server => server.name === name)?.status.status;
    };
    const expectToolList = (tool: string) => until(() => fixture.listedTools.find(name => name === tool), 10_000,
      () => `OpenCode did not fetch the catalog containing ${tool}; catalogs served: ${fixture.listedTools.join(", ")}`);

    const registration = await native.fetchJson(`/api/experimental/mcp/${name}`, {
      method: "PUT", directory, body: { config: { type: "remote", protocol: "auto", url, oauth: false } },
    });
    assert.equal(registration.status, 204, JSON.stringify(registration.json));
    const original = await until(() => fixture.active.values().next().value, 10_000,
      () => `Initial subscriptions/listen did not open; fixture methods: ${fixture.methods.join(", ")}`);
    assert.equal(await status(), "connected");
    await expectToolList("ping");
    fixture.changeTool("before_reset", original);
    await expectToolList("before_reset");
    const socket = original.response.socket;
    assert.ok(socket && !socket.destroyed);
    const dropped = once(original.response, "close");
    socket.resetAndDestroy();
    await dropped;
    fixture.changeTool("while_disconnected");

    const replacement = await until(() => [...fixture.active].find(stream => stream !== original), 20_000,
      async () => `No replacement subscriptions/listen after TCP reset; MCP status: ${await status()}; fixture methods: ${fixture.methods.join(", ")}`);
    await expectToolList("while_disconnected");
    fixture.changeTool("after_notification", replacement);
    await expectToolList("after_notification");
    const catalog = await until(async () => {
      const result = await native.fetchJson("/api/rpc/openwork.mcp-readiness/catalog", {
        method: "POST", directory, body: { input: { server: name } }, timeoutMs: 5_000,
      });
      assert.equal(result.status, 200);
      const { tools } = z.object({ output: z.object({ tools: z.array(z.string()) }) }).parse(result.json).output;
      return tools.length === 1 && tools.includes(`${name}_after_notification`) ? tools : undefined;
    }, 10_000, () => "The engine did not publish the replacement tool catalog");
    assert.deepEqual(catalog, [`${name}_after_notification`]);
    assert.equal(fixture.active.size, 1);
    assert.equal(await status(), "connected");
  } finally {
    await engine?.close();
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});
