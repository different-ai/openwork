import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema, CancelledNotificationSchema, ErrorCode, ListToolsRequestSchema, McpError, ToolSchema,
  type RequestId, type Tool,
} from "@modelcontextprotocol/sdk/types.js";

type Principal = { org: string; actor: string; member: string; app: string; kind: "agent" };
type Grant = { source: string; export: string; action: string };
type Client = {
  discover(signal?: AbortSignal): Promise<unknown>;
  call(action: string, input: Record<string, unknown>, options: { request: string; signal: AbortSignal }): Promise<unknown>;
};
type Installation = { client: Client; identity: Principal; grants: readonly Grant[] };

const requestBytes = 1_048_576;
const resultBytes = 262_144;
const unavailable = () => new McpError(ErrorCode.InternalError, "The approved module tool is unavailable. Check your grants and try again.");

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function modelName(grant: Grant) {
  const name = grant.source.replaceAll("-", "_") + "_" + grant.export;
  if (name.length <= 44) return name;
  return name.slice(0, 31) + "_" + createHash("sha256").update(name).digest("hex").slice(0, 12);
}

function approved(grants: readonly Grant[]) {
  const names = new Set<string>();
  const actions = new Map<string, Grant>();
  if (!grants.length || grants.length > 512) throw unavailable();
  for (const grant of grants) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(grant.source) || !/^[a-z][A-Za-z0-9]{0,63}$/.test(grant.export)
      || !grant.action.startsWith("rpc-" + grant.source + ".") || !/^rpc-[a-z0-9-]+\.[a-z][a-z0-9-]*@[1-9]\d{0,3}$/.test(grant.action)
      || grant.action.length > 112 || actions.has(grant.action) || names.has(modelName(grant))) throw unavailable();
    names.add(modelName(grant));
    actions.set(grant.action, { ...grant });
  }
  return actions;
}

function catalogFor({ client, identity, grants }: Installation) {
  const { org, app, actor, member, kind } = identity;
  const actions = approved(grants);
  if (kind !== "agent" || actor === member || ![org, app, actor, member].every(value =>
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/.test(value))) throw unavailable();
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const catalog = await client.discover(signal);
    signal.throwIfAborted();
    if (!record(catalog) || !record(catalog.identity) || !Array.isArray(catalog.operations)
      || catalog.identity.kind !== kind || catalog.identity.org !== org || catalog.identity.app !== app
      || catalog.identity.actor !== actor || catalog.identity.member !== member
      || (catalog.expires !== undefined && (typeof catalog.expires !== "number" || catalog.expires <= Date.now()))) throw unavailable();
    const tools = new Map<string, { action: string; tool: Tool }>();
    const seen = new Set<string>();
    for (const op of catalog.operations) {
      if (!record(op) || typeof op.action !== "string" || seen.has(op.action)) throw unavailable();
      seen.add(op.action);
      const grant = actions.get(op.action);
      if (!grant || op.tool !== true || grant.source !== op.source || grant.export !== op.export) continue;
      if (op.visibility !== "external" || op.permission !== grant.action || typeof op.title !== "string" || !op.title.trim()
        || !record(op.schema) || op.schema.additionalProperties !== false) throw unavailable();
      const name = modelName(grant);
      const description = op.toolDescription ?? op.title + " (" + grant.source + ").";
      if (typeof description !== "string" || !description.trim() || description.length > 1024) throw unavailable();
      const tool = ToolSchema.parse({
        name, title: op.title, description,
        inputSchema: op.schema, annotations: { readOnlyHint: true },
      });
      tools.set(name, { action: grant.action, tool });
    }
    return tools;
  };
}

export async function serveModuleTools(options: Installation) {
  const { client } = options;
  const catalog = catalogFor(options);
  const token = randomBytes(32).toString("base64url");
  const auth = Buffer.from("Bearer " + token);
  const lifetime = new AbortController();
  const pending = new Map<RequestId, AbortController>();

  async function invoke<T>(id: RequestId, signal: AbortSignal, operation: (active: AbortSignal) => Promise<T>) {
    if (pending.has(id) || pending.size >= 32) throw unavailable();
    const cancel = new AbortController();
    pending.set(id, cancel);
    const active = AbortSignal.any([signal, cancel.signal, lifetime.signal, AbortSignal.timeout(30_000)]);
    try {
      active.throwIfAborted();
      const result = await operation(active);
      active.throwIfAborted();
      return result;
    } catch {
      throw unavailable();
    } finally {
      pending.delete(id);
    }
  }

  const listener = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const reject = (status: number) => res.writeHead(status, { Connection: "close" }).end();
    if (req.url !== "/mcp") return reject(404);
    if (req.headers.host !== host || req.headers.origin !== undefined || req.headersDistinct.host?.length !== 1) return reject(403);
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (req.headersDistinct.authorization?.length !== 1 || supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) return reject(401);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return reject(405);
    }

    const disconnected = new AbortController();
    res.once("close", () => disconnected.abort());
    const server = new Server({ name: "openwork-modules", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setNotificationHandler(CancelledNotificationSchema, message => {
      const id = message.params.requestId;
      if (id !== undefined) pending.get(id)?.abort();
    });
    server.setRequestHandler(ListToolsRequestSchema, (_, extra) =>
      invoke(extra.requestId, AbortSignal.any([extra.signal, disconnected.signal]), async signal => ({
        tools: Array.from((await catalog(signal)).values(), row => row.tool),
      })));
    server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
      invoke(extra.requestId, AbortSignal.any([extra.signal, disconnected.signal]), async signal => {
        const tool = (await catalog(signal)).get(request.params.name);
        if (!tool || request.params.task) throw unavailable();
        const result = await client.call(tool.action, request.params.arguments ?? {}, { request: randomUUID(), signal });
        const text = JSON.stringify(result);
        if (!text || Buffer.byteLength(text) > resultBytes || text.includes(token)) throw unavailable();
        return { content: [{ type: "text" as const, text }] };
      }));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: requestBytes,
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (res.headersSent) res.destroy();
      else reject(500);
    } finally {
      await server.close();
    }
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") {
    listener.close();
    throw unavailable();
  }
  const host = "127.0.0.1:" + address.port;
  let closing: Promise<void> | undefined;
  return {
    origin: "http://" + host, token,
    close() {
      return closing ??= new Promise<void>((resolve, reject) => {
        lifetime.abort();
        listener.close(error => error ? reject(error) : resolve());
        listener.closeAllConnections();
      });
    },
  };
}
