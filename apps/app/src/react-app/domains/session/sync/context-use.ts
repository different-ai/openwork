import type { UIMessage } from "ai";
import { field } from "./reply-model";

const V1_MAX_OUTPUT = 32_000;
const V1_RESERVE = 20_000;
const V2_RESERVE_SHARE = 0.15;
const V2_RESERVE = 16_000;
const V2_RESERVE_FROM = 32_000;

export type ContextLimit = { context: number; input?: number; output: number };

function count(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function contextTokensFromInfo(info: unknown): number | undefined {
  if (field(info, "compacted") === true) return 0;
  if (field(info, "role") !== "assistant") return undefined;
  if (field(info, "summary") === true) return count(field(field(info, "time"), "completed")) && !field(info, "error") ? 0 : undefined;
  const tokens = field(info, "tokens");
  const cache = field(tokens, "cache");
  const used = count(field(tokens, "total")) || [field(tokens, "input"), field(tokens, "output"), field(tokens, "reasoning"),
    field(cache, "read"), field(cache, "write")].reduce<number>((sum, value) => sum + count(value), 0);
  return used || undefined;
}

export function contextMetadata(info: unknown) {
  const contextTokens = contextTokensFromInfo(info);
  return contextTokens === undefined ? {} : { contextTokens };
}

export function chatContextTokens(messages: readonly UIMessage[]): number | undefined {
  const recorded = (message: UIMessage) => field(field(message.metadata, "opencode"), "contextTokens");
  const latest = messages.findLast((message) => typeof recorded(message) === "number");
  const tokens = latest && recorded(latest);
  return typeof tokens === "number" ? tokens : undefined;
}

export function withCompactedContext(messages: UIMessage[]): UIMessage[] {
  const last = messages.at(-1);
  if (!last) return messages;
  const metadata = last.metadata && typeof last.metadata === "object" ? last.metadata : {};
  const opencode = field(metadata, "opencode");
  return [...messages.slice(0, -1), { ...last, metadata: { ...metadata, opencode: {
    ...(opencode && typeof opencode === "object" ? opencode : {}), contextTokens: 0,
  } } }];
}

export function autoCompacts(opencodeConfig: unknown) {
  return field(field(opencodeConfig, "compaction"), "auto") !== false;
}

export function contextUse(input: { tokens: number; limit: ContextLimit; engine: "v1" | "v2"; auto: boolean }) {
  const { context, input: inputLimit = 0, output } = input.limit;
  const window = inputLimit && context ? Math.min(inputLimit, context) : inputLimit || context;
  if (window <= 0) return null;
  const maxOutput = Math.min(output || V1_MAX_OUTPUT, V1_MAX_OUTPUT);
  const reserve = input.engine === "v2"
    ? Math.max(Math.floor(window * V2_RESERVE_SHARE), window >= V2_RESERVE_FROM ? V2_RESERVE : 0)
    : inputLimit ? Math.min(V1_RESERVE, maxOutput) : maxOutput;
  const room = input.auto ? window - reserve : window;
  if (room <= 0) return null;
  const percent = Math.min(100, Math.round(input.tokens / room * 100));
  return { room, percent: input.tokens > 0 ? Math.max(1, percent) : 0, tooLong: input.tokens > window };
}
