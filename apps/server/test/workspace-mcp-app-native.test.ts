import { z } from "zod";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createManagedOpencodeV2Server, type ManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import constants from "../../../constants.json" with { type: "json" };
import { mapRuntimeMcpToV2 } from "../src/engine-v2-preview.js";
import { installOpencodeV2Binary } from "../src/opencode-v2-binary.js";
import { artifactResult, boardCall, boardContent, boardLaunch, RESOURCE_URI, startAppServer } from "./fixtures/workspace-mcp-app.js";

const chatRequest = z.object({
  model: z.string(), messages: z.array(z.object({ role: z.string() })),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
});
const messagePage = z.object({ data: z.array(z.object({
  finish: z.string().optional(),
  content: z.array(z.object({ id: z.string().optional(), name: z.string().optional(), state: z.object({
    status: z.string(),
    content: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }).optional() })).optional(),
})) });

test("native workspace and Cloud calls keep their own Apps and results and report workspace tool readiness", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-mcp-app-"));
  const previousPlugins = process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
  const directory = join(root, "workspace");
  const app = startAppServer();
  const cloud = startAppServer("cloud");
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const body = chatRequest.parse(await request.json());
    const first = body.tools?.some(tool => tool.function.name === "execute") && !body.messages.some(message => message.role === "tool");
    const code = 'await tools.board.list_items({}); return await tools.board.open_app({});';
    const delta = first ? { role: "assistant", tool_calls: [
      { index: 0, id: "call_board", type: "function", function: { name: "execute", arguments: JSON.stringify({ code }) } },
      { index: 1, id: "call_plain", type: "function", function: { name: "execute", arguments: JSON.stringify({ code: "return await tools.board.list_items({});" }) } },
      { index: 2, id: "call_direct", type: "function", function: { name: "direct_board_open_app", arguments: "{}" } },
      { index: 3, id: "call_cloud", type: "function", function: { name: "execute", arguments: JSON.stringify({
        code: 'const cloud = tools["openwork-cloud"]; await cloud.open_app({}); await cloud.create_app({}); await cloud.connection_status({}); await cloud.execute_capability({}); try { await cloud.update_app({}); } catch {} return "done";',
      }) } },
      { index: 4, id: "call_failing", type: "function", function: { name: "execute", arguments: JSON.stringify({
        code: 'await tools.board.list_items({}); throw new Error("Script stopped");',
      }) } },
      { index: 5, id: "call_connector", type: "function", function: { name: "execute", arguments: JSON.stringify({
        code: `const cloud = tools["openwork-cloud"];
          const data = await cloud.execute_capability(${JSON.stringify(boardCall)});
          const text = await cloud.execute_capability({name: "${boardCall.name}"});
          return data.count + text.count;`,
      }) } },
    ] } : { role: "assistant", content: "Board ready" };
    const frame = (value: unknown, finish: string | null) => 'data: ' + JSON.stringify({ id: "fixture", object: "chat.completion.chunk",
      created: 1, model: body.model, choices: [{ index: 0, delta: value, finish_reason: finish }] }) + "\n\n";
    return new Response(frame(delta, null) + frame({}, first ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  let engine: ManagedOpencodeV2Server | undefined;
  try {
    const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? await installOpencodeV2Binary(join(root, "sidecars"), constants.opencodeV2Version);
    if (!previousPlugins) {
      const plugins = join(root, "plugins");
      const bundle = await Bun.build({ entrypoints: ["openwork-mcp-results-v2", "openwork-mcp-readiness-v2", "openwork-gateway-quota-v2",
        "openwork-provider-filters-v2", "openwork-provider-keys-v2", "openwork-visible-reasoning-v2", "openwork-auto-route-v2", "openwork-private-values-v2"]
        .map(name => fileURLToPath(new URL(`../src/opencode-plugins/${name}.ts`, import.meta.url))), outdir: plugins, target: "node" });
      expect(bundle.success, String(bundle.logs)).toBe(true);
      process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = plugins;
    }
    await mkdir(directory);
    await writeFile(join(directory, "opencode.json"), JSON.stringify({ mcp: { "openwork-cloud": mapRuntimeMcpToV2({ type: "remote", url: cloud.url }, "openwork-cloud"), board: { type: "remote", url: app.url }, direct_board: { type: "remote", url: app.url, codemode: false } } }));
    const home = join(root, "home");
    await mkdir(home);
    engine = await createManagedOpencodeV2Server({ bin: binary, rootDir: join(root, "engine"),
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"),
        XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" } });
    expect((await engine.health()).version).toBe(constants.opencodeV2Version);
    await engine.injectProvider({ id: "local_fixture", name: "Local fixture", apiKey: "fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`,
      models: [{ id: "fixture", name: "Fixture", config: { limit: { context: 128000, output: 4096 }, tool_call: true } }] });
    const created = await engine.fetchJson("/api/session", { directory, method: "POST", body: { title: "Workspace App",
      location: { directory }, model: { providerID: "local_fixture", id: "fixture" }, permissions: [{ action: "*", resource: "*", effect: "allow" }] } });
    expect(created.status).toBe(200);
    const { data: { id } } = z.object({ data: z.object({ id: z.string() }) }).parse(created.json);
    const prompted = await engine.fetchJson(`/api/session/${id}/prompt`, { directory, method: "POST", body: { text: "Open the board" } });
    expect(prompted.status).toBe(200);
    let messages: z.infer<typeof messagePage>["data"] = [];
    for (let attempt = 0; attempt < 200; attempt++) {
      messages = messagePage.parse((await engine.fetchJson(`/api/session/${id}/message`, { directory })).json).data;
      if (messages.some(message => message.finish === "stop")) break;
      await delay(50);
    }
    expect(messages.some(message => message.finish === "stop")).toBe(true);
    const parts = messages.find(message => message.content?.some(part => part.id === "call_board"))?.content ?? [];
    const result = { content: [{ type: "text", text: "3 items" }], structuredContent: { count: 3 }, _meta: { ui: { resourceUri: RESOURCE_URI } } };
    const plain = parts.find(part => part.id === "call_plain");
    expect(plain).toMatchObject({ name: "execute", state: { status: "completed" } });
    expect(plain?.state?.metadata?.openworkMcpResults).toBeUndefined();
    expect(parts.find(part => part.id === "call_board")?.state?.metadata?.openworkMcpResults)
      .toEqual([{ tool: "board_open_app", status: "completed", input: {}, output: result }]);
    expect(parts.find(part => part.name === "direct_board_open_app")?.state?.metadata?.openworkMcpResult).toEqual(result);
    const cloudRun = parts.find(part => part.id === "call_cloud")?.state?.metadata;
    expect(cloud.methods.filter(method => method === "tools/call")).toHaveLength(7);
    const step = parts.find(part => part.id === "call_connector")?.state;
    expect(step?.content).toEqual([{ type: "text", text: "5" }]);
    const connector = step?.metadata;
    expect(connector?.openworkMcpResults).toEqual([{
      tool: "openwork-cloud_execute_capability", status: "completed", input: boardCall,
      output: { content: boardContent, structuredContent: { count: 3 }, _meta: { "openwork/mcpApp": boardLaunch } },
    }, {
      tool: "openwork-cloud_execute_capability", status: "completed", input: { name: boardCall.name },
      output: { content: [{ type: "text", text: '{"count":2}' }], _meta: { "openwork/mcpApp": { ...boardLaunch, arguments: {} } } },
    }]);
    expect(connector?.openworkToolDetails).toMatchObject([
      { status: "completed", output: { count: 3 } },
      { status: "completed", output: { count: 2 } },
    ]);
    expect(cloudRun?.openworkMcpResults).toEqual([
      { tool: "openwork-cloud_open_app", status: "completed", input: {}, output: result },
      { tool: "openwork-cloud_create_app", status: "completed", input: {}, output: { launch: { toolName: "open_app", resourceUri: RESOURCE_URI } } },
      { tool: "openwork-cloud_connection_status", status: "completed", input: {}, output: { connectionId: "fixture", state: "needs_connection" } },
      { tool: "openwork-cloud_execute_capability", status: "completed", input: {}, output: artifactResult("execute_capability") },
      { tool: "openwork-cloud_update_app", status: "error", input: {}, error: expect.stringContaining("Revision unavailable") },
    ]);
    expect(parts.find(part => part.id === "call_board")?.state?.metadata?.openworkToolDetails).toMatchObject([
      { invocationId: "call_board:0", tool: "board_list_items", status: "completed", input: {}, output: { count: 3 } },
      { invocationId: "call_board:1", tool: "board_open_app", status: "completed", input: {}, output: { count: 3 } },
    ]);
    expect(parts.find(part => part.id === "call_failing")?.state).toMatchObject({ status: "completed", metadata: { error: true, openworkToolDetails: [
      { invocationId: "call_failing:0", tool: "board_list_items", status: "completed", output: { count: 3 } },
    ] } });
    expect(app.methods.filter(method => method === "tools/call")).toHaveLength(5);
    const server = "registered_board";
    const endpoint = `/api/experimental/mcp/${server}`;
    const active = engine;
    const bindings = (method: "catalog" | "waitForTools") => active.fetchJson(`/api/rpc/openwork.mcp-readiness/${method}`, {
      method: "POST", directory, body: { input: { server } },
    });
    expect((await engine.fetchJson(endpoint, { method: "PUT", directory, body: { config: { type: "remote", url: app.url } } })).status).toBe(204);
    expect(await bindings("waitForTools")).toMatchObject({ status: 200, json: { output: { ready: true } } });
    expect(await bindings("catalog")).toMatchObject({ status: 200, json: { output: { tools: ["registered_board_list_items", "registered_board_open_app"] } } });
    expect((await engine.fetchJson(endpoint, { method: "DELETE", directory })).status).toBe(204);
    expect(await bindings("waitForTools")).toMatchObject({ status: 200, json: { output: { ready: true } } });
    expect(await bindings("catalog")).toMatchObject({ status: 200, json: { output: { tools: [] } } });
  } finally {
    await engine?.close();
    if (previousPlugins === undefined) delete process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR; else process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = previousPlugins;
    cloud.stop();
    app.stop();
    model.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
