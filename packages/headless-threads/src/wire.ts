import { z } from "zod";
import { gatewayThreadFailure } from "./errors.js";

import type {
  HeadlessThread,
  HeadlessThreadFile,
  HeadlessThreadMessage,
  HeadlessThreadMessagePart,
  HeadlessThreadSnapshot,
  HeadlessThreadStatus,
  HeadlessThreadTodo,
} from "./types.js";

const timeSchema = z
  .object({
    created: z.number().optional(),
    updated: z.number().optional(),
    completed: z.number().optional(),
  })
  .passthrough();

const spanSchema = z
  .object({ start: z.number().optional(), end: z.number().optional() })
  .passthrough();

export const threadStatusSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("idle") }),
  z.object({ type: z.literal("busy") }),
  z.object({ type: z.literal("retry"), attempt: z.number(), message: z.string(), next: z.number() }),
]);

export const sessionSchema = z
  .object({
    id: z.string(),
    title: z.string().nullish(),
    directory: z.string().nullish(),
    time: timeSchema.optional(),
  })
  .passthrough();

const partSchema = z
  .object({
    id: z.string(),
    type: z.string().optional(),
    text: z.string().optional(),
    tool: z.string().optional(),
    callID: z.string().optional(),
    time: spanSchema.optional(),
    state: z.object({
      status: z.string().optional(),
      input: z.unknown().optional(),
      output: z.unknown().optional(),
      error: z.unknown().optional(),
      title: z.string().optional(),
      time: spanSchema.optional(),
    }).passthrough().optional(),
    synthetic: z.boolean().optional(),
    ignored: z.boolean().optional(),
  })
  .passthrough();

const messageSchema = z
  .object({
    info: z
      .object({
        id: z.string(),
        role: z.string(),
        parentID: z.string().optional(),
        time: timeSchema.optional(),
        error: z.unknown().optional(),
        cost: z.number().nonnegative().optional(),
        tokens: z.object({
          input: z.number().nonnegative().optional(),
          output: z.number().nonnegative().optional(),
          reasoning: z.number().nonnegative().optional(),
          cache: z.object({
            read: z.number().nonnegative().optional(),
            write: z.number().nonnegative().optional(),
          }).optional(),
        }).optional(),
      })
      .passthrough(),
    parts: z.array(partSchema),
  });

const todoSchema = z
  .object({
    content: z.string(),
    status: z.string(),
    priority: z.string(),
  })
  .passthrough();

export const threadMessagesSchema = z.array(messageSchema);
export const threadTodosSchema = z.array(todoSchema);
export const threadStatusesSchema = z.record(z.string(), threadStatusSchema);
export const abortResultSchema = z.boolean();

export const threadSnapshotSchema = z.object({
  session: sessionSchema,
  messages: threadMessagesSchema,
  todos: threadTodosSchema,
  status: threadStatusSchema,
});

export type SessionWire = z.infer<typeof sessionSchema>;
export type MessageWire = z.infer<typeof messageSchema> & { files?: HeadlessThreadFile[] };
type PartWire = z.infer<typeof partSchema>;
type TodoWire = z.infer<typeof todoSchema>;

function optionalString(value: string | null | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function toPart(part: PartWire): HeadlessThreadMessagePart {
  const mapped: HeadlessThreadMessagePart = { id: part.id };
  if (part.type !== undefined) mapped.type = part.type;
  if (part.text !== undefined) mapped.text = part.text;
  if (part.tool !== undefined) mapped.tool = part.tool;
  if (part.callID !== undefined) mapped.callId = part.callID;
  if (part.state?.status !== undefined) mapped.toolStatus = part.state.status;
  if (part.state?.input !== undefined) mapped.toolInput = part.state.input;
  if (typeof part.state?.output === "string") mapped.toolOutput = part.state.output;
  if (typeof part.state?.error === "string") mapped.toolError = part.state.error;
  if (part.state?.title) mapped.toolTitle = part.state.title;
  const span = part.state?.time ?? part.time;
  if (span?.start !== undefined) mapped.startedAt = span.start;
  if (span?.end !== undefined) mapped.endedAt = span.end;
  if (part.synthetic !== undefined) mapped.synthetic = part.synthetic;
  if (part.ignored !== undefined) mapped.ignored = part.ignored;
  return mapped;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function stringField(records: Array<Record<string, unknown> | null>, keys: string[]): string | null {
  for (const item of records) {
    if (!item) continue;
    for (const key of keys) {
      const value = item[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

function toMessageError(value: unknown): HeadlessThreadMessage["error"] {
  if (value == null) return null;
  const gateway = gatewayThreadFailure(value);
  const outer = record(value);
  if (!outer) return gateway;
  const data = record(outer.data);
  const cause = record(data?.cause);
  const statusCode = [outer.statusCode, data?.statusCode].find((status) => typeof status === "number");
  if (gateway) return { ...gateway, ...(typeof statusCode === "number" ? { statusCode } : {}) };
  return {
    name: stringField([outer, data, cause], ["name", "code", "type"]) ?? "ExecutionError",
    message: stringField([outer, data, cause], ["message", "error", "detail"]) ?? "The agent turn failed.",
    retryable: typeof outer.retryable === "boolean"
      ? outer.retryable
      : typeof data?.retryable === "boolean" ? data.retryable : null,
    ...(typeof statusCode === "number" ? { statusCode } : {}),
  };
}

export function toThreadMessage(message: MessageWire): HeadlessThreadMessage {
  return {
    id: message.info.id,
    role: message.info.role,
    parentId: message.info.parentID ?? null,
    createdAt: message.info.time?.created ?? null,
    completedAt: message.info.time?.completed ?? null,
    error: toMessageError(message.info.error),
    usage: message.info.role === "assistant" && message.info.tokens ? {
      inputTokens: message.info.tokens?.input ?? 0,
      outputTokens: message.info.tokens?.output ?? 0,
      reasoningTokens: message.info.tokens?.reasoning ?? 0,
      cacheReadTokens: message.info.tokens?.cache?.read ?? 0,
      cacheWriteTokens: message.info.tokens?.cache?.write ?? 0,
      cost: message.info.cost ?? 0,
    } : null,
    parts: message.parts.map(toPart),
    ...(message.info.role === "user" && message.files?.length ? { files: message.files } : {}),
  };
}

function toTodo(todo: TodoWire): HeadlessThreadTodo {
  return { content: todo.content, status: todo.status, priority: todo.priority };
}

export function toThread(session: SessionWire, workspaceId: string, started: boolean): HeadlessThread {
  return {
    id: session.id,
    workspaceId,
    title: optionalString(session.title),
    directory: optionalString(session.directory),
    createdAt: session.time?.created ?? null,
    started,
  };
}

export function toSnapshot(item: z.infer<typeof threadSnapshotSchema>): HeadlessThreadSnapshot {
  return {
    threadId: item.session.id,
    title: optionalString(item.session.title),
    directory: optionalString(item.session.directory),
    status: item.status,
    messages: item.messages.map(toThreadMessage),
    todos: item.todos.map(toTodo),
  };
}

/** Busy and retry both mean the engine still owns the turn. */
export function isRunning(status: HeadlessThreadStatus): boolean {
  return status.type === "busy" || status.type === "retry";
}
