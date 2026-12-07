import { z } from "zod";

const rpcRequest = z.object({ method: z.string(), id: z.union([z.number(), z.string()]).optional() });
export const RESOURCE_URI = "ui://board/app.html";
const readOnly = { readOnlyHint: true, destructiveHint: false };

export function startAppServer() {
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
          return reply({ tools: [
            { name: "open_app", inputSchema: { type: "object" }, annotations: readOnly, _meta: { ui: { resourceUri: RESOURCE_URI, visibility: ["model", "app"] } } },
            { name: "list_items", inputSchema: { type: "object" }, annotations: readOnly, _meta: { ui: { visibility: ["model", "app"] } } },
          ] });
        case "resources/read":
          return reply({ contents: [{ uri: RESOURCE_URI, mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>Board</p>" }] });
        case "tools/call":
          return reply({ content: [{ type: "text", text: "3 items" }], structuredContent: { count: 3 } });
        default:
          return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      }
    },
  });
  return { methods, url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}
