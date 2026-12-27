import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { createExtensionBindings } from "@openwork/types/extension-points";
import { z } from "zod";

const listPath = "/experimental/extensions/actions";
const callPath = "/experimental/extensions/call";
const maxBytes = 64 * 1024;

export type ExtensionActionMcpOptions = {
  request: (
    path: typeof listPath | typeof callPath,
    init: { method: "GET" | "POST"; signal: AbortSignal; body?: string },
  ) => Promise<unknown>;
  actions: readonly { extensionId: string; action: string; argumentKeys?: readonly string[] }[];
};

const tools: Tool[] = [
  {
    name: "openwork_extension_actions",
    description: "List available extension actions and their input schemas.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "openwork_extension_call",
    description: "Run one listed extension action. Use its allowed argument keys. Do not retry an unconfirmed call automatically.",
    inputSchema: {
      type: "object",
      properties: {
        extensionId: { type: "string", minLength: 1 },
        action: { type: "string", minLength: 1 },
        args: { type: "object" },
      },
      required: ["extensionId", "action"],
      additionalProperties: false,
    },
  },
];

const identifier = z.string().min(1).max(512).refine(value => value.trim() === value);
const reserved = /approv(?:al|e)|^(?:__proto__|prototype|constructor|context|actor|authorization|headers)$/i;
const argumentKeys = z.array(identifier.refine(key => !reserved.test(key))).default([]);
const catalog = z.object({
  ok: z.literal(true),
  schemaVersion: z.literal(1),
  actions: z.array(z.object({
    extensionId: identifier, action: identifier, title: z.string(), description: z.string(),
    inputSchema: z.looseObject({ type: z.literal("object") }),
  })),
});
const call = z.strictObject({
  extensionId: identifier, action: identifier, args: z.record(z.string(), z.unknown()).default({}),
});
const success = z.record(z.string(), z.unknown()).refine(value =>
  value.ok === true && (value.isError === undefined || value.isError === false));

function safeArgument(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => safeArgument(item, depth + 1));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.entries(value).every(([key, item]) => !reserved.test(key) && safeArgument(item, depth + 1));
}

function error(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function tooLarge(text: string) {
  return text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes;
}

function result(value: unknown): CallToolResult {
  const text = JSON.stringify(value);
  if (tooLarge(text)) return error("Extension response exceeds 64 KiB. Check the outcome before retrying.");
  return { content: [{ type: "text", text }] };
}

export function registerExtensionActionMcp(server: Server, { request, actions }: ExtensionActionMcpOptions): void {
  const key = (extensionId: string, action: string) => JSON.stringify([extensionId, action]);
  const allowed = createExtensionBindings<ReadonlySet<string>>(
    { id: "mcp.extensionAction", version: 1, kind: "action" },
    actions.map(item => ({
      version: 1,
      key: key(identifier.parse(item.extensionId), identifier.parse(item.action)),
      value: new Set(argumentKeys.parse(item.argumentKeys)),
    })),
  );

  server.assertCanSetRequestHandler("tools/list");
  server.assertCanSetRequestHandler("tools/call");
  server.registerCapabilities({ tools: {} });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const input = params.arguments ?? {};
    try {
      signal.throwIfAborted();
      if (params.name === "openwork_extension_actions") {
        if (Object.keys(input).length) return error("Discovery takes no arguments.");
        const response = await request(listPath, { method: "GET", signal });
        signal.throwIfAborted();
        const parsed = catalog.safeParse(response);
        if (!parsed.success) return error("Extension catalog unavailable.");
        const actions = parsed.data.actions.flatMap(item => {
          const keys = allowed.get(key(item.extensionId, item.action));
          return keys ? [{ ...item, argumentKeys: [...keys] }] : [];
        });
        return result({ ok: true, schemaVersion: 1, actions });
      }
      if (params.name !== "openwork_extension_call") return error("Unknown extension tool.");
      const parsed = call.safeParse(input);
      if (!parsed.success) return error("Expected extensionId, action and optional object args.");
      const { extensionId, action, args } = parsed.data;
      const keys = allowed.get(key(extensionId, action));
      if (!keys || Object.keys(args).some(field => !keys.has(field)) || !safeArgument(args)) {
        return error("Extension action or arguments not allowed.");
      }
      const body = JSON.stringify({ extensionId, action, args });
      if (tooLarge(body)) return error("Extension request exceeds 64 KiB.");
      const response = await request(callPath, { method: "POST", body, signal });
      signal.throwIfAborted();
      const reply = success.safeParse(response);
      if (!reply.success) return error("Extension call denied or unsuccessful.");
      delete reply.data.context;
      return result(reply.data);
    } catch {
      return error("Extension request failed. Check the outcome before retrying.");
    }
  });
}
