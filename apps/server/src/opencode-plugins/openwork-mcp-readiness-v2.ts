import { Context, Effect, Option, Schema, Scope } from "effect";
import constants from "../../../../constants.json" with { type: "json" };
import { createMcpResultsCollector, type CallEvent, type ExecuteAfter } from "./openwork-mcp-results-v2.js";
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
type ToolCall = { messageID: string; id: string; progress(metadata: Record<string, unknown>): Effect.Effect<void> };
type ToolEditor = {
  list(): readonly (McpPublishedTool & { name: string })[];
  update(id: string, edit: (tool: { execute: (input: unknown, call: ToolCall) => Effect.Effect<NativeToolResult, Error> }) => void): void;
};
type PluginContext = {
  readonly app: { readonly version: string };
  readonly tool: {
    hook(name: "execute.before", callback: (event: CallEvent & { input?: unknown }) => Effect.Effect<void>): Effect.Effect<Registration, never, Scope.Scope>;
    hook(name: "execute.after", callback: (event: ExecuteAfter) => Effect.Effect<void>): Effect.Effect<Registration, never, Scope.Scope>;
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

function appResource(tool: CatalogTool): string | undefined {
  const ui = tool._meta?.ui;
  const nested = ui && typeof ui === "object" && "resourceUri" in ui ? ui.resourceUri : undefined;
  const uri = nested ?? tool._meta?.["ui/resourceUri"];
  return typeof uri === "string" && uri.startsWith("ui://") && uri.length <= 2048 ? uri : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textContent(result: NativeToolResult): { type: "text"; text: string }[] {
  return Array.isArray(result.content) ? result.content.filter(part => part?.type === "text" && typeof part.text === "string") : [];
}

function textOutput(content: { text: string }[]): unknown {
  const text = content.map(part => part.text).join("\n");
  if (!text) return null;
  if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function withAppResult(result: NativeToolResult, meta: Record<string, unknown>, structuredContent: unknown): NativeToolResult {
  const envelope = { content: textContent(result), _meta: meta, ...(isRecord(structuredContent) ? { structuredContent } : {}) };
  if (Buffer.byteLength(JSON.stringify(envelope)) > 1024 * 1024) return result;
  return { ...result, metadata: { ...result.metadata, openworkMcpResult: envelope } };
}

function connectorResult(input: unknown, result: NativeToolResult): NativeToolResult {
  if (!isRecord(input) || typeof input.name !== "string" || !input.name.startsWith("mcp:") || !isRecord(result.output)) return result;
  const launch = result.output["openwork/nativeMcpAppV1"];
  const { structuredContent } = result.output;
  if (launch === undefined) return result;
  const restored = { ...result, output: structuredContent ?? textOutput(textContent(result)) };
  if (!isRecord(launch) || typeof launch.connectionId !== "string" || typeof launch.toolName !== "string"
    || input.name !== `mcp:${launch.connectionId}:${launch.toolName}` || !isRecord(launch.arguments)
    || typeof launch.resourceUri !== "string" || !launch.resourceUri.startsWith("ui://") || launch.resourceUri.length > 2048) return restored;
  return withAppResult(restored, { "openwork/mcpApp": launch }, structuredContent);
}

const OPENWORK_NAMESPACES: ReadonlySet<string> = new Set(["openwork-cloud", "openwork"]);
const OPENWORK_APP_BUILDERS = /^(?:search_capabilities|prepare_app|create_app|update_app)$/;

function preserveMcpApps(editor: ToolEditor): void {
  for (const { id, name, options } of editor.list()) {
    const namespace = options?.namespace;
    if (!namespace) continue;
    const openwork = OPENWORK_NAMESPACES.has(namespace);
    if (openwork && OPENWORK_APP_BUILDERS.test(name)) continue;
    editor.update(id, tool => {
      const execute = tool.execute;
      tool.execute = (input, call) => Effect.gen(function* () {
        const result = yield* execute(input, call);
        if (namespace === "openwork-cloud" && name === "execute_capability") return connectorResult(input, result);
        const parent = yield* codeModeParent;
        if (openwork && !parent) return result;
        const mcp = Context.getOption(yield* Effect.context(), NativeMcp);
        if (Option.isNone(mcp)) return result;
        const advertised = (yield* mcp.value.tools()).find(item => item.name === name && mcpNamespace(item.server) === namespace);
        const resourceUri = advertised && appResource(advertised);
        if (!resourceUri) return result;
        return withAppResult(result, { ui: { resourceUri } }, result.output);
      });
    });
  }
}

function trackSharedCallIds(editor: ToolEditor, collector: ReturnType<typeof createMcpResultsCollector>): void {
  for (const { id } of editor.list()) {
    if (id === "execute") continue;
    editor.update(id, tool => {
      const execute = tool.execute;
      tool.execute = (input, call) => {
        const event = { tool: id, messageID: call.messageID, id: call.id, input };
        const invocation = collector.claim(event);
        if (!invocation) return execute(input, call);
        const progress = () => call.progress({ openworkToolDetails: collector.details(event) }).pipe(Effect.ignoreCause);
        return Effect.gen(function* () {
          yield* progress();
          return yield* execute(input, call).pipe(
            Effect.tap(result => {
              collector.settle(event, invocation, { status: "completed", output: result.output ?? result.content });
              return progress();
            }),
            Effect.tapError(error => {
              collector.settle(event, invocation, { status: "error", error: error.message });
              return progress();
            }),
          );
        });
      };
    });
  }
}

export default {
  id: MCP_READINESS_RPC_ID,
  effect: (ctx: PluginContext) => Effect.gen(function* () {
    const collector = createMcpResultsCollector();
    yield* ctx.tool.hook("execute.before", event => Effect.map(codeModeParent, parent => collector.before(event, parent)));
    yield* ctx.tool.hook("execute.after", event => Effect.map(codeModeParent, parent => collector.after(event, parent)));
    yield* ctx.tool.transform(editor => {
      preserveMcpApps(editor);
      trackSharedCallIds(editor, collector);
    });
    const supported = () => {
      if (ctx.app.version !== constants.opencodeV2Version && ctx.app.version !== "2.0.26") {
        throw new Error(`Unsupported engine version for native MCP readiness: ${ctx.app.version}`);
      }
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
