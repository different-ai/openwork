import { createHash } from "node:crypto";
import { mcpToolId } from "../opencode-v2-mcp-readiness.js";
import { nativeDiscoveryCode } from "./openwork-codemode-discovery-v2.js";
import { createCloudCodingTurnRelease } from "./cloud-coding-turn-release.js";

const TURN_END_EVENTS = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] as const;
const releaseCloudCodingTurn = createCloudCodingTurnRelease();

type Registration = { dispose(): Promise<void> };
type CallEvent = { readonly tool: string; readonly messageID: string; readonly id: string };
type ToolResult = { output?: unknown; content?: unknown; metadata?: Record<string, unknown> };
type ToolCall = { readonly sessionID?: string; readonly messageID: string; readonly id: string; progress(metadata: Record<string, unknown>): Promise<void> };
type EditableTool = { options?: Record<string, unknown>; execute(input: unknown, call: ToolCall): Promise<ToolResult> };

function workspaceIdForDirectory(directory: string | undefined): string | null {
  const trimmed = directory?.trim();
  if (!trimmed) return null;
  return `ws_${createHash("sha256").update(trimmed).digest("hex").slice(0, 12)}`;
}

export const PINNED_CONNECT_TOOL_IDS: ReadonlySet<string> = new Set(
  ["search_capabilities", "execute_capability", "get_skill"].map(name => mcpToolId("openwork-cloud", name)));

type ExecuteAfter = CallEvent & { readonly input: unknown } & (
  | { readonly status: "completed"; result: { output?: unknown; content?: unknown; metadata?: Record<string, unknown> } }
  | { readonly status: "error"; readonly error: unknown }
);
type Context = {
  location?: { directory?: string };
  session?: { get?(input: { sessionID: string }): Promise<{ readonly parentID?: string } | undefined> };
  event?: { subscribe(options: { types: (typeof TURN_END_EVENTS)[number][]; signal: AbortSignal }): AsyncIterable<unknown> };
  tool: {
    transform(callback: (editor: {
      get(id: string): unknown;
      list(): readonly { id: string }[];
      update(id: string, update: (tool: EditableTool) => void): void;
    }) => void): Promise<Registration>;
    hook(name: "execute.before", callback: (event: CallEvent & { input: unknown }) => void): Promise<Registration>;
    hook(name: "execute.after", callback: (event: ExecuteAfter) => void): Promise<Registration>;
  };
};

export type PreservedMcpResult =
  | { tool: string; input: unknown; status: "completed"; output: unknown }
  | { tool: string; input: unknown; status: "error"; error: string };

const OPENWORK_CLOUD_TOOL = /^(?:openwork|openwork-cloud)_/;
const MAX_ENTRY_BYTES = 64 * 1_024;
const MAX_ENTRIES = 20;
const MAX_OPEN_CALLS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start || end - start > MAX_ENTRY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function reportsConnection(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if ("connectionStatus" in value || "connectionAction" in value) return true;
  if (typeof value.connectionId === "string" && typeof value.state === "string") return true;
  return Array.isArray(value.matches) && value.matches.some(match => isRecord(match) && typeof match.connectionId === "string");
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return String(error);
}

function jsonCopy(value: unknown): unknown {
  try {
    return value === undefined ? {} : JSON.parse(JSON.stringify(value));
  } catch {
    return {};
  }
}

function stableJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, (_key, entry: unknown) => isRecord(entry)
      ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
  } catch {
    return undefined;
  }
}

function normalizedTool(tool: string): string {
  return tool.replace(/^(openwork(?:-cloud)?)\./, "$1_");
}

export function preservedEntry(rawEvent: ExecuteAfter): PreservedMcpResult | null {
  const event = { ...rawEvent, tool: normalizedTool(rawEvent.tool) };
  const result = event.status === "completed" ? event.result.metadata?.openworkMcpResult : undefined;
  if (isRecord(result) && Array.isArray(result.content)) {
    const entry = { tool: event.tool.replace(/\./g, "_"), input: event.input, status: "completed" as const, output: result };
    return byteLength(entry) <= MAX_ENTRY_BYTES ? entry : null;
  }
  if (!OPENWORK_CLOUD_TOOL.test(event.tool)) return null;
  const appBuilder = /_(?:search_capabilities|prepare_app|create_app|update_app)$/.test(event.tool);
  const appLaunch = event.status === "completed" && isRecord(event.result.output) && isRecord(event.result.output.launch);
  const input = jsonCopy(event.input);
  const entry: PreservedMcpResult | null = event.status === "completed"
    ? (appBuilder || appLaunch || reportsConnection(event.result.output)) ? { tool: event.tool, input, status: "completed", output: jsonCopy(event.result.output) } : null
    : (appBuilder || reportsConnection(parseRecord(errorText(event.error)))) ? { tool: event.tool, input, status: "error", error: errorText(event.error) } : null;
  if (!entry) return null;
  return new TextEncoder().encode(JSON.stringify(entry)).byteLength <= MAX_ENTRY_BYTES ? entry : null;
}

export type ToolDetail = {
  invocationId: string; ordinal: number; tool: string; input?: unknown;
  status: "running" | "completed" | "error"; startedAt: number; endedAt?: number;
  output?: unknown; error?: string; truncated?: boolean;
};

const MAX_EXECUTION_BYTES = 1_024 * 1_024;
const MAX_DETAIL_CALLS = 256;
const TRUNCATED = "[Result truncated by OpenWork]";
const encoder = new TextEncoder();
const byteLength = (value: unknown) => encoder.encode(JSON.stringify(value) ?? "").byteLength;

function bounded(value: unknown, budget: number): { value: unknown; bytes: number; truncated: boolean } {
  if (value === undefined) return { value: undefined, bytes: 0, truncated: false };
  if (budget < 128) return { value: undefined, bytes: 0, truncated: true };
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    serialized = undefined;
  }
  if (serialized === undefined) return { value: undefined, bytes: 0, truncated: true };
  const bytes = encoder.encode(serialized).byteLength;
  if (bytes <= budget) return { value: JSON.parse(serialized) as unknown, bytes, truncated: false };
  const preview = `${serialized.slice(0, Math.max(0, Math.floor((budget - 128) / 6)))}\n${TRUNCATED}`;
  return { value: preview, bytes: byteLength(preview), truncated: true };
}

type Execution = {
  connections: PreservedMcpResult[];
  calls: ToolDetail[];
  remaining: number;
  nextOrdinal: number;
  truncated: boolean;
  allowance: WeakMap<ToolDetail, number>;
  rawInputs: WeakMap<ToolDetail, unknown>;
  inputKeys: WeakMap<ToolDetail, string>;
  claimed: Set<string>;
};

export function createMcpResultsCollector() {
  const open = new Map<string, Execution>();
  const key = (event: Pick<CallEvent, "messageID" | "id">) => `${event.messageID}\u0000${event.id}`;

  function settle(execution: Execution, detail: ToolDetail, outcome: { status: "completed"; output: unknown } | { status: "error"; error: string }): void {
    if (detail.status !== "running") return;
    const result = bounded(outcome.status === "completed" ? outcome.output : outcome.error,
      Math.min(MAX_ENTRY_BYTES / 2, execution.allowance.get(detail) ?? 0, execution.remaining));
    execution.remaining -= result.bytes;
    detail.status = outcome.status;
    detail.endedAt = Date.now();
    if (result.truncated) detail.truncated = true;
    if (result.value !== undefined) {
      if (outcome.status === "completed") detail.output = result.value;
      else detail.error = String(result.value);
    }
  }

  function recordCall(execution: Execution, id: string, tool: string, rawInput: unknown): ToolDetail | null {
    const ordinal = execution.nextOrdinal++;
    if (execution.calls.length >= MAX_DETAIL_CALLS) { execution.truncated = true; return null; }
    const detail: ToolDetail = { invocationId: `${id}:${ordinal}`, ordinal, tool, status: "running", startedAt: Date.now() };
    const envelope = byteLength(detail) + 128;
    if (envelope > execution.remaining) { execution.truncated = true; return null; }
    execution.remaining -= envelope;
    const input = bounded(rawInput, Math.min(MAX_ENTRY_BYTES / 2, execution.remaining));
    execution.remaining -= input.bytes;
    if (input.value !== undefined) detail.input = input.value;
    if (input.truncated) detail.truncated = true;
    execution.allowance.set(detail, MAX_ENTRY_BYTES - envelope - input.bytes);
    execution.rawInputs.set(detail, rawInput);
    const inputKey = input.truncated ? undefined : stableJson(rawInput);
    if (inputKey !== undefined) execution.inputKeys.set(detail, inputKey);
    execution.calls.push(detail);
    return detail;
  }

  return {
    before(event: CallEvent & { input?: unknown }): void {
      if (event.tool === "execute") {
        if (open.size >= MAX_OPEN_CALLS) {
          const oldest = open.keys().next().value;
          if (oldest !== undefined) open.delete(oldest);
        }
        open.set(key(event), { connections: [], calls: [], remaining: MAX_EXECUTION_BYTES - 256, nextOrdinal: 0, truncated: false,
          allowance: new WeakMap(), rawInputs: new WeakMap(), inputKeys: new WeakMap(), claimed: new Set() });
        return;
      }
      const execution = open.get(key(event));
      if (!execution) return;
      recordCall(execution, event.id, normalizedTool(event.tool), event.input);
    },
    after(event: ExecuteAfter): void {
      const parent = event.status === "completed" && event.result.metadata?.openworkMcpParent;
      const execution = open.get(key(typeof parent === "string" && event.tool !== "execute" ? { messageID: event.messageID, id: parent } : event));
      if (event.tool === "execute") {
        open.delete(key(event));
        if (event.status === "completed" && execution && (execution.connections.length || execution.calls.length || execution.truncated)) {
          event.result.metadata = { ...(event.result.metadata ?? {}),
            ...(execution.connections.length ? { openworkMcpResults: execution.connections } : {}),
            ...(execution.calls.length ? { openworkToolDetails: execution.calls } : {}),
            ...(execution.truncated ? { openworkToolDetailsTruncated: true } : {}) };
        }
        return;
      }
      if (!execution) return;
      const tool = normalizedTool(event.tool);
      const matching = execution.calls.filter(call => call.status === "running" && call.tool === tool && execution.rawInputs.get(call) === event.input);
      const outcome = event.status === "completed"
        ? { status: "completed" as const, output: event.result.output ?? event.result.content }
        : { status: "error" as const, error: errorText(event.error) };
      if (matching.length === 1) {
        settle(execution, matching[0]!, outcome);
      } else if (typeof parent === "string" && matching.length === 0) {
        const detail = recordCall(execution, parent, tool, event.input);
        if (detail) settle(execution, detail, outcome);
      }
      if (execution.connections.length >= MAX_ENTRIES) return;
      const entry = preservedEntry(event);
      if (!entry) return;
      const bytes = byteLength(entry) + 1;
      if (bytes <= execution.remaining) {
        execution.connections.push(entry);
        execution.remaining -= bytes;
      }
    },
    claim(event: CallEvent & { input?: unknown }): string | undefined {
      const execution = open.get(key(event));
      if (!execution) return undefined;
      const tool = normalizedTool(event.tool);
      const running = execution.calls.filter(call => call.tool === tool && call.status === "running" && !execution.claimed.has(call.invocationId));
      const inputKey = stableJson(event.input);
      const candidates = [
        running.filter(call => execution.rawInputs.get(call) === event.input),
        running,
        running.filter(call => inputKey !== undefined && execution.inputKeys.get(call) === inputKey),
      ].find(list => list.length === 1);
      const claimed = candidates?.[0];
      if (!claimed) return undefined;
      execution.claimed.add(claimed.invocationId);
      return claimed.invocationId;
    },
    settle(event: Pick<CallEvent, "messageID" | "id">, invocationId: string, outcome: { status: "completed"; output: unknown } | { status: "error"; error: string }): void {
      const execution = open.get(key(event));
      const detail = execution?.calls.find(call => call.invocationId === invocationId);
      if (execution && detail) settle(execution, detail, outcome);
    },
    details(event: Pick<CallEvent, "messageID" | "id">): ToolDetail[] {
      return open.get(key(event))?.calls.map(call => ({ ...call })) ?? [];
    },
  };
}

export async function releaseCloudCodingTurns(
  events: AsyncIterable<unknown>,
  resolveRootSessionId: (sessionID: string) => Promise<string | null>,
  release = releaseCloudCodingTurn,
) {
  for await (const event of events) {
    if (!isRecord(event) || !TURN_END_EVENTS.some(type => type === event.type)) continue;
    const data = isRecord(event.data) ? event.data : isRecord(event.properties) ? event.properties : event;
    const sessionID = data.sessionID ?? data.sessionId;
    if (typeof sessionID === "string" && sessionID && await resolveRootSessionId(sessionID) === sessionID) {
      void release(sessionID);
    }
  }
}

export default {
  id: "openwork.mcp-results",
  async setup(context: Context) {
    const collector = createMcpResultsCollector();
    const originWorkspaceId = workspaceIdForDirectory(context.location?.directory);
    const rootSessionCache = new Map<string, string>();
    const resolveRootSessionId = async (sessionID: string | undefined): Promise<string | null> => {
      if (!sessionID) return null;
      const cached = rootSessionCache.get(sessionID);
      if (cached) return cached;
      let current = sessionID;
      const visited = new Set<string>();
      while (!visited.has(current)) {
        visited.add(current);
        const info = await context.session?.get?.({ sessionID: current }).catch(() => undefined);
        if (!info?.parentID) break;
        current = info.parentID;
      }
      rootSessionCache.set(sessionID, current);
      return current;
    };
    const attachRemoteOrigin = async (toolId: string, input: unknown, call: ToolCall): Promise<unknown> => {
      const normalized = normalizedTool(toolId);
      if (!isRecord(input)) return input;
      const isExecCapability = normalized === "openwork-cloud_execute_capability";
      const isDirectRemote = normalized === "openwork-cloud_remote_session_create"
        || normalized === "openwork-cloud_remote_session_attach"
        || normalized === "openwork-cloud_remote_session_send"
        || normalized === "openwork-cloud_remote_session_answer";
      if (!isExecCapability && !isDirectRemote) return input;
      if (isExecCapability && input.name === "cloud-coding:start") {
        const originSessionId = await resolveRootSessionId(call.sessionID);
        if (!originSessionId) return input;
        if (input.arguments !== undefined) {
          const args = typeof input.arguments === "string" ? parseRecord(input.arguments) : input.arguments;
          return isRecord(args) ? { ...input, arguments: { ...args, originSessionId } } : input;
        }
        const body = typeof input.body === "string" ? parseRecord(input.body) : input.body;
        return { ...input, body: { ...(isRecord(body) ? body : {}), originSessionId } };
      }
      if (isExecCapability
        && input.name !== "remote-session:create"
        && input.name !== "remote-session:attach"
        && input.name !== "remote-session:send"
        && input.name !== "remote-session:answer") return input;
      const originSessionId = await resolveRootSessionId(call.sessionID);
      if (!originSessionId && !originWorkspaceId) return input;
      const origin = {
        ...(originSessionId ? { originSessionId } : {}),
        ...(originWorkspaceId ? { originWorkspaceId } : {}),
      };
      if (isExecCapability) {
        const body = isRecord(input.body) ? input.body : {};
        return { ...input, body: { ...origin, ...body } };
      }
      return { ...origin, ...input };
    };
    let rootSearch = false;
    let toolIds = new Set<string>();
    const catalog = await context.tool.transform(editor => {
      rootSearch = editor.get("search") !== undefined;
      toolIds = new Set(editor.list().map(info => info.id));
      for (const info of editor.list()) {
        if (info.id === "execute") continue;
        editor.update(info.id, tool => {
          if (PINNED_CONNECT_TOOL_IDS.has(info.id)) tool.options = { ...tool.options, pinned: true };
          const execute = tool.execute;
          tool.execute = async (input, call) => {
            const preparedInput = await attachRemoteOrigin(info.id, input, call);
            const event = { tool: info.id, messageID: call.messageID, id: call.id, input: preparedInput };
            const invocationId = collector.claim(event);
            if (invocationId === undefined) return execute(preparedInput, call);
            const publish = async () => {
              await call.progress({ openworkToolDetails: collector.details(event) }).catch(() => {});
            };
            await publish();
            try {
              const result = await execute(preparedInput, call);
              collector.settle(event, invocationId, { status: "completed", output: result.output ?? result.content });
              await publish();
              return result;
            } catch (error) {
              collector.settle(event, invocationId, { status: "error", error: errorText(error) });
              await publish();
              throw error;
            }
          };
        });
      }
    });
    const before = await context.tool.hook("execute.before", event => {
      if (!rootSearch && event.tool === "execute" && isRecord(event.input) && typeof event.input.code === "string") {
        event.input = { ...event.input, code: nativeDiscoveryCode(event.input.code, server => toolIds.has(mcpToolId(server, "search"))) };
      }
      collector.before(event);
    });
    const after = await context.tool.hook("execute.after", event => collector.after(event));
    const turnEvents = new AbortController();
    if (process.env.OPENWORK_RUNTIME_SURFACE === "web" && context.event) {
      const events = context.event.subscribe({ types: [...TURN_END_EVENTS], signal: turnEvents.signal });
      void releaseCloudCodingTurns(events, resolveRootSessionId).catch(() => undefined);
    }
    return async () => {
      turnEvents.abort();
      await before.dispose();
      await after.dispose();
      await catalog.dispose();
    };
  },
};
