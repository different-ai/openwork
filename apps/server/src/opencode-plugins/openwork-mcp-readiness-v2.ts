import { Context, Effect, Option, Schema, Scope } from "effect";
import { MCP_READINESS_RPC_ID, waitForMcpBindings, mcpNamespace, mcpToolId, type McpPublishedTool } from "../opencode-v2-mcp-readiness.js";

type Registration = { readonly dispose: Effect.Effect<void> };
type CatalogTool = { readonly server: string; readonly name: string; readonly _meta?: Record<string, unknown> };
type NativeMcpCatalog = {
  readonly tools: () => Effect.Effect<readonly CatalogTool[]>;
  readonly servers: () => Effect.Effect<readonly { readonly name: string; readonly status: { readonly status: string } }[]>;
};
class NativeMcp extends Context.Service<NativeMcp, NativeMcpCatalog>()("@opencode/MCP") {}
class NativeMcpTool extends Context.Service<NativeMcpTool, { readonly flush: Effect.Effect<void> }>()("@opencode/McpTool") {}

const codeModeParent = Context.Reference<string | undefined>("@opencode/CodeModeTool/Parent", { defaultValue: () => undefined });

const serverSchema = { type: "string", minLength: 1 };
const toolsSchema = { type: "array", maxItems: 4096, items: { type: "string", minLength: 1 } };
const definition = {
  id: MCP_READINESS_RPC_ID,
  methods: {
    catalog: {
      input: { type: "object", properties: { server: serverSchema }, required: ["server"], additionalProperties: false },
      output: { type: "object", properties: { tools: toolsSchema }, required: ["tools"], additionalProperties: false },
    },
    waitForTools: {
      input: { type: "object", properties: { server: serverSchema }, required: ["server"], additionalProperties: false },
      output: { type: "object", properties: { ready: { const: true } }, required: ["ready"], additionalProperties: false },
    },
  },
  events: {},
};
type NativeToolResult = { output?: unknown; content?: unknown; metadata?: Record<string, unknown> };
type ToolEditor = {
  list(): readonly (McpPublishedTool & { name: string })[];
  update(id: string, edit: (tool: { execute: (input: unknown, call: unknown) => Effect.Effect<NativeToolResult, Error> }) => void): void;
};
type PluginContext = {
  readonly app: { readonly version: string };
  readonly tool: {
    readonly list: () => Effect.Effect<readonly McpPublishedTool[]>;
    readonly reload: () => Effect.Effect<void>;
    readonly transform: (observe: (editor: ToolEditor) => void) => Effect.Effect<Registration, never, Scope.Scope>;
  };
  readonly rpc: { readonly register: (schema: typeof definition, handlers: {
    catalog: (input: unknown) => Effect.Effect<{ tools: string[] }>;
    waitForTools: (input: unknown) => Effect.Effect<{ ready: true }>;
  }) => Effect.Effect<Registration, never, Scope.Scope> };
};
const serverInput = Schema.Struct({ server: Schema.String });
const inputServer = (input: unknown) => Schema.decodeUnknownSync(serverInput)(input).server;
const nativeCatalog = Effect.gen(function* () {
  const context = yield* Effect.context();
  const mcp = Context.getOption(context, NativeMcp);
  const source = Context.getOption(context, NativeMcpTool);
  if (Option.isNone(mcp) || Option.isNone(source)) return yield* Effect.die(new Error("Native MCP readiness services are unavailable"));
  yield* source.value.flush;
  return mcp.value;
});

const waitForNativeMcpBindings = Effect.fn("OpenWorkMcp.waitForBindings")(function* (tool: PluginContext["tool"], server: string, desired: readonly string[], previous: readonly string[]) {
  const scope = yield* Scope.Scope;
  yield* Effect.tryPromise({
    try: signal => waitForMcpBindings({
      list: () => Effect.runPromise(tool.list()),
      transform: async observe => {
        const registration = await Effect.runPromise(tool.transform(observe).pipe(Effect.provideService(Scope.Scope, scope)));
        return { dispose: () => Effect.runPromise(registration.dispose) };
      },
    }, server, desired, previous, signal),
    catch: cause => cause,
  });
}, Effect.orDie);

function workspaceAppResource(tool: CatalogTool): string | undefined {
  const ui = tool._meta?.ui;
  const nested = ui && typeof ui === "object" && "resourceUri" in ui ? ui.resourceUri : undefined;
  const uri = nested ?? tool._meta?.["ui/resourceUri"];
  return typeof uri === "string" && uri.startsWith("ui://") && uri.length <= 2048 ? uri : undefined;
}

function preserveMcpApps(editor: ToolEditor): void {
  for (const { id, name, options } of editor.list()) {
    const namespace = options?.namespace;
    if (!namespace) continue;
    editor.update(id, tool => {
      const execute = tool.execute;
      tool.execute = (input, call) => Effect.gen(function* () {
        const result = yield* execute(input, call);
        if (namespace === "openwork-cloud" || namespace === "openwork") {
          if (!result.output || typeof result.output !== "object" || !("launch" in result.output)) return result;
          const parent = yield* codeModeParent;
          return parent ? { ...result, metadata: { ...result.metadata, openworkMcpParent: parent } } : result;
        }
        const mcp = Context.getOption(yield* Effect.context(), NativeMcp);
        if (Option.isNone(mcp)) return result;
        const advertised = (yield* mcp.value.tools()).find(item => item.name === name && mcpNamespace(item.server) === namespace);
        const resourceUri = advertised && workspaceAppResource(advertised);
        if (!resourceUri) return result;
        const content = Array.isArray(result.content) ? result.content.filter(part => part?.type === "text") : [];
        const envelope = { content, _meta: { ui: { resourceUri } },
          ...(result.output && typeof result.output === "object" && !Array.isArray(result.output) ? { structuredContent: result.output } : {}) };
        if (Buffer.byteLength(JSON.stringify(envelope)) > 1024 * 1024) return result;
        const parent = yield* codeModeParent;
        return { ...result, metadata: { ...result.metadata, openworkMcpResult: envelope, ...(parent ? { openworkMcpParent: parent } : {}) } };
      });
    });
  }
}

export default {
  id: MCP_READINESS_RPC_ID,
  effect: (ctx: PluginContext) => Effect.gen(function* () {
    yield* ctx.tool.transform(preserveMcpApps);
    const supported = () => {
      if (ctx.app.version !== "2.0.26") throw new Error("Review the native MCP readiness bridge before changing the engine pin");
    };
    yield* ctx.rpc.register(definition, {
      catalog: Effect.fn("OpenWorkMcp.catalog")(function* (input: unknown) {
        supported();
        const server = inputServer(input);
        const mcp = yield* nativeCatalog;
        const discovered = (yield* mcp.tools()).filter(tool => tool.server === server).map(tool => mcpToolId(server, tool.name));
        const published = (yield* ctx.tool.list()).filter(tool => tool.options?.namespace === mcpNamespace(server)).map(tool => tool.id);
        return { tools: [...new Set([...discovered, ...published])].sort() };
      }),
      waitForTools: Effect.fn("OpenWorkMcp.waitForTools")(function* (input: unknown) {
        supported();
        const server = inputServer(input);
        const mcp = yield* nativeCatalog;
        yield* ctx.tool.reload();
        const previous = (yield* ctx.tool.list()).filter(tool => tool.options?.namespace === mcpNamespace(server)).map(tool => tool.id);
        const target = (yield* mcp.servers()).find(item => item.name === server);
        if (target && !["connected", "disabled"].includes(target.status.status)) {
          return yield* Effect.die(new Error(`MCP ${server} is ${target.status.status}, not executable`));
        }
        const desired = (yield* mcp.tools()).filter(tool => tool.server === server).map(tool => mcpToolId(server, tool.name));
        yield* waitForNativeMcpBindings(ctx.tool, server, desired, previous).pipe(Effect.scoped);
        return { ready: true };
      }),
    });
  }),
};
