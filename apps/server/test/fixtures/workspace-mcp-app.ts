import { mcpAppResourceUri, mcpAppServerPath } from "@openwork/types/mcp-app";
import { z } from "zod";

const rpcRequest = z.object({
  method: z.string(),
  id: z.union([z.number(), z.string()]).optional(),
  params: z.object({ name: z.string().optional() }).optional(),
});
export const RESOURCE_URI = "ui://board/app.html";
const readOnly = { readOnlyHint: true, destructiveHint: false };

export function artifactResult(tool: "create_app" | "execute_capability") {
  const suffix = tool === "create_app" ? "1" : "2";
  const appId = `cob_${"0".repeat(25)}${suffix}`;
  const revisionId = `cov_${"0".repeat(25)}${suffix}`;
  const resourceUri = mcpAppResourceUri(appId, revisionId);
  const app = {
    appId, revisionId, resourceUri, serverPath: mcpAppServerPath(appId),
    pluginId: `plg_${"0".repeat(26)}`, title: "Board", description: null,
    textFallback: "Board ready", toolName: "open_app", tools: [],
  };
  const launch = { connectionId: appId, toolName: app.toolName, resourceUri, arguments: { input: {} } };
  return { app, input: {}, mcpUrl: `https://example.test${app.serverPath}`, launch };
}

export function startAppServer(kind: "workspace" | "cloud" = "workspace") {
  const methods: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/redirect") return Response.redirect(new URL("/mcp", request.url), 307);
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
      const body = rpcRequest.parse(await request.json());
      methods.push(body.method);
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      switch (body.method) {
        case "initialize":
          return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "board", version: "1.0.0" } });
        case "notifications/initialized":
          return new Response(null, { status: 202 });
        case "tools/list":
          if (kind === "cloud") return reply({ tools: [
            { name: "create_app", inputSchema: { type: "object", properties: { title: { type: "string" } } } },
            { name: "execute_capability", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
          ] });
          return reply({ tools: [
            { name: "open_app", inputSchema: { type: "object" }, annotations: readOnly, _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["model", "app"] } } },
            { name: "list_items", inputSchema: { type: "object" }, annotations: readOnly, _meta: { ui: { visibility: ["model", "app"] } } },
          ] });
        case "resources/read":
          return reply({ contents: [{ uri: RESOURCE_URI, mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>Board</p>" }] });
        case "tools/call":
          if (kind === "cloud" && (body.params?.name === "create_app" || body.params?.name === "execute_capability")) {
            const result = artifactResult(body.params.name);
            return reply({ content: [{ type: "text", text: result.app.textFallback }], structuredContent: result, _meta: { "openwork/mcpApp": result.launch } });
          }
          return reply({ content: [{ type: "text", text: "3 items" }], structuredContent: { count: 3 } });
        default:
          return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      }
    },
  });
  return { methods, url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}
