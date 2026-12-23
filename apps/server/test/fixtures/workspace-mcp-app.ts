import { z } from "zod";

const rpcRequest = z.object({ method: z.string(), id: z.union([z.number(), z.string()]).optional(), params: z.object({ name: z.string().optional() }).optional() });
export const RESOURCE_URI = "ui://board/app.html";
const readOnly = { readOnlyHint: true, destructiveHint: false };

export function startAppServer(
  kind: "workspace" | "cloud" = "workspace",
  intercept?: (request: z.infer<typeof rpcRequest>) => Promise<Response | undefined> | Response | undefined,
) {
  const methods: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/redirect") return Response.redirect(new URL("/mcp", request.url), 307);
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
      const body = rpcRequest.parse(await request.json());
      methods.push(body.method);
      const intercepted = await intercept?.(body);
      if (intercepted) return intercepted;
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
            ...(kind === "cloud" ? ["create_app", "update_app", "connection_status"].map(name => ({ name, inputSchema: { type: "object" } })) : []),
          ] });
        case "resources/read":
          return reply({ contents: [{ uri: RESOURCE_URI, mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>Board</p>" }] });
        case "tools/call":
          if (body.params?.name === "update_app") return reply({ isError: true, content: [{ type: "text", text: "Revision unavailable" }] });
          if (body.params?.name === "create_app") return reply({ content: [], structuredContent: { launch: { toolName: "open_app", resourceUri: RESOURCE_URI } } });
          if (body.params?.name === "connection_status") return reply({ content: [], structuredContent: { connectionId: "fixture", state: "needs_connection" } });
          return reply({ content: [{ type: "text", text: "3 items" }], structuredContent: { count: 3 } });
        default:
          return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      }
    },
  });
  return { methods, url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}
