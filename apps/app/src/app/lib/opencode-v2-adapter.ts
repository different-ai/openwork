import { GATEWAY_QUOTA_ADAPTER, inferenceErrorTransportMetadata, PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_PATH_LENGTH, cloudChatSessionIdSchema, cloudChatStoredFileInfoSchema, cloudChatStoredFileName, cloudRunSchema } from "@openwork/types/den/remote-sessions";
import { z } from "zod";
import { personalProviderFailure, type PersonalProviderTestInput, type PersonalProviderTestResult } from "@openwork/types/personal-provider-test";
import { providerFailureEvidence, providerKeyErrorCode } from "./inference-access";
import { readGatewayUsageScope } from "./gateway-usage-scope";
import { DenApiError, resolveDenBaseUrls } from "./den";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { PLUGIN_AGENT_PREFIX, PLUGIN_AGENT_RPC } from "@openwork/types/plugin-agents";
import { readAgentForm, type AgentForm } from "@openwork/types/agent-form";
import { MCP_APP_LAUNCH_TOOL_NAME, parseMcpAppResourceUri } from "@openwork/types/mcp-app";
import type {
  Agent,
  ApiError,
  ConfigProvidersResponse,
  FilePart,
  Model,
  Part,
  PermissionRequest,
  PermissionV2Request,
  Provider,
  ProviderListResponse,
  QuestionRequest,
  ReasoningPart,
  Session,
  SessionStatus,
  TextPart,
  ToolPart,
  UnknownError,
} from "@opencode-ai/sdk/v2/client";

import { createClient, createDesktopFetch, isPromptAdmissionUnknown, PromptAdmissionUnknownError, type FieldsResult } from "./opencode";
import { featureAnalytics } from "./analytics";
import { nativeSkillAnalyticsIdentity } from "@openwork/product-analytics";
import { AUTO_ROUTER_SESSION_ROUTES_KEY, autoRouterReplyRoutes } from "@openwork/types/den/auto-router";
import { SESSION_LINK_METADATA_KEY, SESSION_PROMPT_SENDER_KEY, readSessionLink, sessionLinkMetadata, type SessionLink } from "@openwork/types/session-link";
import { isLoopbackOpenworkServerUrl, parseOpenworkWorkspaceIdFromUrl, type OpenworkSessionHistory } from "./openwork-server";
import { isDesktopRuntime } from "./runtime-env";
import type { McpStatusMap, OpencodeEvent, PersistentTurn } from "../types";
import { behaviorCapabilities, currentPersistentTurn, isPersistentEffort, persistentCapability, supportsTurn, persistentUnavailable, reservedEffort } from "./model-behavior";
import { normalizeDirectoryPath } from "../utils";
import { t } from "../../i18n";
import { dispatchProviderCatalogChanged } from "./provider-events";
import { attachmentMarker, attachmentNoteFilenames, composeV2Prompt, splitV2Prompt, wrapPastedText, type PromptAttachment } from "./v2-prompt-context";
import { composerPillText, composerPillTextMetadata } from "../../react-app/domains/session/surface/composer/composer-pills";
import {
  agentMentionInstruction,
  decodeSentWords,
  fileMentionInstruction,
  mentionText,
} from "../../react-app/domains/session/surface/composer/sent-message-tokens";
import { readActivitySummaryPreference, readShowThinkingPreference } from "../../react-app/kernel/local-preferences-storage";
import {
  BACKGROUND_SHELL_FINISHED_EVENT,
  BACKGROUND_SHELL_NOTICE_KEY,
  BACKGROUND_SHELL_STARTED_EVENT,
  SHELL_CREATED_EVENT,
  SHELL_DELETED_EVENT,
  SHELL_EXITED_EVENT,
  backgroundShellIdFromToolMetadata,
  backgroundShellNoticeLabel,
  readBackgroundShellCompletion,
  readEngineShell,
  readWorkspaceRunningJob,
  type WorkspaceRunningJob,
  SESSION_JOB_UPDATED,
  type RunningJob,
  type BackgroundShellNotice,
  type EngineShell,
} from "./background-shell-tasks";
import { SUBAGENT_NOTICE_KEY, readSubagentCompletion, subagentNoticeLabel, type SubagentNotice } from "./subagent-notices";

export const FOLLOW_UP_WAITING_EVENT = "session.follow_up.waiting";
export const FOLLOW_UP_SETTLED_EVENT = "session.follow_up.settled";

type RequestOptions = {
  signal?: AbortSignal;
  saveRefusedKey?: boolean;
  throwOnError?: boolean;
};

type DirectoryParameters = {
  directory?: string;
  workspace?: string;
};

type SessionParameters = DirectoryParameters & {
  sessionID: string;
};

const tokens = z.number().int().nonnegative();
const contextUsageSchema = z.object({
  sessionID: z.string(),
  compactionCount: tokens,
  estimatedTotal: tokens,
  window: z.object({ measured: tokens, limit: tokens, compactionTrigger: tokens.optional() }),
  buckets: z.array(z.object({
    id: z.string(),
    tokens,
    items: z.array(z.object({ label: z.string(), tokens })).default([]),
  }).transform(bucket => ["reasoning", "chat", "shell"].includes(bucket.id)
    ? { ...bucket, items: [] }
    : bucket)),
});
export type SessionContextUsage = z.infer<typeof contextUsageSchema>;

type ModelBinding = {
  providerID: string;
  modelID?: string;
  id?: string;
};

type PromptPart = {
  type?: unknown;
  text?: unknown;
  synthetic?: unknown;
  metadata?: unknown;
  filename?: unknown;
  name?: unknown;
  source?: unknown;
  url?: unknown;
  mime?: unknown;
  path?: unknown;
};

function selectedSkill(part: PromptPart): Record<string, unknown> | null {
  const selection = part.type === "text" && part.synthetic === true ? readRecord(part.metadata, "openworkSelectedSkill") : null;
  const id = readString(selection, "id");
  return id && /^(?:skill|plugin):/.test(id) ? null : selection;
}

type SkillResolution = { ids: string[] } | { missing: string } | { ambiguous: string; candidates: string[] };

function resolveSelectedSkills(selections: readonly Record<string, unknown>[], registry: readonly unknown[]): SkillResolution {
  const ids: string[] = [];
  for (const selection of selections) {
    const id = readString(selection, "id");
    const name = readString(selection, "name");
    const wanted = id ?? name;
    let matches = wanted ? registry.filter((skill) => readString(skill, "id") === wanted) : [];
    if (!id && name && matches.length === 0) matches = registry.filter((skill) => readString(skill, "name") === name);
    const label = name ?? id ?? "(unknown)";
    if (matches.length > 1) return { ambiguous: label, candidates: matches.flatMap((skill) => readString(skill, "id") ?? []) };
    const resolved = readString(matches[0], "id");
    if (!resolved) return { missing: label };
    if (!ids.includes(resolved)) ids.push(resolved);
  }
  return { ids };
}

function isPastedText(part: PromptPart): boolean {
  return isRecord(part.metadata) && part.metadata.openworkPastedText === true;
}

function partText(part: PromptPart): string | null {
  return part.type === "text" && typeof part.text === "string" ? part.text : null;
}

function promptMention(part: PromptPart): { text: string; instruction: string } | null {
  if (part.type === "agent" && typeof part.name === "string" && part.name) {
    return { text: mentionText(part.name), instruction: agentMentionInstruction(part.name) };
  }
  if (part.type !== "file" || readString(part.source, "type") !== "file") return null;
  const path = readString(part.source, "path");
  const label = readString(readRecord(part.source, "text"), "value");
  if (!path || !label?.startsWith("@")) return null;
  return { text: mentionText(path), instruction: fileMentionInstruction(path) };
}

function v2PromptSections(parts: readonly PromptPart[]): { words: string; context: string[] } {
  const attached = new Set(parts.flatMap((part) => {
    const text = partText(part);
    return text !== null && part.synthetic === true ? attachmentNoteFilenames(text) : [];
  }));
  const words = parts.flatMap((part) => {
    if (part.type === "file" && typeof part.filename === "string" && attached.has(part.filename)) return [attachmentMarker(part.filename)];
    const mention = promptMention(part);
    if (mention) return [mention.text];
    const text = partText(part);
    if (text === null || part.synthetic === true) return [];
    return [isPastedText(part) ? wrapPastedText(text) : text];
  }).join("");
  const context = parts.flatMap((part) => {
    const mention = promptMention(part);
    if (mention) return [mention.instruction];
    const text = partText(part);
    return text !== null && part.synthetic === true && !selectedSkill(part) ? [text] : [];
  });
  return { words, context };
}

export function v2PromptText(parts: readonly PromptPart[]): string {
  const { words, context } = v2PromptSections(parts);
  return composeV2Prompt(words, context);
}

function externalPromptFiles(parts: readonly PromptPart[]): V2ExternalPromptFile[] {
  return parts.flatMap((part) => {
    if (part.type !== "file" || promptMention(part)) return [];
    return [{
      filename: typeof part.filename === "string" ? part.filename : "",
      mime: typeof part.mime === "string" ? part.mime : "",
      url: typeof part.url === "string" ? part.url : "",
      ...(typeof part.path === "string" ? { path: part.path } : {}),
    }];
  });
}

function attachmentNames(metadata: unknown): string[] {
  const attachments = isRecord(metadata) ? metadata.openworkAttachments : undefined;
  if (!Array.isArray(attachments)) return [];
  return attachments.flatMap((item) => {
    const filename = readString(item, "filename");
    return filename ? [filename] : [];
  });
}

export function v2AcknowledgementText(parts: readonly PromptPart[]): string {
  const words = parts.flatMap((part) => {
    const mention = promptMention(part);
    if (mention) return [mention.text];
    const text = partText(part);
    return text !== null && part.synthetic !== true ? [text] : [];
  }).join("");
  const files = new Set(parts.flatMap((part) => {
    if (promptMention(part)) return [];
    if (part.type === "file") return typeof part.filename === "string" && part.filename ? [part.filename] : [];
    return part.type === "text" && part.synthetic === true ? attachmentNames(part.metadata) : [];
  }));
  return [words, ...[...files].sort()].join("\n");
}

type PromptParameters = SessionParameters & {
  model?: { providerID: string; modelID: string };
  parts?: PromptPart[];
  messageID?: string;
  agent?: string;
  noReply?: boolean;
  tools?: Record<string, boolean>;
  system?: string;
  variant?: string;
  persistent?: PersistentTurn;
  reasoning_effort?: string;
  expectedBindingRevision?: string | null;
  delivery?: PromptDelivery;
};

type SessionCreateParameters = DirectoryParameters & {
  model?: ModelBinding;
  title?: string;
  link?: SessionLink;
};

export type V2SessionRunEnd = {
  idleAt: number;
  outcome: "succeeded" | "failed" | "interrupted";
};

export type V2SessionLastTurn = { reply: string; sentBy: string | null };

export function readV2LastTurn(messages: readonly unknown[]): V2SessionLastTurn {
  let reply: string | undefined;
  for (const message of messages) {
    if (!isRecord(message)) continue;
    const type = readString(message, "type") ?? readString(message, "role");
    if (type === "user") {
      const sender = readRecord(message, "metadata")?.[SESSION_PROMPT_SENDER_KEY];
      return { reply: reply ?? "", sentBy: typeof sender === "string" && sender ? sender : null };
    }
    if (type !== "assistant" || reply !== undefined) continue;
    const content = message.content;
    reply = (Array.isArray(content) ? content : [])
      .flatMap((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text ? [part.text] : [])
      .join("\n\n");
  }
  return { reply: reply ?? "", sentBy: null };
}

type SessionNoteParameters = SessionParameters & {
  id: string;
  text: string;
  description: string;
  metadata: Record<string, string>;
  resume: boolean;
};

type SessionUpdateParameters = SessionParameters & {
  title?: string;
  time?: { archived?: number };
};

export const AUTO_ROUTES_EVENT = "openwork.auto-routes.updated";

export const V2_SESSION_ARCHIVE_UNAVAILABLE = "Archiving needs a newer OpenWork on the computer that runs this workspace.";

type PermissionReply = "once" | "always" | "reject";

type PermissionReplyParameters = DirectoryParameters & {
  requestID: string;
  reply?: PermissionReply;
  message?: string;
};

type PermissionRespondParameters = DirectoryParameters & {
  sessionID: string;
  permissionID: string;
  response?: PermissionReply;
};

type V2PermissionReplyParameters = {
  sessionID: string;
  requestID: string;
  reply?: PermissionReply;
  message?: string;
};

type V2QuestionField = {
  key: string;
  multiple: boolean;
  options: { value: string; label: string; description: string }[];
};

const WEB_SEARCH_PROVIDERS = /^Allow search via (.+)$/;

const WEB_SEARCH_ANSWERS: Record<string, string> = {
  allow: "session.web_search_allow",
  choose: "session.web_search_choose",
  disable: "session.web_search_disable",
};

const WEB_SEARCH_QUESTION_KIND = "websearch.provider";

function webSearchQuestion(fieldKey: string, options: V2QuestionField["options"]): { header: string; question: string; options: V2QuestionField["options"] } {
  const header = t("session.web_search_title");
  if (fieldKey !== "choice") return { header, question: t("session.web_search_which"), options };
  return {
    header,
    question: t("session.web_search_ask"),
    options: options.map((option) => {
      const answer = WEB_SEARCH_ANSWERS[option.value];
      const providers = WEB_SEARCH_PROVIDERS.exec(option.label)?.[1];
      return {
        value: option.value,
        label: answer ? t(answer) : option.label,
        description: providers ? t("session.web_search_providers", undefined, { providers }) : option.description,
      };
    }),
  };
}

function mapV2Question(value: unknown): { request: QuestionRequest & { form?: AgentForm }; fields: V2QuestionField[] } | null {
  if (!isRecord(value)) return null;
  const kind = readString(value.metadata, "kind");
  if (kind !== "question" && kind !== WEB_SEARCH_QUESTION_KIND) return null;
  const id = readString(value, "id");
  const sessionID = readString(value, "sessionID");
  if (!id || !sessionID || !Array.isArray(value.fields) || value.fields.length === 0) return null;
  const fields: V2QuestionField[] = [];
  const questions: QuestionRequest["questions"] = [];
  for (const field of value.fields) {
    const key = readString(field, "key");
    const type = readString(field, "type");
    if (!isRecord(field) || !key || (type !== "string" && type !== "multiselect")) return null;
    const offered = Array.isArray(field.options) ? field.options.flatMap((option) => {
      const label = readString(option, "label");
      const value = readString(option, "value");
      return label !== undefined && value !== undefined
        ? [{ label, value, description: readString(option, "description") ?? "" }] : [];
    }) : [];
    const { header, question, options } = kind === WEB_SEARCH_QUESTION_KIND ? webSearchQuestion(key, offered) : {
      header: readString(field, "title") ?? "",
      question: readString(field, "description") ?? readString(field, "title") ?? "",
      options: offered,
    };
    fields.push({ key, multiple: type === "multiselect", options });
    questions.push({
      header,
      question,
      options: options.map(({ label, description }) => ({ label, description })),
      multiple: type === "multiselect",
      custom: field.custom !== false,
    });
  }
  const source = readRecord(value.metadata, "tool");
  const messageID = readString(source, "messageID");
  const callID = readString(source, "id");
  const form = readAgentForm(value.metadata, fields.length);
  return { request: { id, sessionID, questions, ...(messageID && callID ? { tool: { messageID, callID } } : {}), ...(form ? { form } : {}) }, fields };
}

type V2MessageRole = "user" | "assistant" | "system";

export type V2MappedMessage = {
  info: {
    id: string;
    sessionID: string;
    role: V2MessageRole;
    time: {
      created: number;
      completed?: number;
    };
    error?: UnknownError | ApiError;
    stopped?: true;
    compacted?: true;
    model?: ModelBinding & { variant?: string };
    modelID?: string;
    providerID?: string;
    resolvedModel?: { id: string; providerID?: string; name?: string };
    tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
    cost?: number;
  };
  parts: Part[];
};

type TextStream = {
  sessionID: string;
  messageID: string;
  partID: string;
  ordinal: number;
  text?: string;
  start: number;
};

type ToolStream = {
  sessionID: string;
  messageID: string;
  partID: string;
  callID: string;
  tool: string;
  raw: string;
  input: Record<string, unknown>;
  metadata: Record<string, unknown>;
  start?: number;
  inputEnded?: boolean;
};

type V2EventPosition = { sequence?: number; created?: number };

const V2_TERMINAL_SESSION_LIMIT = 256;

export type V2EventTranslationState = {
  streams: Map<string, TextStream>;
  tools: Map<string, ToolStream | null>;
  latestStreamKeyBySession: Map<string, string>;
  nextOrdinalByMessage: Map<string, number>;
  executionBySession: Map<string, V2EventPosition & { terminal?: boolean; retired?: V2EventPosition }>;
  terminalBySession: Map<string, V2EventPosition>;
  unknownTypes: Set<string>;
  taskSessions: TaskSessionAssociations;
  cloudChat: boolean;
};

type TaskSessionAssociations = {
  scope: string | null;
  byCall: Map<string, string>;
};

const TASK_SESSION_ASSOCIATIONS_STORAGE_KEY = "openwork.v2.task-session-associations.v1";
const MAX_TASK_SESSION_ASSOCIATIONS = 256;
const taskSessionAssociationsByScope = new Map<string, Map<string, string>>();

type TransportResult = {
  payload: unknown;
  request: Request;
  response: Response;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const nested = value[key];
  return isRecord(nested) ? nested : null;
}

function readString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function readNumber(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "number" && Number.isFinite(field) ? field : undefined;
}

function taskSessionAssociationKey(parentSessionID: string, messageID: string, callID: string): string {
  return JSON.stringify([parentSessionID, messageID, callID]);
}

function taskSessionStorage(): Storage | null {
  try {
    return typeof globalThis.sessionStorage === "undefined" ? null : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

type LiveStepInvocation = { sessionID: string; messageID: string; callID: string };
type LiveCodeModeStep = { tool: string; status: string };
type LiveStepSnapshot = { key: string; updatedAt: number; steps: LiveCodeModeStep[] };

const LIVE_STEPS_KEY = "openwork.v2.live-steps.v1";
const LIVE_STEPS_LIFETIME_MS = 6 * 60 * 60 * 1000;
const MAX_LIVE_STEP_ENTRIES = 64;
const MAX_LIVE_STEPS_LENGTH = 256 * 1024;

function liveStepKey(scope: string | null, call: LiveStepInvocation): string | null {
  if (!scope || !URL.canParse(scope)) return null;
  const url = new URL(scope);
  if (url.username || url.password || url.search || url.hash) return null;
  return JSON.stringify([scope, call.sessionID, call.messageID, call.callID]);
}

function isLiveCodeModeStep(value: unknown): value is LiveCodeModeStep {
  return typeof value === "object" && value !== null && "tool" in value && typeof value.tool === "string"
    && "status" in value && typeof value.status === "string";
}

function liveStepSnapshots(): LiveStepSnapshot[] {
  const raw = taskSessionStorage()?.getItem(LIVE_STEPS_KEY);
  if (!raw || raw.length > MAX_LIVE_STEPS_LENGTH) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const now = Date.now();
  return entries.filter((entry): entry is LiveStepSnapshot => entry && typeof entry.key === "string"
    && typeof entry.updatedAt === "number" && entry.updatedAt <= now && now - entry.updatedAt < LIVE_STEPS_LIFETIME_MS
    && Array.isArray(entry.steps) && entry.steps.every(isLiveCodeModeStep)).slice(-MAX_LIVE_STEP_ENTRIES);
}

function readLiveSteps(scope: string | null, call: LiveStepInvocation): LiveCodeModeStep[] | undefined {
  const key = liveStepKey(scope, call);
  if (!key) return;
  try {
    return liveStepSnapshots().find(entry => entry.key === key)?.steps;
  } catch {
    return undefined;
  }
}

function writeLiveSteps(scope: string | null, call: LiveStepInvocation, calls: unknown): void {
  const key = liveStepKey(scope, call);
  if (!key || (calls !== null && !Array.isArray(calls))) return;
  try {
    const entries = liveStepSnapshots().filter(entry => entry.key !== key);
    if (Array.isArray(calls)) {
      const steps = calls.filter(isLiveCodeModeStep).map(({ tool, status }) => ({ tool, status }));
      const snapshot = { key, updatedAt: Date.now(), steps };
      if (steps.length && JSON.stringify(snapshot).length <= MAX_LIVE_STEPS_LENGTH) entries.push(snapshot);
    }
    const recent = entries.slice(-MAX_LIVE_STEP_ENTRIES);
    let data = JSON.stringify(recent);
    while (recent.length && data.length > MAX_LIVE_STEPS_LENGTH) {
      recent.shift();
      data = JSON.stringify(recent);
    }
    if (recent.length) taskSessionStorage()?.setItem(LIVE_STEPS_KEY, data);
    else taskSessionStorage()?.removeItem(LIVE_STEPS_KEY);
  } catch {
    return;
  }
}

function taskSessionAssociations(scope: string | null): TaskSessionAssociations {
  if (scope === null) return { scope, byCall: new Map() };
  const existing = taskSessionAssociationsByScope.get(scope);
  if (existing) return { scope, byCall: existing };
  const byCall = new Map<string, string>();
  try {
    const raw = taskSessionStorage()?.getItem(TASK_SESSION_ASSOCIATIONS_STORAGE_KEY);
    if (raw) {
      const stored: unknown = JSON.parse(raw);
      if (Array.isArray(stored)) {
        for (const entry of stored.slice(-MAX_TASK_SESSION_ASSOCIATIONS)) {
          if (!isRecord(entry) || entry.scope !== scope) continue;
          const parentSessionID = readString(entry, "parentSessionID");
          const messageID = readString(entry, "messageID");
          const callID = readString(entry, "callID");
          const childSessionID = readString(entry, "childSessionID");
          if (parentSessionID && messageID && callID && childSessionID) {
            byCall.set(taskSessionAssociationKey(parentSessionID, messageID, callID), childSessionID);
          }
        }
      }
    }
  } catch {
  }
  taskSessionAssociationsByScope.set(scope, byCall);
  return { scope, byCall };
}

function persistTaskSessionAssociations(associations: TaskSessionAssociations): void {
  if (associations.scope === null) return;
  const storage = taskSessionStorage();
  if (!storage) return;
  let stored: unknown[] = [];
  try {
    const raw = storage.getItem(TASK_SESSION_ASSOCIATIONS_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) stored = parsed.filter((entry) => !isRecord(entry) || entry.scope !== associations.scope);
    }
  } catch {
    return;
  }
  for (const [key, childSessionID] of associations.byCall) {
    let identity: unknown;
    try {
      identity = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(identity) || typeof identity[0] !== "string"
      || typeof identity[1] !== "string" || typeof identity[2] !== "string") continue;
    stored.push({
      scope: associations.scope,
      parentSessionID: identity[0],
      messageID: identity[1],
      callID: identity[2],
      childSessionID,
    });
  }
  try {
    storage.setItem(TASK_SESSION_ASSOCIATIONS_STORAGE_KEY, JSON.stringify(stored.slice(-MAX_TASK_SESSION_ASSOCIATIONS)));
  } catch {
  }
}

function rememberTaskSession(
  associations: TaskSessionAssociations,
  parentSessionID: string,
  messageID: string,
  callID: string,
  childSessionID: string,
): void {
  const key = taskSessionAssociationKey(parentSessionID, messageID, callID);
  if (associations.byCall.get(key) === childSessionID) return;
  associations.byCall.delete(key);
  associations.byCall.set(key, childSessionID);
  while (associations.byCall.size > MAX_TASK_SESSION_ASSOCIATIONS) {
    const oldest = associations.byCall.keys().next().value;
    if (typeof oldest !== "string") break;
    associations.byCall.delete(oldest);
  }
  persistTaskSessionAssociations(associations);
}

function responseData(value: unknown): unknown {
  return isRecord(value) && "data" in value ? value.data : value;
}

function responseItems(value: unknown): unknown[] {
  const data = responseData(value);
  return Array.isArray(data) ? data : [];
}

function eventProperties(value: Record<string, unknown>): Record<string, unknown> {
  const data = readRecord(value, "data");
  if (data) return data;
  const properties = readRecord(value, "properties");
  return properties ?? value;
}

function readSessionID(value: Record<string, unknown>): string {
  return readString(value, "sessionID") ?? readString(value, "sessionId") ?? "";
}

function readMessageID(value: Record<string, unknown>): string {
  return readString(value, "assistantMessageID") ?? readString(value, "messageID") ?? readString(value, "messageId") ?? "";
}

export function engineCanArchive(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\./.exec(version ?? "");
  if (!match) return false;
  const major = Number(match[1]);
  return major > 2 || (major === 2 && Number(match[2]) >= 1);
}

type OpenworkSessionTime = Session["time"] & { busy?: number; idle?: number };

function mapV2Session(value: unknown, directory: string | undefined, eventCreated?: number, showArchived = false, cloudWorkspace = false): Session | null {
  const data = responseData(value);
  if (!isRecord(data)) return null;
  const source = readRecord(data, "info") ?? data;
  const id = readString(source, "id") ?? readString(source, "sessionID");
  if (!id) return null;
  const time = readRecord(source, "time");
  const location = readRecord(source, "location");
  const created = readNumber(time, "created") ?? readNumber(source, "created") ?? eventCreated ?? 0;
  const updated = readNumber(time, "updated") ?? readNumber(source, "updated") ?? created;
  const archived = showArchived ? readNumber(time, "archived") : undefined;
  const busy = readNumber(time, "busy");
  const idle = readNumber(time, "idle");
  const mappedTime: OpenworkSessionTime = {
    created,
    updated,
    ...(archived === undefined ? {} : { archived }),
    ...(busy !== undefined && busy > 0 ? { busy } : {}),
    ...(idle !== undefined && idle > 0 ? { idle } : {}),
  };
  const parentID = readString(source, "parentID");
  const model = readRecord(source, "model");
  const modelID = readString(model, "id") ?? readString(model, "modelID");
  const providerID = readString(model, "providerID");
  const variant = readString(model, "variant");
  const revert = readRecord(source, "revert");
  const revertMessageID = revert && readString(revert, "messageID");
  const mapped: Session = {
    id,
    slug: readString(source, "slug") ?? id,
    projectID: readString(source, "projectID") ?? "v2",
    directory: cloudWorkspace ? directory ?? "" : readString(source, "openworkHomeDirectory") ?? readString(source, "directory") ?? readString(location, "directory") ?? directory ?? "",
    title: readString(source, "title") || `New session - ${new Date(created).toISOString()}`,
    version: readString(source, "version") ?? "v2",
    time: mappedTime,
    ...(parentID ? { parentID } : {}),
    ...(providerID && modelID ? {
      model: { providerID, id: modelID, ...(variant ? { variant } : {}) },
    } : {}),
    ...(revertMessageID ? { revert: { messageID: revertMessageID } } : {}),
  };
  const metadata = readRecord(source, "metadata");
  const link = parentID || readRecord(source, "fork") ? null : readSessionLink(metadata?.[SESSION_LINK_METADATA_KEY]);
  const autoRoutes = autoRouterReplyRoutes(metadata?.[AUTO_ROUTER_SESSION_ROUTES_KEY]);
  return Object.assign(mapped, link ? { [SESSION_LINK_METADATA_KEY]: link } : {}, autoRoutes.length ? { [AUTO_ROUTER_SESSION_ROUTES_KEY]: autoRoutes } : {});
}

function messageRole(value: Record<string, unknown>): V2MessageRole {
  const raw = readString(value, "role") ?? readString(value, "type");
  if (raw === "user") return "user";
  if (raw === "system" || raw === "synthetic" || raw === "compaction" || raw === "idle") return "system";
  return "assistant";
}

function parseToolInput(value: unknown, tool?: string): Record<string, unknown> {
  if (isRecord(value)) {
    return tool === "subagent" && typeof value.agent === "string"
      ? { subagent_type: value.agent, ...value }
      : value;
  }
  if (typeof value !== "string" || value === "") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parseToolInput(parsed, tool) : {};
  } catch {
    return {};
  }
}

function compatibleToolName(tool: string): string {
  return tool === "shell" ? "bash" : tool === "subagent" ? "task" : tool;
}

function toolMetadata(
  tool: string,
  metadata: Record<string, unknown>,
  parentSessionID: string,
  messageID: string,
  callID: string,
  associations: TaskSessionAssociations,
): Record<string, unknown> {
  if (tool === "execute" && !Array.isArray(metadata.toolCalls) && Array.isArray(metadata.openworkToolDetails)) {
    return { ...metadata, toolCalls: metadata.openworkToolDetails.flatMap((detail) => isRecord(detail) && typeof detail.tool === "string"
      ? [{ tool: detail.tool, status: detail.status, ...(detail.input === undefined ? {} : { input: detail.input }) }] : []) };
  }
  if (tool !== "subagent") return metadata;
  const explicit = readString(metadata, "sessionId")?.trim() || readString(metadata, "sessionID")?.trim();
  if (explicit) rememberTaskSession(associations, parentSessionID, messageID, callID, explicit);
  const childSessionID = explicit
    ?? associations.byCall.get(taskSessionAssociationKey(parentSessionID, messageID, callID));
  return childSessionID ? { ...metadata, sessionId: childSessionID } : metadata;
}

function toolAttachments(
  content: unknown,
  callID: string,
  messageID: string,
  sessionID: string,
): { attachments?: FilePart[] } {
  if (!Array.isArray(content)) return {};
  const attachments: FilePart[] = [];
  for (const item of content) {
    if (!isRecord(item) || item.type !== "file") continue;
    const url = readString(item, "uri");
    const mime = readString(item, "mime");
    if (url === undefined || mime === undefined) continue;
    const filename = readString(item, "name");
    attachments.push({
      id: `${callID}:file:${attachments.length}`,
      messageID,
      sessionID,
      type: "file",
      url,
      mime,
      ...(filename === undefined ? {} : { filename }),
    });
  }
  return attachments.length > 0 ? { attachments } : {};
}

function toolPartMetadata(tool: string): Pick<ToolPart, "metadata"> {
  return tool === "execute" ? { metadata: { openworkV2CodeMode: true } } : {};
}

function toolOutput(value: unknown, result?: unknown): string {
  if (Array.isArray(value)) {
    const text = value.flatMap((item) => {
      if (!isRecord(item) || readString(item, "type") !== "text") return [];
      const content = readString(item, "text");
      return content === undefined ? [] : [content];
    });
    if (text.length > 0) return text.join("\n");
  }
  if (typeof result === "string") return result;
  if (result === undefined) return "";
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function scriptErrorMessage(text: string, depth = 0): string | null {
  if (depth > 3) return null;
  const start = text.indexOf("{");
  if (start < 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  for (const key of ["message", "error"]) {
    const value = readString(parsed, key);
    if (!value) continue;
    const inner = value.includes("{") ? scriptErrorMessage(value, depth + 1) : null;
    if (inner) return inner;
    if (key === "message" && !value.trim().startsWith("{")) return value.trim();
  }
  return null;
}

function appEntriesFromScript(calls: unknown, output: unknown): Record<string, unknown>[] {
  if (!Array.isArray(calls)) return [];
  const appCalls = calls.filter((call): call is Record<string, unknown> => isRecord(call)
    && /[._](?:prepare_app|create_app|update_app)$/.test(readString(call, "tool") ?? ""));
  if (appCalls.length === 0) return [];
  const text = typeof output === "string" ? output : "";
  const failures = appCalls.filter((call) => readString(call, "status") === "error").length;
  return appCalls.map((call) => {
    const tool = (readString(call, "tool") ?? "").replace(/\.([^.]*)$/, "_$1");
    const input = readRecord(call, "input") ?? {};
    if (readString(call, "status") === "completed") return { tool, input, status: "completed", output: { unrecorded: true } };
    return { tool, input, status: "error", error: (failures === 1 ? scriptErrorMessage(text) : null) ?? "The App step failed. See the script result." };
  });
}

export function codeModeConnectionParts(part: ToolPart): ToolPart[] {
  if (part.metadata?.openworkV2CodeMode !== true || !("metadata" in part.state) || !("time" in part.state)) return [];
  const { metadata } = part.state;
  const appTool = (tool: string) => /_(?:search_capabilities|prepare_app|create_app|update_app)$/.test(tool);
  const appCallId = (tool: string, index: number) => `${part.callID}:app:${tool}:${index}`;
  if (part.state.status === "running" || part.state.status === "error") {
    const outerError = part.state.status === "error" ? part.state.error : null;
    const startedAt = part.state.time.start;
    const calls = metadata?.toolCalls;
    if (!Array.isArray(calls)) return [];
    const occurrences = new Map<string, number>();
    return calls.flatMap((call): ToolPart[] => {
      if (!isRecord(call)) return [];
      const tool = readString(call, "tool")?.replace(/\.([^.]*)$/, "_$1");
      if (!tool || !appTool(tool)) return [];
      const index = occurrences.get(tool) ?? 0;
      occurrences.set(tool, index + 1);
      const callID = appCallId(tool, index);
      const base = { id: callID, callID, messageID: part.messageID, sessionID: part.sessionID, type: "tool" as const, tool };
      if (outerError && (call.status === "error" || call.status === "running")) return [{ ...base, state: { status: "error", input: readRecord(call, "input") ?? {}, error: readString(call, "error") ?? outerError ?? "The MCP call failed. See the Code Mode result.", metadata: {}, time: { start: startedAt, end: part.state.status === "error" ? part.state.time.end : startedAt } } }];
      if (call.status !== "running") return [];
      return [{ ...base, state: { status: "running", input: readRecord(call, "input") ?? {}, title: tool, metadata: {}, time: { start: startedAt } } }];
    });
  }
  if (part.state.status !== "completed") return [];
  const time = part.state.time;
  const recorded = metadata?.openworkMcpResults;
  const entries = Array.isArray(recorded) && recorded.length > 0
    ? recorded
    : appEntriesFromScript(metadata?.toolCalls, part.state.output);
  if (entries.length === 0) return [];
  const occurrences = new Map<string, number>();
  return entries.flatMap((entry, index): ToolPart[] => {
    if (!isRecord(entry)) return [];
    const tool = readString(entry, "tool");
    if (!tool) return [];
    const occurrence = occurrences.get(tool) ?? 0;
    occurrences.set(tool, occurrence + 1);
    const callID = appTool(tool) ? appCallId(tool, occurrence) : `${part.callID}:mcp:${index}`;
    const base = { id: callID, messageID: part.messageID, sessionID: part.sessionID, type: "tool" as const, callID, tool };
    const input = readRecord(entry, "input") ?? {};
    const status = readString(entry, "status");
    if (status === "completed") {
      const result = isRecord(entry.output) && Array.isArray(entry.output.content) ? entry.output : null;
      const output = result ? toolOutput(result.content, result.structuredContent) : toolOutput(undefined, entry.output);
      return [{ ...base, state: { status, input, output, title: tool, time,
        metadata: { openworkMcpResult: result ?? { content: [{ type: "text", text: output }], structuredContent: entry.output, ...(isRecord(entry.output) && isRecord(entry.output.launch) ? { _meta: { "openwork/mcpApp": entry.output.launch } } : {}) } } } }];
    }
    const error = readString(entry, "error");
    return status === "error" && error ? [{ ...base, state: { status, input, error, metadata: {}, time } }] : [];
  });
}

function cloudArtifactLaunch(metadata: Record<string, unknown>) {
  const launch = readRecord(metadata, "openwork/mcpApp");
  const resourceUri = readString(launch, "resourceUri");
  const artifact = resourceUri && parseMcpAppResourceUri(resourceUri);
  const input = readRecord(readRecord(launch, "arguments"), "input");
  if (!launch || !artifact || !resourceUri || launch.connectionId !== artifact.appId || launch.toolName !== MCP_APP_LAUNCH_TOOL_NAME || !input) return null;
  return { connectionId: artifact.appId, resourceUri, toolName: MCP_APP_LAUNCH_TOOL_NAME, arguments: { input } };
}

function completedV2ToolState(
  tool: string,
  state: Record<string, unknown>,
  fields: { input: Record<string, unknown>; title: string; metadata: Record<string, unknown>; time: { start: number; end: number } },
  cloudChat: boolean,
): Extract<ToolPart["state"], { status: "completed" | "error" }> {
  const output = toolOutput(state.content, state.result);
  const { metadata, input, time } = fields;
  if (cloudChat && /^(?:create_app|update_app|execute_capability)$/.test(tool)) {
    const result = readRecord(state, "result");
    if (state.isError === true || metadata.isError === true || result?.isError === true) {
      const message = toolOutput(state.content ?? result?.content, state.error ?? result?.error) || output;
      return { status: "error", input, metadata, time, error: message || "The OpenWork tool reported an error." };
    }
    const launch = cloudArtifactLaunch(metadata);
    if (launch) return {
      ...fields, status: "completed", output,
      metadata: { ...metadata, openworkMcpResult: {
        content: [{ type: "text", text: output }],
        _meta: { "openwork/mcpApp": launch, "openwork/cloudArtifact": true },
      } },
    };
  }
  return { ...fields, status: "completed", output };
}

function mapV2ToolPart(
  value: Record<string, unknown>,
  messageID: string,
  sessionID: string,
  messageCreated: number,
  taskSessions: TaskSessionAssociations,
  cloudChat: boolean,
): ToolPart | null {
  const callID = readString(value, "callID") ?? readString(value, "id");
  const sourceTool = readString(value, "tool") ?? readString(value, "name");
  const state = readRecord(value, "state");
  const status = readString(state, "status");
  if (!callID || !sourceTool || !state) return null;
  const tool = compatibleToolName(sourceTool);
  const input = parseToolInput(state.input, sourceTool);
  const time = readRecord(value, "time");
  const created = readNumber(time, "created") ?? messageCreated;
  const start = readNumber(time, "ran") ?? created;
  const end = readNumber(time, "completed") ?? start;
  const title = readString(state, "title") ?? tool;
  const metadata = toolMetadata(sourceTool, readRecord(state, "metadata") ?? {}, sessionID, messageID, callID, taskSessions);
  if (sourceTool === "execute") {
    const call = { sessionID, messageID, callID };
    if (status === "running" && Array.isArray(metadata.toolCalls)) {
      writeLiveSteps(taskSessions.scope, call, metadata.toolCalls);
    } else if (status === "running") {
      const steps = readLiveSteps(taskSessions.scope, call);
      if (steps) metadata.toolCalls = steps;
    } else if (status === "completed" || status === "error") {
      writeLiveSteps(taskSessions.scope, call, null);
    }
  }
  const base: Omit<ToolPart, "state"> = {
    id: callID,
    messageID,
    sessionID,
    type: "tool",
    callID,
    tool,
    ...toolPartMetadata(sourceTool),
  };

  if (status === "pending" || status === "streaming") {
    const raw = typeof state.input === "string" ? state.input : "";
    return { ...base, state: { status: "pending", input, raw } };
  }
  if (status === "running") {
    return { ...base, state: { status, input, title, metadata, time: { start } } };
  }
  if (status === "completed") {
    const completed = completedV2ToolState(sourceTool, state, { input, title, metadata, time: { start, end } }, cloudChat);
    return { ...base, state: completed.status === "completed"
      ? { ...completed, ...toolAttachments(state.content, callID, messageID, sessionID) }
      : completed };
  }
  if (status === "error") {
    return {
      ...base,
      state: {
        status,
        input,
        error: errorMessage(state.error ?? state.result),
        metadata,
        time: { start, end },
      },
    };
  }
  return null;
}

function mapV2MessageParts(
  value: Record<string, unknown>,
  messageID: string,
  sessionID: string,
  messageCreated: number,
  taskSessions: TaskSessionAssociations,
  cloudChat: boolean,
): Part[] {
  if (Array.isArray(value.content)) {
    const ordinals = { text: 0, reasoning: 0 };
    return value.content.flatMap<Part>((entry) => {
      if (!isRecord(entry)) return [];
      const kind = readString(entry, "type");
      if (kind === "text" || kind === "reasoning") {
        const ordinal = ordinals[kind]++;
        const text = readString(entry, "text");
        const time = readRecord(entry, "time");
        const end = readNumber(time, "completed");
        return text === undefined ? [] : [{
          id: textPartID(messageID, kind, ordinal),
          messageID,
          sessionID,
          text,
          ...(kind === "reasoning" ? {
            type: kind,
            time: {
              start: readNumber(time, "created") ?? messageCreated,
              ...(end === undefined ? {} : { end }),
            },
          } : { type: kind }),
        }];
      }
      if (readString(entry, "type") === "tool") {
        const part = mapV2ToolPart(entry, messageID, sessionID, messageCreated, taskSessions, cloudChat);
        return part ? [part, ...codeModeConnectionParts(part)] : [];
      }
      return [];
    });
  }
  const text = readString(value, "text");
  return text === undefined ? [] : [{
    id: `${messageID}:0`,
    messageID,
    sessionID,
    type: "text",
    text,
  }];
}

function mapV2ReplyModel(value: Record<string, unknown>) {
  const model = readRecord(value, "model");
  const modelID = readString(value, "modelID") ?? readString(model, "id") ?? readString(model, "modelID");
  const providerID = readString(value, "providerID") ?? readString(model, "providerID");
  const variant = readString(model, "variant");
  const resolved = readRecord(value, "resolvedModel");
  const resolvedID = readString(resolved, "modelID") ?? readString(resolved, "id") ?? readString(value, "resolvedModelID");
  const resolvedProviderID = readString(resolved, "providerID") ?? readString(value, "resolvedProviderID");
  const name = readString(resolved, "name");
  return {
    ...(modelID ? { modelID } : {}),
    ...(providerID ? { providerID } : {}),
    ...(modelID && providerID ? { model: { id: modelID, providerID, ...(variant ? { variant } : {}) } } : {}),
    ...(resolvedID ? { resolvedModel: { id: resolvedID, ...(resolvedProviderID ? { providerID: resolvedProviderID } : {}), ...(name ? { name } : {}) } } : {}),
  };
}

function mapV2ReplyUsage(value: Record<string, unknown>) {
  const tokens = readRecord(value, "tokens");
  const cache = readRecord(tokens, "cache");
  const number = (record: unknown, key: string) => {
    const result = readNumber(record, key);
    return result !== undefined && Number.isFinite(result) && result >= 0 ? result : undefined;
  };
  const cost = number(value, "cost");
  return {
    ...(tokens ? { tokens: { input: number(tokens, "input"), output: number(tokens, "output"),
      reasoning: number(tokens, "reasoning"), ...(cache ? { cache: { read: number(cache, "read"), write: number(cache, "write") } } : {}),
    } } : {}),
    ...(cost === undefined ? {} : { cost }),
  };
}

export function mapV2UserPart(part: Part): Part[] {
  if (part.type !== "text") return [part];
  const { segments, context, attachments } = splitV2Prompt(part.text);
  if (!context && !segments.some((segment) => segment.kind !== "text")) return [part];
  const unplaced: PromptAttachment[] = [...attachments];
  let count = 0;
  const nextId = () => (count++ === 0 ? part.id : `${part.id}:${count - 1}`);
  const words = segments.flatMap((segment): Part[] => {
    if (segment.kind === "pasted") return [{ ...part, id: nextId(), text: segment.text, metadata: { openworkPastedText: true } }];
    if (segment.kind === "text") {
      return decodeSentWords(segment.text, context).map((piece): Part => {
        if (typeof piece === "string") return { ...part, id: nextId(), text: piece };
        if (piece.kind === "agent") {
          return { id: nextId(), sessionID: part.sessionID, messageID: part.messageID, type: "agent", name: piece.name };
        }
        if (piece.kind === "file") return { ...part, id: nextId(), text: mentionText(piece.path), metadata: { openworkFileMention: piece.path } };
        return { ...part, id: nextId(), text: composerPillText(piece.pill), metadata: composerPillTextMetadata(piece.pill) };
      });
    }
    const at = unplaced.findIndex((item) => item.filename === segment.filename);
    const placed = at < 0 ? [] : unplaced.splice(at, 1);
    return [{ ...part, id: nextId(), text: "", synthetic: true, ...(placed.length ? { metadata: { openworkAttachments: placed } } : {}) }];
  });
  return context === null ? words : [...words, {
    ...part,
    id: `${part.id}:context`,
    text: context,
    synthetic: true,
    ...(unplaced.length ? { metadata: { openworkAttachments: unplaced } } : {}),
  }];
}

const v2FileInfoSchema = z.object({
  name: z.string().min(1).max(CLOUD_CHAT_MAX_PATH_LENGTH).refine((name) => name.split("/").every((segment) => (
    segment.trim() !== "" && segment !== "." && segment !== ".." &&
    !/[\\<>:"|?*\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(segment)
  ))),
  mime: z.string().max(255)
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i)
    .toLowerCase(),
});
const v2CloudFilesSchema = z.array(v2FileInfoSchema).max(CLOUD_CHAT_MAX_FILES);
const v2StoredCloudFilesSchema = z.array(v2FileInfoSchema.nullable()).max(CLOUD_CHAT_MAX_FILES);

function mapV2CloudUserFiles(value: Record<string, unknown>, messageID: string, sessionID: string): FilePart[] {
  if (!cloudChatSessionIdSchema.safeParse(sessionID).success || !cloudRunSchema.shape.messageId.safeParse(messageID).success) return [];
  const files = v2CloudFilesSchema.safeParse(value.files).data;
  if (!files?.length) return [];
  const originals = v2StoredCloudFilesSchema.safeParse(readRecord(value, "metadata")?.openworkStoredFiles).data;
  return files.flatMap((file, index): FilePart[] => {
    const original = originals?.[index];
    const info = cloudChatStoredFileInfoSchema.safeParse(original?.name === file.name ? original : file);
    if (!info.success) return [];
    return [{
      type: "file",
      id: `${messageID}:file:${String(index).padStart(2, "0")}`,
      messageID,
      sessionID,
      filename: cloudChatStoredFileName(info.data),
      mime: info.data.mime,
      url: `openwork-cloud-file:${sessionID}/${messageID}/${index}`,
    }];
  });
}

function backgroundShellNoticeMessage(id: string, sessionID: string, created: number, notice: BackgroundShellNotice): V2MappedMessage {
  return noticeMessage(id, sessionID, created, backgroundShellNoticeLabel(notice), { [BACKGROUND_SHELL_NOTICE_KEY]: notice });
}

function subagentNoticeMessage(id: string, sessionID: string, created: number, notice: SubagentNotice): V2MappedMessage {
  return noticeMessage(id, sessionID, created, subagentNoticeLabel(notice), { [SUBAGENT_NOTICE_KEY]: notice });
}

function noticeMessage(id: string, sessionID: string, created: number, text: string, metadata: Record<string, unknown>): V2MappedMessage {
  return {
    info: { id, sessionID, role: "system", time: { created } },
    parts: [{ id: `${id}:0`, messageID: id, sessionID, type: "text", text, metadata }],
  };
}

function completionNoticeMessage(id: string, sessionID: string, created: number, payload: unknown): V2MappedMessage | null {
  const shell = readBackgroundShellCompletion(payload);
  if (shell) return backgroundShellNoticeMessage(id, sessionID, created, shell);
  const subagent = readSubagentCompletion(payload);
  return subagent ? subagentNoticeMessage(id, sessionID, created, subagent) : null;
}

function mapV2ShellMessage(
  value: Record<string, unknown>,
  id: string,
  sessionID: string,
  created: number,
  completed: number | undefined,
): V2MappedMessage | null {
  if (readString(value, "type") !== "shell" || readRecord(value, "metadata")?.background === true) return null;
  const command = readString(value, "command");
  if (command === undefined) return null;
  const callID = readString(value, "shellID") ?? id;
  const status = readString(value, "status");
  const output = readString(readRecord(value, "output"), "output") ?? "";
  const exit = readNumber(value, "exit");
  const input = { command };
  const metadata = { output, ...(exit === undefined ? {} : { exit }) };
  const end = completed ?? created;
  const state: ToolPart["state"] = status === "running"
    ? { status: "running", input, title: "bash", metadata, time: { start: created } }
    : status === "killed" || status === "timeout"
      ? { status: "error", input, error: status === "timeout" ? "Command timed out" : "Command cancelled", metadata, time: { start: created, end } }
      : { status: "completed", input, output, title: "bash", metadata, time: { start: created, end } };
  return {
    info: { id, sessionID, role: "assistant", time: { created, ...(completed === undefined ? {} : { completed }) } },
    parts: [{ id: callID, messageID: id, sessionID, type: "tool", callID, tool: "bash", state }],
  };
}

function mapV2Message(
  value: unknown,
  sessionID: string,
  taskSessions: TaskSessionAssociations = taskSessionAssociations(null),
  cloudChat = false,
): V2MappedMessage | null {
  if (!isRecord(value)) return null;
  if (messageRole(value) === "system") {
    const id = readString(value, "id") ?? readString(value, "messageID");
    if (!id) return null;
    const created = readNumber(readRecord(value, "time"), "created") ?? readNumber(value, "timestamp") ?? 0;
    return completionNoticeMessage(id, readString(value, "sessionID") ?? sessionID, created, value);
  }
  const id = readString(value, "id") ?? readString(value, "messageID");
  if (!id) return null;
  const time = readRecord(value, "time");
  const created = readNumber(time, "created") ?? readNumber(value, "timestamp") ?? 0;
  const completed = readNumber(time, "completed");
  const resolvedSessionID = readString(value, "sessionID") ?? sessionID;
  const shell = mapV2ShellMessage(value, id, resolvedSessionID, created, completed);
  if (shell) return shell;
  const role = messageRole(value);
  const nativeParts = mapV2MessageParts(value, id, resolvedSessionID, created, taskSessions, cloudChat);
  const userFiles = role === "user" && cloudChat ? mapV2CloudUserFiles(value, id, resolvedSessionID) : [];
  const parts = role === "user" ? nativeParts.flatMap(mapV2UserPart) : nativeParts;
  const blank = userFiles.length > 0 && nativeParts.every((part) => part.type === "text" && !part.text.trim());
  const rawError = readRecord(value, "error");
  const error = readString(rawError, "type") === "aborted" ? undefined : rawError;
  return {
    info: {
      id,
      sessionID: resolvedSessionID,
      role,
      time: {
        created,
        ...(completed === undefined ? {} : { completed }),
      },
      ...(role === "assistant" ? { ...mapV2ReplyModel(value), finish: readString(value, "finish") } : {}),
      ...(role === "assistant" ? mapV2ReplyUsage(value) : {}),
      ...(role === "assistant" && error
        ? { error: mapV2SessionError(error) }
        : {}),
      ...(role === "assistant" && rawError && !error ? { stopped: true as const } : {}),
    },
    parts: userFiles.length > 0 ? [...(blank ? [] : parts), ...userFiles] : parts,
  };
}

function mapV2Permission(value: unknown): PermissionV2Request | null {
  if (!isRecord(value)) return null;
  const id = readString(value, "id");
  const sessionID = readSessionID(value);
  const action = readString(value, "action");
  if (!id || !sessionID || !action || !Array.isArray(value.resources)) return null;
  const save = Array.isArray(value.save) ? stringArray(value.save) : undefined;
  const rawMetadata = readRecord(value, "metadata");
  const message = readString(value, "message");
  const metadata = rawMetadata || message
    ? { ...(rawMetadata ?? {}), ...(message ? { message } : {}) }
    : undefined;
  const rawSource = readRecord(value, "source");
  const sourceMessageID = readString(rawSource, "messageID");
  const sourceCallID = readString(rawSource, "callID") ?? readString(rawSource, "id");
  const source: PermissionV2Request["source"] = readString(rawSource, "type") === "tool" && sourceMessageID && sourceCallID
    ? { type: "tool", messageID: sourceMessageID, callID: sourceCallID }
    : undefined;
  return {
    id,
    sessionID,
    action,
    resources: stringArray(value.resources),
    ...(save ? { save } : {}),
    ...(metadata ? { metadata } : {}),
    ...(source ? { source } : {}),
  };
}

function mapV2PermissionToLegacy(permission: PermissionV2Request): PermissionRequest {
  return {
    id: permission.id,
    sessionID: permission.sessionID,
    permission: permission.action,
    patterns: permission.resources,
    metadata: { ...(permission.metadata ?? {}), action: permission.action },
    always: permission.save ?? [],
    ...(permission.source
      ? { tool: { messageID: permission.source.messageID, callID: permission.source.callID } }
      : {}),
  };
}

function modelStatus(value: unknown): Model["status"] {
  return value === "alpha" || value === "beta" || value === "deprecated" || value === "active"
    ? value
    : "active";
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function mapV2Model(value: unknown, local = false): Model | null {
  if (!isRecord(value)) return null;
  const id = readString(value, "id");
  const providerID = readString(value, "providerID");
  if (!id || !providerID) return null;
  const rawApi = readRecord(value, "api");
  const rawCapabilities = readRecord(value, "capabilities");
  const rawLimit = readRecord(value, "limit");
  const rawTime = readRecord(value, "time");
  const rawCosts = value.cost;
  const firstCost = Array.isArray(rawCosts) && rawCosts.length > 0 && isRecord(rawCosts[0])
    ? rawCosts[0]
    : isRecord(rawCosts)
      ? rawCosts
      : null;
  const rawCacheCost = readRecord(firstCost, "cache");
  const inputCapabilities = stringArray(rawCapabilities?.input);
  const outputCapabilities = stringArray(rawCapabilities?.output);
  const toolcall = rawCapabilities?.tools === true;
  const released = readNumber(rawTime, "released");
  const available = Array.isArray(value.variants) ? value.variants : [];
  const counts = new Map<string, number>();
  let scheduled = 0;
  for (const entry of available) {
    const id = readString(entry, "id");
    if (!id || !reservedEffort(id)) continue;
    if (isPersistentEffort(id)) scheduled++;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const nativePersistent = local && providerID === "openai" && id === "gpt-6.3-astra" &&
    value.enabled !== false && rawCapabilities?.tools !== false && rawCapabilities?.reasoning !== false &&
    available.filter(entry => readString(entry, "id") === "persistent").length === 1;
  const variants = Object.fromEntries(available.flatMap((variant) => {
    const id = readString(variant, "id");
    if (id === "persistent" && (!nativePersistent || !isRecord(variant) || variant.disabled === true ||
        readRecord(variant, "settings")?.reasoningEffort !== "disabled")) return [];
    if (id && reservedEffort(id) && (value.enabled === false || counts.get(id) !== 1)) return [];
    if (isPersistentEffort(id) && (scheduled !== 1 || rawCapabilities?.tools === false || rawCapabilities?.reasoning === false)) return [];
    return id ? [[id, readRecord(variant, "settings") ?? {}]] : [];
  }));
  return {
    id,
    providerID,
    api: {
      id: readString(rawApi, "id") ?? id,
      url: readString(rawApi, "url") ?? "",
      npm: readString(rawApi, "npm") ?? readString(rawApi, "package") ?? "",
    },
    name: readString(value, "name") ?? id,
    variants,
    capabilities: {
      temperature: false,
      reasoning: outputCapabilities.includes("reasoning"),
      attachment: inputCapabilities.some((kind) => kind !== "text"),
      toolcall,
      input: {
        text: inputCapabilities.length === 0 || inputCapabilities.includes("text"),
        audio: inputCapabilities.includes("audio"),
        image: inputCapabilities.includes("image"),
        video: inputCapabilities.includes("video"),
        pdf: inputCapabilities.includes("pdf"),
      },
      output: {
        text: outputCapabilities.length === 0 || outputCapabilities.includes("text"),
        audio: outputCapabilities.includes("audio"),
        image: outputCapabilities.includes("image"),
        video: outputCapabilities.includes("video"),
        pdf: outputCapabilities.includes("pdf"),
      },
      interleaved: false,
    },
    cost: {
      input: readNumber(firstCost, "input") ?? 0,
      output: readNumber(firstCost, "output") ?? 0,
      cache: {
        read: readNumber(rawCacheCost, "read") ?? 0,
        write: readNumber(rawCacheCost, "write") ?? 0,
      },
    },
    limit: {
      context: readNumber(rawLimit, "context") ?? 0,
      output: readNumber(rawLimit, "output") ?? 0,
      ...(readNumber(rawLimit, "input") === undefined ? {} : { input: readNumber(rawLimit, "input") }),
    },
    status: modelStatus(value.status),
    options: {},
    headers: {},
    release_date: released === undefined ? "" : new Date(released).toISOString(),
  };
}

export function mapV2Agent(value: unknown): Agent | null {
  if (!isRecord(value)) return null;
  const id = readString(value, "id");
  if (!id) return null;
  const mode = readString(value, "mode");
  if (mode !== "subagent" && mode !== "primary" && mode !== "all") return null;
  const description = readString(value, "description");
  const color = readString(value, "color");
  return {
    name: id,
    mode,
    hidden: value.hidden === true,
    permission: [],
    options: id.startsWith(PLUGIN_AGENT_PREFIX) ? { displayName: readString(value, "name") } : {},
    ...(description ? { description } : {}),
    ...(color ? { color } : {}),
  };
}

function mapDefaultModels(value: unknown): Record<string, string> {
  const data = responseData(value);
  const defaults: Record<string, string> = {};
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!isRecord(item)) continue;
      const providerID = readString(item, "providerID");
      const modelID = readString(item, "modelID") ?? readString(item, "id");
      if (providerID && modelID) defaults[providerID] = modelID;
    }
    return defaults;
  }
  if (!isRecord(data)) return defaults;
  const providerID = readString(data, "providerID");
  const modelID = readString(data, "modelID") ?? readString(data, "id");
  if (providerID && modelID) defaults[providerID] = modelID;
  for (const [key, item] of Object.entries(data)) {
    if (typeof item === "string") defaults[key] = item;
  }
  return defaults;
}

export function readManagedGatewayUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch { return null; }
}

type VerifiedBridgeRoute = { scope: ReturnType<typeof readGatewayUsageScope>; route: URL; requestUrl: string };
const bridgeRoutes = new WeakMap<object, VerifiedBridgeRoute>();

export function rememberVerifiedGatewayBridge(error: object, binding: VerifiedBridgeRoute) {
  if (binding.scope === readGatewayUsageScope()) bridgeRoutes.set(error, binding);
}

export function readVerifiedGatewayBridge(error: unknown): VerifiedBridgeRoute | undefined {
  const binding = error && typeof error === "object" ? bridgeRoutes.get(error) : undefined;
  return binding?.scope === readGatewayUsageScope() ? binding : undefined;
}

type BudgetReceipt = { providerId: string; url: string; mac: string; nonce: string };
const budgetReceipts = new WeakMap<object, BudgetReceipt>();

export function mapV2SessionError(value: unknown): UnknownError | ApiError {
  const data = readRecord(value, "data") ?? value;
  const { status: statusCode, statusSource, transportCode } = providerFailureEvidence(value, { native: true });
  const responseBody = readString(data, "responseBody") ?? readString(value, "responseBody")
    ?? readString(readRecord(data, "response"), "body") ?? readString(readRecord(value, "response"), "body");
  if (statusCode !== null) {
    const metadata = inferenceErrorTransportMetadata(value);
    if (statusSource !== "error") metadata.httpStatusSource = statusSource;
    if (statusCode === 200 && transportCode) metadata.transportCode = transportCode;
    if (!responseBody && (statusCode === 401 || statusCode === 403)) {
      const code = providerKeyErrorCode(readString(data, "code") ?? readString(readRecord(data, "error"), "code")
        ?? readString(value, "code") ?? readString(readRecord(value, "error"), "code"));
      if (code) metadata.providerKeyErrorCode = code;
    }
    const rawHeaders = readRecord(data, "responseHeaders");
    const responseHeaders: Record<string, string> = {};
    for (const [key, header] of Object.entries(rawHeaders ?? {})) {
      if (typeof header === "string") responseHeaders[key] = header;
    }
    let body = responseBody;
    let receipt: BudgetReceipt | undefined;
    if (statusCode === 429 && body && body.length <= 16_384 && body.includes('"openwork_transport"')) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (isRecord(parsed) && "openwork_transport" in parsed) {
          const { openwork_transport: transport, ...rest } = parsed;
          const quota = readRecord(rest, "error");
          if (isRecord(transport) && quota?.code === PROVIDER_BUDGET_ERROR_CODE && quota.type === "usage_limit_error"
            && quota.source === "openwork_gateway" && quota.adapter === GATEWAY_QUOTA_ADAPTER && quota.provider_id === transport.providerId
            && typeof transport.url === "string" && transport.url.length <= 1024 && typeof transport.mac === "string"
            && /^[a-f0-9]{64}$/.test(transport.mac) && typeof transport.nonce === "string" && /^[a-f0-9]{24}$/.test(transport.nonce)
            && typeof transport.providerId === "string") {
            receipt = { providerId: transport.providerId, url: transport.url, mac: transport.mac, nonce: transport.nonce };
          }
          body = JSON.stringify(rest);
        }
      } catch {}
    }
    const mapped: ApiError = { name: "APIError", data: {
      message: errorMessage(data), statusCode, responseBody: body, responseHeaders, ...(Object.keys(metadata).length ? { metadata } : {}),
      isRetryable: isRecord(data) && data.isRetryable === true,
    } };
    if (receipt && Object.entries(responseHeaders).every(([name, value]) => {
      switch (name.toLowerCase()) {
        case "retry-after": return false;
        case "x-openwork-error-code": return value === PROVIDER_BUDGET_ERROR_CODE;
        case "x-openwork-usage-state": return value === "blocked";
        case "x-should-retry": return value === "false";
        default: return true;
      }
    })) budgetReceipts.set(mapped, receipt);
    return mapped;
  }
  if (transportCode) {
    const message = readString(data, "message") ?? readString(value, "message") ?? "Provider connection failed";
    const failure = { message, code: transportCode };
    return { name: "UnknownError", data: failure };
  }
  return { name: "UnknownError", data: { message: errorMessage(value) } };
}

function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    const direct = readString(value, "message");
    if (direct) return direct;
    if ("error" in value) return errorMessage(value.error);
  }
  try {
    return JSON.stringify(value) || "OpenCode v2 execution failed.";
  } catch {
    return "OpenCode v2 execution failed.";
  }
}

function textPartID(messageID: string, kind: "text" | "reasoning", ordinal: number): string {
  return kind === "text" ? `${messageID}:${ordinal}` : `${messageID}:reasoning:${ordinal}`;
}

function streamKey(
  properties: Record<string, unknown>,
  sessionID: string,
  messageID: string,
  kind: "text" | "reasoning",
): string {
  const explicit = readString(properties, `${kind}ID`) ?? readString(properties, `${kind}Id`);
  if (explicit !== undefined) return JSON.stringify([sessionID, kind, "id", explicit]);
  const ordinal = readNumber(properties, "ordinal");
  return JSON.stringify([sessionID, kind, messageID, ordinal]);
}

function resolveTextStream(
  properties: Record<string, unknown>,
  state: V2EventTranslationState,
  kind: "text" | "reasoning",
): TextStream | null {
  const sessionID = readSessionID(properties);
  const messageID = readMessageID(properties);
  const hasMessageID = "assistantMessageID" in properties || "messageID" in properties || "messageId" in properties;
  const explicitKey = streamKey(properties, sessionID, messageID, kind);
  const byExplicitKey = state.streams.get(explicitKey);
  if (byExplicitKey) {
    if (hasMessageID && byExplicitKey.messageID !== messageID) return null;
    if ("ordinal" in properties && byExplicitKey.ordinal !== properties.ordinal) return null;
    return byExplicitKey;
  }
  if (hasMessageID || "ordinal" in properties || `${kind}ID` in properties || `${kind}Id` in properties) return null;
  const latestKey = sessionID ? state.latestStreamKeyBySession.get(JSON.stringify([sessionID, kind])) : undefined;
  if (latestKey) return state.streams.get(latestKey) ?? null;
  return null;
}

function readToolCallID(value: Record<string, unknown>): string {
  return readString(value, "callID") ?? readString(value, "id") ?? "";
}

function toolStreamKey(sessionID: string, callID: string): string {
  return JSON.stringify([sessionID, callID]);
}

function resolveToolStream(
  properties: Record<string, unknown>,
  state: V2EventTranslationState,
): ToolStream | null {
  const sessionID = readSessionID(properties);
  const callID = readToolCallID(properties);
  if (!sessionID || !callID) return null;
  const stream = state.tools.get(toolStreamKey(sessionID, callID));
  const messageID = readMessageID(properties);
  if (stream && messageID && stream.messageID !== messageID) return null;
  return stream ?? null;
}

function toolEventTimestamp(value: Record<string, unknown>, properties: Record<string, unknown>): number {
  return readNumber(properties, "timestamp") ?? readNumber(value, "created") ?? Date.now();
}

function refreshMissingV2Message(
  value: Record<string, unknown>,
  properties: Record<string, unknown>,
  state: V2EventTranslationState,
  kind: "text" | "reasoning" | "tool",
): OpencodeEvent[] | null {
  const sessionID = readSessionID(properties);
  const messageID = readMessageID(properties);
  if (!sessionID || !messageID || isRetiredV2Event(state, value, properties)) return null;
  if (kind === "tool"
    ? state.tools.has(toolStreamKey(sessionID, readToolCallID(properties)))
    : state.streams.has(streamKey(properties, sessionID, messageID, kind))) return null;
  return [{ type: "openwork.message.refresh", properties: { sessionID, messageID } }];
}

function recoverV2TextEvent(
  value: Record<string, unknown>,
  properties: Record<string, unknown>,
  state: V2EventTranslationState,
  kind: "text" | "reasoning",
  delta?: string,
): OpencodeEvent[] | null {
  const refresh = refreshMissingV2Message(value, properties, state, kind);
  if (!refresh) return null;
  const ordinal = readNumber(properties, "ordinal");
  if (ordinal === undefined || !Number.isInteger(ordinal) || ordinal < 0) return refresh;
  const sessionID = readSessionID(properties);
  const messageID = readMessageID(properties);
  const partID = textPartID(messageID, kind, ordinal);
  if (delta !== undefined) return [
    { type: "openwork.message.refresh", properties: { sessionID, messageID, partID } },
    { type: "message.part.delta", properties: { sessionID, messageID, partID, field: "text", delta } },
  ];
  const time = toolEventTimestamp(value, properties);
  state.streams.set(streamKey(properties, sessionID, messageID, kind), {
    sessionID, messageID, partID, ordinal, start: time,
  });
  const text = readString(properties, "text");
  if (text === undefined) return refresh;
  return [...refresh, { type: "message.part.updated", properties: { part: {
    id: partID, sessionID, messageID, type: kind, text,
    ...(kind === "reasoning" ? { time: { start: time, end: time } } : {}),
  } } }];
}

function pendingToolPart(stream: ToolStream): ToolPart {
  return {
    id: stream.partID,
    messageID: stream.messageID,
    sessionID: stream.sessionID,
    type: "tool",
    callID: stream.callID,
    tool: compatibleToolName(stream.tool),
    ...toolPartMetadata(stream.tool),
    state: {
      status: "pending",
      input: stream.input,
      raw: stream.raw,
    },
  };
}

function runningToolPart(stream: ToolStream, start: number, taskSessions: TaskSessionAssociations): ToolPart {
  const metadata = toolMetadata(stream.tool, stream.metadata, stream.sessionID, stream.messageID, stream.callID, taskSessions);
  if (stream.tool === "execute") writeLiveSteps(taskSessions.scope, stream, metadata.toolCalls);
  return {
    id: stream.partID,
    messageID: stream.messageID,
    sessionID: stream.sessionID,
    type: "tool",
    callID: stream.callID,
    tool: compatibleToolName(stream.tool),
    ...toolPartMetadata(stream.tool),
    state: {
      status: "running",
      input: stream.input,
      title: compatibleToolName(stream.tool),
      metadata,
      time: { start },
    },
  };
}

function completedToolPart(
  stream: ToolStream,
  properties: Record<string, unknown>,
  end: number,
  taskSessions: TaskSessionAssociations,
  cloudChat: boolean,
): ToolPart {
  const tool = compatibleToolName(stream.tool);
  const completed = completedV2ToolState(stream.tool, properties, {
    input: stream.input, title: tool,
    metadata: toolMetadata(stream.tool, stream.metadata, stream.sessionID, stream.messageID, stream.callID, taskSessions),
    time: { start: stream.start ?? end, end },
  }, cloudChat);
  return {
    id: stream.partID,
    messageID: stream.messageID,
    sessionID: stream.sessionID,
    type: "tool",
    callID: stream.callID,
    tool,
    ...toolPartMetadata(stream.tool),
    state: completed.status === "completed"
      ? { ...completed, ...toolAttachments(properties.content, stream.callID, stream.messageID, stream.sessionID) }
      : completed,
  };
}

function failedToolPart(
  stream: ToolStream,
  properties: Record<string, unknown>,
  end: number,
  taskSessions: TaskSessionAssociations,
): ToolPart {
  return {
    id: stream.partID,
    messageID: stream.messageID,
    sessionID: stream.sessionID,
    type: "tool",
    callID: stream.callID,
    tool: compatibleToolName(stream.tool),
    ...toolPartMetadata(stream.tool),
    state: {
      status: "error",
      input: stream.input,
      error: errorMessage(properties.error ?? properties.result),
      metadata: toolMetadata(stream.tool, stream.metadata, stream.sessionID, stream.messageID, stream.callID, taskSessions),
      time: { start: stream.start ?? end, end },
    },
  };
}

function trackV2Execution(
  state: V2EventTranslationState,
  value: Record<string, unknown>,
  properties: Record<string, unknown>,
): void {
  const sessionID = readSessionID(properties);
  const current = state.executionBySession.get(sessionID) ?? { retired: state.terminalBySession.get(sessionID) };
  const sequence = readNumber(value.durable, "seq");
  const created = readNumber(properties, "timestamp") ?? readNumber(value, "created");
  if (sequence !== undefined) current.sequence = Math.max(current.sequence ?? sequence, sequence);
  if (created !== undefined) current.created = Math.max(current.created ?? created, created);
  current.terminal = false;
  state.executionBySession.set(sessionID, current);
}

function isRetiredV2Event(
  state: V2EventTranslationState,
  value: Record<string, unknown>,
  properties: Record<string, unknown>,
): boolean {
  const sessionID = readSessionID(properties);
  const retired = state.executionBySession.get(sessionID)?.retired ?? state.terminalBySession.get(sessionID);
  const sequence = readNumber(value.durable, "seq");
  if (sequence !== undefined && retired?.sequence !== undefined) return sequence <= retired.sequence;
  const created = readNumber(properties, "timestamp") ?? readNumber(value, "created");
  return created !== undefined && retired?.created !== undefined && created < retired.created;
}

function clearV2SessionTranslation(state: V2EventTranslationState, sessionID: string, deleted = false): void {
  if (!deleted) {
    if (!state.executionBySession.get(sessionID)?.terminal) return;
    for (const stream of state.streams.values()) {
      if (stream.sessionID === sessionID && stream.text !== undefined) return;
    }
    for (const stream of state.tools.values()) {
      if (stream?.sessionID === sessionID) return;
    }
  }
  const prefix = `${JSON.stringify([sessionID]).slice(0, -1)},`;
  for (const map of [state.streams, state.tools, state.latestStreamKeyBySession, state.nextOrdinalByMessage]) {
    for (const key of map.keys()) {
      if (key.startsWith(prefix)) map.delete(key);
    }
  }
  state.executionBySession.delete(sessionID);
}

export function createV2EventTranslationState(cloudChat = false): V2EventTranslationState {
  return {
    cloudChat,
    streams: new Map(),
    tools: new Map(),
    latestStreamKeyBySession: new Map(),
    nextOrdinalByMessage: new Map(),
    executionBySession: new Map(),
    terminalBySession: new Map(),
    unknownTypes: new Set(),
    taskSessions: taskSessionAssociations(null),
  };
}

function updateToolStreamMetadata(stream: ToolStream, properties: Record<string, unknown>): void {
  const metadata = readRecord(properties, "metadata") ?? readRecord(properties, "structured");
  if (!metadata) return;
  const previous = stream.metadata;
  if (stream.tool !== "execute") { stream.metadata = metadata; return; }
  stream.metadata = { ...previous, ...metadata };
  for (const key of ["toolCalls", "openworkToolDetails"]) {
    const oldCalls = previous[key];
    const newCalls = metadata[key];
    if (!Array.isArray(oldCalls) || !Array.isArray(newCalls)) continue;
    stream.metadata[key] = Array.from({ length: Math.max(oldCalls.length, newCalls.length) }, (_, ordinal) => {
      const old = oldCalls[ordinal];
      const next = newCalls[ordinal];
      if (!isRecord(old)) return next;
      if (!isRecord(next)) return old;
      if (old.tool !== next.tool || (key === "openworkToolDetails"
        && (old.invocationId !== next.invocationId || old.ordinal !== next.ordinal))) return old;
      if ((old.status === "completed" || old.status === "error") && next.status === "running") return old;
      return { ...old, ...next };
    });
  }
}

export function translateV2Event(
  value: unknown,
  state: V2EventTranslationState,
  durableInbox = false,
): OpencodeEvent[] | null {
  if (!isRecord(value)) return null;
  const type = readString(value, "type");
  if (!type) return null;
  const properties = eventProperties(value);
  const sessionID = readSessionID(properties);

  if (type === "session.compaction.started" || type === "session.compaction.delta"
    || type === "session.compaction.ended" || type === "session.compaction.failed") {
    return sessionID ? [{ type, properties: { sessionID } }] : null;
  }

  if (type === SESSION_JOB_UPDATED) {
    const info = readRecord(properties, "info");
    const owner = readString(info, "sessionID");
    if (!owner) return null;
    const jobId = readString(info, "id");
    const status = readString(info, "status");
    return [{ type, properties: { sessionID: owner, ...(jobId && status ? { info } : {}) } }];
  }

  if (type === "session.shell.started" || type === "session.shell.ended") {
    return sessionID && readRecord(readRecord(properties, "shell"), "metadata")?.background !== true
      ? [{ type: "openwork.message.refresh", properties: { sessionID } }]
      : null;
  }

  if (type === "session.moved") {
    const home = readString(readRecord(value, "location") ?? {}, "directory");
    return sessionID && home ? [{ type: "session.updated", properties: {
      info: { id: sessionID, directory: home },
    } }] : null;
  }

  if (type === SHELL_CREATED_EVENT) {
    const info = readRecord(properties, "info");
    return info && readEngineShell(info) ? [{ type: SHELL_CREATED_EVENT, properties: info }] : null;
  }

  if (type === SHELL_EXITED_EVENT || type === SHELL_DELETED_EVENT) {
    const id = readString(properties, "id");
    if (!id) return null;
    return [{ type, properties: {
      id,
      ...(type === SHELL_EXITED_EVENT ? { status: readString(properties, "status"), exit: readNumber(properties, "exit") ?? null } : {}),
    } }];
  }

  if (durableInbox && sessionID && type.startsWith("session.inbox.")) {
    const messageID = readString(properties, "inboxID");
    const itemType = readString(readRecord(properties, "item"), "type");
    if (itemType !== "synthetic") return [
      { type: "openwork.inbox.changed", properties: { sessionID, messageID, cancelled: type === "session.inbox.cancelled" } },
      ...(type === "session.inbox.delivered" ? [{ type: "openwork.message.refresh", properties: { sessionID, messageID } }] : []),
    ];
  }

  if (type === "session.inbox.enqueued") {
    const messageID = readString(properties, "inboxID");
    const item = readRecord(properties, "item");
    const payload = readRecord(item, "payload");
    const finished = readString(item, "type") === "synthetic" ? readBackgroundShellCompletion(payload) : null;
    if (sessionID && finished) {
      const created = readNumber(value, "created") ?? readNumber(properties, "timestamp") ?? Date.now();
      const notice = messageID
        ? backgroundShellNoticeMessage(messageID, sessionID, created, finished)
        : null;
      return [
        { type: BACKGROUND_SHELL_FINISHED_EVENT, properties: { sessionID, shellID: finished.shellId, outcome: finished.outcome, exit: finished.exit } },
        ...(notice ? [
          { type: "message.updated", properties: { info: notice.info } },
          ...notice.parts.map((part): OpencodeEvent => ({ type: "message.part.updated", properties: { part } })),
        ] : []),
      ];
    }
    const subagent = readString(item, "type") === "synthetic" ? readSubagentCompletion(payload) : null;
    if (sessionID && messageID && subagent) {
      const created = readNumber(value, "created") ?? readNumber(properties, "timestamp") ?? Date.now();
      const notice = subagentNoticeMessage(messageID, sessionID, created, subagent);
      return [
        { type: "message.updated", properties: { info: notice.info } },
        ...notice.parts.map((part): OpencodeEvent => ({ type: "message.part.updated", properties: { part } })),
      ];
    }
    if (!sessionID || !messageID || readString(item, "type") !== "user" || !payload) return null;
    const message = mapV2Message({
      ...payload,
      id: messageID,
      type: "user",
      time: { created: readNumber(value, "created") ?? readNumber(properties, "timestamp") ?? Date.now() },
    }, sessionID);
    if (!message) return null;
    return [
      { type: "message.updated", properties: { info: message.info } },
      ...message.parts.map((part): OpencodeEvent => ({ type: "message.part.updated", properties: { part } })),
      { type: FOLLOW_UP_WAITING_EVENT, properties: { sessionID, messageID } },
    ];
  }

  if (type === "session.inbox.delivered") {
    const messageID = readString(properties, "inboxID");
    return sessionID && messageID
      ? [{ type: FOLLOW_UP_SETTLED_EVENT, properties: { sessionID, messageID } }]
      : null;
  }

  if (type === "session.inbox.cancelled") {
    const messageID = readString(properties, "inboxID");
    return sessionID && messageID
      ? [
        { type: "message.removed", properties: { sessionID, messageID } },
        { type: FOLLOW_UP_SETTLED_EVENT, properties: { sessionID, messageID } },
      ]
      : null;
  }

  if (type.startsWith("session.execution.")) {
    if (!sessionID) return null;
    if (type === "session.execution.started") {
      if (isRetiredV2Event(state, value, properties)) return null;
      trackV2Execution(state, value, properties);
    }
    if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
      const current = state.executionBySession.get(sessionID);
      const sequence = readNumber(value.durable, "seq");
      const created = readNumber(properties, "timestamp") ?? readNumber(value, "created");
      const stale = sequence !== undefined && current?.sequence !== undefined
        ? sequence <= current.sequence
        : created !== undefined && current?.created !== undefined && created < current.created;
      if (!stale && !isRetiredV2Event(state, value, properties)) {
        const retired = { sequence, created };
        if (sequence !== undefined || created !== undefined) {
          state.terminalBySession.delete(sessionID);
          state.terminalBySession.set(sessionID, retired);
          if (state.terminalBySession.size > V2_TERMINAL_SESSION_LIMIT) {
            const oldest = state.terminalBySession.keys().next().value;
            if (oldest !== undefined) state.terminalBySession.delete(oldest);
          }
        }
        state.executionBySession.set(sessionID, {
          ...current, terminal: true,
          retired: sequence !== undefined || created !== undefined ? retired : current?.retired,
        });
        clearV2SessionTranslation(state, sessionID);
      }
    }
    return [{ type, properties: {
      ...properties, sequence: readNumber(value.durable, "seq"),
      ...(type === "session.execution.started" ? { timestamp: readNumber(properties, "timestamp") ?? readNumber(value, "created") } : {}),
      ...(type === "session.execution.failed" ? {
        error: mapV2SessionError(properties.error),
      } : {}),
    } }];
  }

  if (type === "session.retry.scheduled") {
    const attempt = readNumber(properties, "attempt");
    const next = readNumber(properties, "at");
    if (!sessionID || attempt === undefined || next === undefined) return null;
    if (isRetiredV2Event(state, value, properties)) return null;
    trackV2Execution(state, value, properties);
    return [{ type: "session.status", properties: {
      sessionID,
      sequence: readNumber(value.durable, "seq"),
      status: { type: "retry", attempt, message: errorMessage(properties.error), next },
    } }];
  }

  if (type === "session.step.started") {
    if (isRetiredV2Event(state, value, properties)) return null;
    if (sessionID) trackV2Execution(state, value, properties);
    if (!sessionID) return null;
    const messageID = readMessageID(properties);
    const modelInfo = mapV2ReplyModel(properties);
    return [
      ...(messageID && Object.keys(modelInfo).length ? [{ type: "message.updated", properties: { info: {
        id: messageID, sessionID, role: "assistant", ...modelInfo,
        time: { created: readNumber(properties, "started") ?? toolEventTimestamp(value, properties) },
      } } }] : []),
      { type: "session.execution.progress", properties: {
        sessionID, sequence: readNumber(value.durable, "seq"),
      } },
    ];
  }

  if (type === "session.step.ended") {
    const messageID = readMessageID(properties);
    const usage = mapV2ReplyUsage(properties);
    if (!sessionID || !messageID || !usage.tokens || isRetiredV2Event(state, value, properties)) return null;
    return [{ type: "message.updated", properties: { info: { id: messageID, sessionID, role: "assistant", ...usage } } }];
  }

  const kind = type.startsWith("session.reasoning.") || type.startsWith("session.next.reasoning.") ? "reasoning" : "text";
  if (type === `session.${kind}.started` || type === `session.next.${kind}.started`) {
    const messageID = readMessageID(properties);
    if (!sessionID || !messageID) return null;
    if (isRetiredV2Event(state, value, properties)) return null;
    const key = streamKey(properties, sessionID, messageID, kind);
    const counterKey = JSON.stringify([sessionID, messageID, kind]);
    const candidate = state.streams.get(key);
    const existing = candidate?.messageID === messageID ? candidate : undefined;
    const ordinal = readNumber(properties, "ordinal")
      ?? existing?.ordinal
      ?? state.nextOrdinalByMessage.get(counterKey)
      ?? 0;
    const stream = existing ?? {
      sessionID,
      messageID,
      partID: textPartID(messageID, kind, ordinal),
      ordinal,
      text: "",
      start: toolEventTimestamp(value, properties),
    };
    if (stream.text === undefined) return null;
    trackV2Execution(state, value, properties);
    state.streams.set(key, stream);
    state.latestStreamKeyBySession.set(JSON.stringify([sessionID, kind]), key);
    if (!existing) {
      state.nextOrdinalByMessage.set(counterKey, Math.max(state.nextOrdinalByMessage.get(counterKey) ?? 0, ordinal + 1));
    }
    const part: TextPart | ReasoningPart = {
      id: stream.partID,
      messageID,
      sessionID,
      text: stream.text,
      ...(kind === "reasoning" ? { type: kind, time: { start: stream.start } } : { type: kind }),
    };
    return [
      {
        type: "message.updated",
        properties: {
          info: {
            id: messageID,
            sessionID,
            role: "assistant",
            ...mapV2ReplyModel(properties),
            time: { created: stream.start },
          },
        },
      },
      { type: "message.part.updated", properties: { part } },
    ];
  }

  if (type === `session.${kind}.delta` || type === `session.next.${kind}.delta`) {
    const stream = resolveTextStream(properties, state, kind);
    const delta = readString(properties, "delta");
    if (delta === undefined) return null;
    if (!stream) return recoverV2TextEvent(value, properties, state, kind, delta);
    if (stream.text === undefined) return null;
    stream.text += delta;
    return [{
      type: "message.part.delta",
      properties: {
        sessionID: stream.sessionID,
        messageID: stream.messageID,
        partID: stream.partID,
        field: "text",
        delta,
      },
    }];
  }

  if (type === `session.${kind}.ended` || type === `session.next.${kind}.ended`) {
    const stream = resolveTextStream(properties, state, kind);
    if (!stream) return recoverV2TextEvent(value, properties, state, kind);
    if (stream.text === undefined) return null;
    const fullText = readString(properties, "text");
    if (fullText !== undefined) stream.text = fullText;
    const part: TextPart | ReasoningPart = {
      id: stream.partID,
      messageID: stream.messageID,
      sessionID: stream.sessionID,
      text: stream.text,
      ...(kind === "reasoning" ? {
        type: kind,
        time: { start: stream.start, end: toolEventTimestamp(value, properties) },
      } : { type: kind }),
    };
    delete stream.text;
    clearV2SessionTranslation(state, stream.sessionID);
    const modelInfo = mapV2ReplyModel(properties);
    return [
      ...(Object.keys(modelInfo).length ? [{ type: "message.updated", properties: { info: {
        id: stream.messageID, sessionID: stream.sessionID, role: "assistant", ...modelInfo,
        time: { created: stream.start },
      } } }] : []),
      { type: "message.part.updated", properties: { part } },
    ];
  }

  if (type === "session.tool.input.started" || type === "session.next.tool.input.started") {
    const messageID = readMessageID(properties);
    const callID = readToolCallID(properties);
    const sourceTool = readString(properties, "name") ?? readString(properties, "tool");
    if (!sessionID || !messageID || !callID || !sourceTool) return null;
    if (isRetiredV2Event(state, value, properties)) return null;
    const key = toolStreamKey(sessionID, callID);
    const candidate = state.tools.get(key);
    if (candidate === null) return null;
    const existing = candidate?.messageID === messageID ? candidate : undefined;
    if (existing?.inputEnded || existing?.start !== undefined) return null;
    const stream = existing ?? {
      sessionID,
      messageID,
      partID: callID,
      callID,
      tool: sourceTool,
      raw: "",
      input: {},
      metadata: readRecord(properties, "metadata") ?? {},
    };
    trackV2Execution(state, value, properties);
    updateToolStreamMetadata(stream, properties);
    state.tools.set(key, stream);
    return [
      {
        type: "message.updated",
        properties: {
          info: {
            id: messageID,
            sessionID,
            role: "assistant",
            ...mapV2ReplyModel(properties),
            time: { created: toolEventTimestamp(value, properties) },
          },
        },
      },
      { type: "message.part.updated", properties: { part: pendingToolPart(stream) } },
    ];
  }

  if (type === "session.tool.input.delta" || type === "session.next.tool.input.delta") {
    const stream = resolveToolStream(properties, state);
    const delta = readString(properties, "delta");
    if (delta === undefined) return null;
    if (!stream) return refreshMissingV2Message(value, properties, state, "tool");
    if (stream.inputEnded || stream.start !== undefined) return null;
    stream.raw += delta;
    stream.input = parseToolInput(stream.raw, stream.tool);
    return [{ type: "message.part.updated", properties: { part: pendingToolPart(stream) } }];
  }

  if (type === "session.tool.input.ended" || type === "session.next.tool.input.ended") {
    const stream = resolveToolStream(properties, state);
    const text = readString(properties, "text");
    if (text === undefined) return null;
    if (!stream) return refreshMissingV2Message(value, properties, state, "tool");
    if (stream.inputEnded || stream.start !== undefined) return null;
    stream.raw = text;
    stream.input = parseToolInput(text, stream.tool);
    const part = pendingToolPart(stream);
    stream.inputEnded = true;
    stream.raw = "";
    return [{ type: "message.part.updated", properties: { part } }];
  }

  if (type === "session.tool.called" || type === "session.next.tool.called") {
    const stream = resolveToolStream(properties, state);
    if (!stream) return refreshMissingV2Message(value, properties, state, "tool");
    stream.input = parseToolInput(properties.input, stream.tool);
    stream.raw = "";
    stream.start ??= toolEventTimestamp(value, properties);
    updateToolStreamMetadata(stream, properties);
    return [{
      type: "message.part.updated",
      properties: { part: runningToolPart(stream, stream.start, state.taskSessions) },
    }];
  }

  if (type === "session.tool.progress" || type === "session.next.tool.progress") {
    const stream = resolveToolStream(properties, state);
    if (!stream) return refreshMissingV2Message(value, properties, state, "tool");
    updateToolStreamMetadata(stream, properties);
    const start = stream.start ?? toolEventTimestamp(value, properties);
    stream.start = start;
    stream.raw = "";
    const part = runningToolPart(stream, start, state.taskSessions);
    return [part, ...codeModeConnectionParts(part)].map(next => ({ type: "message.part.updated", properties: { part: next } }));
  }

  if (type === "session.tool.success" || type === "session.next.tool.success") {
    const stream = resolveToolStream(properties, state);
    const shellID = backgroundShellIdFromToolMetadata(readRecord(properties, "metadata") ?? readRecord(properties, "structured"));
    const background: OpencodeEvent[] = sessionID && shellID && (!stream || stream.tool === "shell" || stream.tool === "bash")
      ? [{ type: BACKGROUND_SHELL_STARTED_EVENT, properties: {
        sessionID,
        shellID,
        command: typeof stream?.input.command === "string" ? stream.input.command : null,
        startedAt: stream?.start ?? toolEventTimestamp(value, properties),
      } }]
      : [];
    if (!stream) {
      const refresh = refreshMissingV2Message(value, properties, state, "tool") ?? [];
      return background.length || refresh.length ? [...refresh, ...background] : null;
    }
    updateToolStreamMetadata(stream, properties);
    if (stream.tool === "execute") writeLiveSteps(state.taskSessions.scope, stream, null);
    const part = completedToolPart(stream, properties, toolEventTimestamp(value, properties), state.taskSessions, state.cloudChat);
    state.tools.set(toolStreamKey(stream.sessionID, stream.callID), null);
    clearV2SessionTranslation(state, stream.sessionID);
    return [
      ...[part, ...codeModeConnectionParts(part)].map((next): OpencodeEvent => ({ type: "message.part.updated", properties: { part: next } })),
      ...background,
    ];
  }

  if (type === "session.tool.failed" || type === "session.next.tool.failed") {
    const stream = resolveToolStream(properties, state);
    if (!stream) return refreshMissingV2Message(value, properties, state, "tool");
    updateToolStreamMetadata(stream, properties);
    if (stream.tool === "execute") writeLiveSteps(state.taskSessions.scope, stream, null);
    const part = failedToolPart(stream, properties, toolEventTimestamp(value, properties), state.taskSessions);
    state.tools.set(toolStreamKey(stream.sessionID, stream.callID), null);
    clearV2SessionTranslation(state, stream.sessionID);
    return [part, ...codeModeConnectionParts(part)].map(next => ({ type: "message.part.updated", properties: { part: next } }));
  }

  if (type === "permission.asked" || type === "permission.v2.asked") {
    const permission = mapV2Permission(properties);
    return permission ? [{ type: "permission.asked", properties: permission }] : null;
  }

  if (type === "form.created") {
    const question = mapV2Question(properties.form);
    return question ? [{ type: "question.asked", properties: question.request }] : null;
  }

  if (type === "form.replied" || type === "form.cancelled") {
    const requestID = readString(properties, "id");
    if (!sessionID || !requestID) return null;
    return [{ type: type === "form.replied" ? "question.replied" : "question.rejected", properties: { sessionID, requestID } }];
  }

  if (type === "permission.replied" || type === "permission.v2.replied") {
    const requestID = readString(properties, "requestID");
    const reply = readString(properties, "reply");
    if (!sessionID || !requestID || (reply !== "once" && reply !== "always" && reply !== "reject")) return null;
    return [{ type: "permission.replied", properties: { sessionID, requestID, reply } }];
  }

  if (type === "session.status") {
    if (!sessionID || !isRecord(properties.status)) return null;
    return [{ type: "session.status", properties: { sessionID, status: properties.status } }];
  }

  if (type === "session.idle") {
    return sessionID ? [{ type: "session.idle", properties: { sessionID } }] : null;
  }

  if (type === "session.created") {
    const info = mapV2Session(
      properties,
      readString(readRecord(value, "location") ?? {}, "directory"),
      readNumber(value, "created"),
    );
    if (!info) return null;
    return [{
      type: "session.created",
      properties: { info },
    }];
  }

  if (type === "session.metadata.updated") {
    const routes = autoRouterReplyRoutes(readRecord(properties, "metadata")?.[AUTO_ROUTER_SESSION_ROUTES_KEY]);
    return sessionID ? [{ type: AUTO_ROUTES_EVENT, properties: { sessionID, routes } }] : null;
  }

  if (type === "session.renamed") {
    const title = readString(properties, "title");
    if (!sessionID || title === undefined) return null;
    return [{ type: "session.updated", properties: { info: { id: sessionID, title } } }];
  }

  if (type === "session.archived" || type === "session.unarchived") {
    const at = readNumber(value, "created");
    if (!sessionID || at === undefined) return null;
    const archived = type === "session.archived" ? at : 0;
    return [{ type: "session.updated", properties: { info: { id: sessionID, time: { updated: at, archived } } } }];
  }

  if (type === "session.revert.staged") {
    const revert = readRecord(properties, "revert");
    const messageID = revert && readString(revert, "messageID");
    return sessionID && messageID
      ? [{ type: "session.updated", properties: { info: { id: sessionID, revert: { messageID } } } }]
      : null;
  }

  if (type === "session.revert.committed") {
    const messageID = readString(properties, "to");
    if (!sessionID || !messageID) return null;
    return [
      { type: "session.history.truncated", properties: { sessionID, messageID } },
      { type: "session.updated", properties: { info: { id: sessionID, revert: undefined } } },
    ];
  }

  if (type === "session.revert.cleared") {
    return sessionID ? [{ type: "session.updated", properties: { info: { id: sessionID, revert: undefined } } }] : null;
  }

  if (type === "session.deleted") {
    const info = mapV2Session(properties, readString(readRecord(value, "location") ?? {}, "directory"));
    const deletedSessionID = sessionID || info?.id || "";
    if (!deletedSessionID) return null;
    clearV2SessionTranslation(state, deletedSessionID, true);
    state.terminalBySession.delete(deletedSessionID);
    return [{
      type: "session.deleted",
      properties: { sessionID: deletedSessionID, ...(info ? { info } : {}) },
    }];
  }

  if (!state.unknownTypes.has(type)) {
    state.unknownTypes.add(type);
    console.debug(`[opencode-v2] skipping unsupported event type: ${type}`);
  }
  return null;
}

function translateV2Events(
  response: Response,
  signal: AbortSignal | undefined,
  fetchSession: (sessionID: string, signal: AbortSignal) => Promise<Session | null>,
  taskSessions: TaskSessionAssociations,
  directory?: string,
  onCatalogChanged?: (directory: string | undefined, reason?: "native") => void,
  verifyBudgetReceipt?: (sessionID: string, error: unknown, signal?: AbortSignal) => Promise<void>,
  durableInbox = false,
  cloudChat = false,
): AsyncGenerator<OpencodeEvent> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  const state = { ...createV2EventTranslationState(cloudChat), taskSessions };
  const discoveredForks = new Set<string>();
  const lookups = new Map<string, AbortController>();
  const discoveries: Session[] = [];
  const reads: ({ chunk: ReadableStreamReadResult<Uint8Array> } | { error: unknown })[] = [];
  let reading = false;
  let ended = !reader;
  let stopped = false;
  let wake: (() => void) | undefined;
  const notify = () => { wake?.(); wake = undefined; };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener("abort", stop);
    const { taskSessions: _taskSessions, cloudChat: _cloudChat, ...transient } = state;
    for (const collection of Object.values(transient)) collection.clear();
    discoveredForks.clear();
    for (const lookup of lookups.values()) lookup.abort();
    lookups.clear();
    discoveries.length = 0;
    reads.length = 0;
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
    notify();
  };
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();

  const discover = async (sessionID: string, eventDirectory: string | undefined) => {
    const lookup = new AbortController();
    lookups.set(sessionID, lookup);
    const timeout = setTimeout(() => lookup.abort(), 2_000);
    let onAbort = () => {};
    const aborted = new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      lookup.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const info = await Promise.race([fetchSession(sessionID, lookup.signal), aborted]);
      if (lookup.signal.aborted || !info || info.id !== sessionID || !info.directory) return;
      if (eventDirectory && normalizeDirectoryPath(info.directory) !== normalizeDirectoryPath(eventDirectory)) return;
      discoveredForks.add(sessionID);
      discoveries.push(info);
    } catch {
    } finally {
      clearTimeout(timeout);
      lookup.signal.removeEventListener("abort", onAbort);
      lookups.delete(sessionID);
      notify();
    }
  };

  let buffer = "";
  const stream = (async function* (): AsyncGenerator<OpencodeEvent> {
    try {
      while (!stopped) {
        const discovery = discoveries.shift();
        if (discovery) { yield { type: "session.created", properties: { info: discovery } }; continue; }
        const read = reads.shift();
        if (!read) {
          if (ended && lookups.size === 0) break;
          if (!ended && !reading && reader) {
            reading = true;
            void reader.read().then(
              (chunk) => { if (!stopped) reads.push({ chunk }); notify(); },
              (error: unknown) => { if (!stopped) reads.push({ error }); notify(); },
            );
          }
          await new Promise<void>((resolve) => { wake = resolve; });
          continue;
        }
        reading = false;
        if ("error" in read) throw read.error;
        const { chunk } = read;
        if (chunk.done) { ended = true; continue; }
        if (chunk.value.length > 0) yield { type: "server.heartbeat", properties: {} };
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (stopped) return;
          if (!line.startsWith("data:")) continue;
          const text = line.slice("data:".length).trim();
          if (!text) continue;
          let event: unknown;
          try {
            event = JSON.parse(text);
            if (typeof event === "string") event = JSON.parse(event);
          } catch {
            continue;
          }
          const eventDirectory = isRecord(event) ? readString(readRecord(event, "location") ?? {}, "directory") : undefined;
          if (isRecord(event) && (event.type === "provider.updated" || event.type === "model.updated")) {
            if (directory && eventDirectory && normalizeDirectoryPath(directory) !== normalizeDirectoryPath(eventDirectory)) continue;
            onCatalogChanged?.(eventDirectory ?? directory, "native");
            continue;
          }
          if (directory && (!eventDirectory || normalizeDirectoryPath(directory) !== normalizeDirectoryPath(eventDirectory))
            && !(durableInbox && isRecord(event) && typeof event.type === "string" && event.type.startsWith("session.inbox."))) continue;
          if (isRecord(event) && event.type === "catalog.updated") {
            onCatalogChanged?.(eventDirectory);
            continue;
          }
          if (isRecord(event) && event.type === "session.forked") {
            const sessionID = readSessionID(eventProperties(event));
            if (!sessionID || discoveredForks.has(sessionID) || lookups.has(sessionID)) continue;
            void discover(sessionID, eventDirectory);
            continue;
          }
          const translated = translateV2Event(event, state, durableInbox);
          if (!translated) continue;
          for (const item of translated) {
            if (item.type === "session.execution.failed" && isRecord(item.properties)) {
              const sessionId = readSessionID(item.properties);
              if (sessionId && item.properties.error && typeof item.properties.error === "object" && budgetReceipts.has(item.properties.error)) {
                await verifyBudgetReceipt?.(sessionId, item.properties.error, signal);
              }
            }
            if (stopped) return;
            if (item.type === "session.deleted") {
              const sessionID = readString(item.properties, "sessionID");
              if (sessionID) {
                lookups.get(sessionID)?.abort();
                discoveredForks.add(sessionID);
                const index = discoveries.findIndex((info) => info.id === sessionID);
                if (index !== -1) discoveries.splice(index, 1);
              }
            }
            yield item;
          }
        }
      }
    } finally {
      stop();
    }
  })();
  const returnStream = stream.return.bind(stream);
  stream.return = (value) => { stop(); return returnStream(value); };
  return stream;
}

function createWebFetch(auth: { token?: string }): typeof globalThis.fetch {
  return (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
    if (auth.token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${auth.token}`);
    }
    if (input instanceof Request) {
      return globalThis.fetch(new Request(input, { headers }), init);
    }
    return globalThis.fetch(input, { ...init, headers });
  };
}

export type V2ExternalSession = {
  id: string;
  title: string;
  time: { created: number; updated: number };
};

export type V2ExternalCreateInput = {
  title?: string;
  model?: { providerID: string; modelID: string };
  signal?: AbortSignal;
};

export type V2ExternalPromptFile = { filename: string; mime: string; url: string; path?: string };

export type PromptDelivery = "queue" | "steer";

export type V2ExternalPromptInput = {
  sessionID: string;
  messageID?: string;
  text: string;
  context?: string;
  files: V2ExternalPromptFile[];
  agent?: string;
  model?: { providerID: string; modelID: string };
  variant?: string;
  expectedBindingRevision?: string | null;
  delivery?: PromptDelivery;
  signal?: AbortSignal;
};

export type V2ExternalEngineOperations = {
  sideChats?: boolean;
  durableInbox?: boolean;
  archivedSessions?: "separate";
  create?: (input: V2ExternalCreateInput) => Promise<V2ExternalSession>;
  prompt?: (input: V2ExternalPromptInput) => Promise<void | { status: 202 }>;
  commands?: V2CommandListItem[];
  librarySkillContext?: (names: readonly string[]) => string;
  remove?: (sessionID: string, signal?: AbortSignal) => Promise<void>;
};

export type V2ExternalEngine = {
  matches: (baseUrl: string) => boolean;
  fetchFor: (baseUrl: string) => typeof globalThis.fetch | null;
  operationsFor?: (baseUrl: string) => V2ExternalEngineOperations | null;
};

let externalEngine: V2ExternalEngine | null = null;

export function setV2ExternalEngine(engine: V2ExternalEngine | null) {
  externalEngine = engine;
}

export function isCloudEngineBaseUrl(baseUrl: string): boolean {
  return externalEngine?.matches(baseUrl) ?? false;
}

function createV2Fetch(auth: { token?: string }, baseUrl: string): typeof globalThis.fetch {
  const cloudFetch = externalEngine?.fetchFor(baseUrl) ?? null;
  if (cloudFetch) return cloudFetch;
  if (isCloudEngineBaseUrl(baseUrl)) return async () => { throw new TypeError("Cloud engine is not registered."); };
  return isDesktopRuntime()
    ? createDesktopFetch({ mode: "openwork", token: auth.token })
    : createWebFetch(auth);
}

async function readPayload(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function successfulResult<T>(transport: TransportResult, data: T): FieldsResult<T> {
  return { data, request: transport.request, response: transport.response };
}

function failedResult<T>(transport: TransportResult): FieldsResult<T> {
  return {
    error: transport.payload ?? { name: "OpenCodeV2RequestFailed" },
    request: transport.request,
    response: transport.response,
  };
}

export function mapV2McpStatuses(payload: unknown): McpStatusMap | null {
  const entries = responseData(payload);
  if (!Array.isArray(entries)) return null;
  const statuses: McpStatusMap = {};
  for (const entry of entries) {
    const name = readString(entry, "name");
    const detail = isRecord(entry) ? entry.status : undefined;
    const status = readString(detail, "status");
    if (!name || !status) continue;
    const error = readString(detail, "error") ?? "MCP connection failed";
    if (status === "connected" || status === "disabled" || status === "needs_auth") statuses[name] = { status };
    else if (status === "failed" || status === "needs_client_registration") statuses[name] = { status, error };
    else if (status !== "pending") statuses[name] = { status: "failed", error: `Unknown MCP status: ${status}` };
  }
  return statuses;
}

type SessionCommandParameters = SessionParameters & {
  command: string;
  arguments: string;
  messageID?: string;
  agent?: string;
  model?: string;
  variant?: string;
};

function parseCommandModel(value: string | undefined): { providerID: string; modelID: string } | null {
  const separator = value?.indexOf("/") ?? -1;
  if (!value || separator <= 0 || separator === value.length - 1) return null;
  return { providerID: value.slice(0, separator), modelID: value.slice(separator + 1) };
}

export type V2CommandListItem = {
  name: string;
  description?: string;
  source: "command" | "skill";
};

export function mergeV2CommandCatalog(commands: readonly unknown[], skills: readonly unknown[]): V2CommandListItem[] {
  const items: V2CommandListItem[] = [];
  const names = new Set<string>();
  const add = (name: string | undefined, description: string | undefined, source: V2CommandListItem["source"]) => {
    if (!name || names.has(name)) return;
    names.add(name);
    items.push({ name, ...(description ? { description } : {}), source });
  };
  for (const command of commands) add(readString(command, "name"), readString(command, "description"), "command");
  for (const skill of skills) {
    const id = readString(skill, "id");
    if (id?.startsWith("openwork-cloud-")) continue;
    add(id, readString(skill, "description"), "skill");
  }
  return items;
}

function localResult<T>(baseUrl: string, path: string, data: T, status = 200): FieldsResult<T> {
  return {
    data,
    request: new Request(`${baseUrl}${path}`),
    response: new Response(null, { status }),
  };
}

function unsupportedResult<T>(baseUrl: string, operation: string, message?: string): FieldsResult<T> {
  return {
    error: { name: "UnsupportedInV2Preview", operation, ...(message ? { message } : {}) },
    request: new Request(`${baseUrl}/unsupported/${encodeURIComponent(operation)}`),
    response: new Response(null, { status: 501, statusText: "Unsupported in OpenCode v2 preview" }),
  };
}

function externalFailure<T>(baseUrl: string, path: string, error: unknown): FieldsResult<T> {
  if (isPromptAdmissionUnknown(error)) throw error;
  const status = readNumber(error, "status");
  return {
    error: error ?? { name: "ExternalEngineRequestFailed" },
    request: new Request(`${baseUrl}${path}`),
    response: new Response(null, { status: status !== undefined && status >= 400 && status <= 599 ? status : 500 }),
  };
}

const SMALL_MODEL_FAMILIES = ["gpt-luna", "gemini-flash-lite", "gemini-flash", "claude-haiku"];
const LOW_EFFORT_VARIANTS = ["none", "minimal", "low"];

export function smallModelRef(
  models: readonly unknown[],
  chat: { providerID: string; modelID: string },
): { providerID: string; id: string; variant?: string } {
  const provider = models.filter((model): model is Record<string, unknown> =>
    isRecord(model) && readString(model, "providerID") === chat.providerID);
  const text = (model: Record<string, unknown>, direction: "input" | "output") =>
    stringArray(readRecord(model, "capabilities")?.[direction]).some((kind) => kind.startsWith("text"));
  const usable = provider.filter((model) =>
    readString(model, "status") === "active" && text(model, "input") && text(model, "output"));
  const picked = SMALL_MODEL_FAMILIES.map((family) => usable.find((model) => readString(model, "family") === family)).find(Boolean)
    ?? provider.find((model) => readString(model, "id") === chat.modelID);
  const variants = (Array.isArray(picked?.variants) ? picked.variants : []).flatMap((variant) => readString(variant, "id") ?? []);
  const variant = LOW_EFFORT_VARIANTS.find((candidate) => variants.includes(candidate));
  return { providerID: chat.providerID, id: readString(picked, "id") ?? chat.modelID, ...(variant ? { variant } : {}) };
}

export function isOpencodeV2BaseUrl(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).pathname.replace(/\/+$/, "").endsWith("/opencode2");
  } catch {
    return baseUrl.replace(/\/+$/, "").endsWith("/opencode2");
  }
}

const v2Clients = new WeakSet<ReturnType<typeof createClient>>();

export function isOpencodeV2Client(client: ReturnType<typeof createClient>): client is OpencodeV2Client {
  return v2Clients.has(client);
}

export type SetSessionModelParameters = {
  sessionID: string;
  model: { providerID: string; modelID: string };
  variant?: string | null;
};

const engineArchiveSupport = new Map<string, Promise<boolean>>();

export function createClientV2(
  opencode2BaseUrl: string,
  directory: string | undefined,
  auth: { token?: string },
) {
  const baseUrl = opencode2BaseUrl.replace(/\/+$/, "");
  const cloudEngine = isCloudEngineBaseUrl(baseUrl);
  const fetchImpl = createV2Fetch(auth, baseUrl);
  const externalOperations = externalEngine?.operationsFor?.(baseUrl) ?? null;
  const durableInbox = externalOperations?.durableInbox === true;
  const compatibilityClient = cloudEngine
    ? createOpencodeClient({ baseUrl, directory, fetch: fetchImpl })
    : createClient(baseUrl, directory, { mode: "openwork", token: auth.token });
  const taskSessions = taskSessionAssociations(cloudEngine ? null : baseUrl);
  const permissionSessionByRequestID = new Map<string, string>();
  const questionFormsByID = new Map<string, NonNullable<ReturnType<typeof mapV2Question>>>();
  const workspaceMount = !cloudEngine && /\/workspace\/[^/]+\/opencode2$/.test(baseUrl) ? parseOpenworkWorkspaceIdFromUrl(baseUrl) : null;

  const verifyBudgetReceipt = async (sessionId: string, error: unknown, signal?: AbortSignal) => {
    if (!workspaceMount || !auth.token || !error || typeof error !== "object") return;
    const receipt = budgetReceipts.get(error);
    if (!receipt || !/^ses_[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return;
    const scope = readGatewayUsageScope();
    if (!scope.token || !scope.organizationId) return;
    const expectedApiBase = resolveDenBaseUrls(scope).apiBaseUrl;
    try {
      const deadline = AbortSignal.timeout(2500);
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey("raw", encoder.encode(scope.token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const proof = await crypto.subtle.sign("HMAC", key, encoder.encode(`provider-budget-scope:${receipt.mac}`));
      const scopeProof = Array.from(new Uint8Array(proof), byte => byte.toString(16).padStart(2, "0")).join("");
      if (scope !== readGatewayUsageScope()) return;
      const verifyUrl = `${baseUrl.slice(0, -"opencode2".length)}v2-provider-budget-transport/${encodeURIComponent(sessionId)}`;
      const response = await fetchImpl(new Request(verifyUrl, {
        method: "POST", redirect: "error", headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receipt, scopeProof }), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      }));
      if (!response.ok) return;
      const binding: unknown = await response.json();
      if (!isRecord(binding) || binding.workspaceId !== workspaceMount || binding.organizationId !== scope.organizationId
        || binding.apiBaseUrl !== expectedApiBase || typeof binding.route !== "string" || typeof binding.url !== "string"
        || binding.url !== receipt.url || signal?.aborted || deadline.aborted) return;
      const route = readManagedGatewayUrl(binding.route);
      if (!route || route.protocol !== "http:" || route.hostname !== "127.0.0.1" || !route.port || route.search || route.hash
        || route.pathname !== `/api/v1/providers/${receipt.providerId}` || !binding.url.startsWith(`${route.href}/`)) return;
      rememberVerifiedGatewayBridge(error, { scope, route, requestUrl: binding.url });
    } catch {}
  };

  const verifyMessageBudgetReceipt = (message: V2MappedMessage, signal?: AbortSignal) => {
    if ("error" in message.info) return verifyBudgetReceipt(message.info.sessionID, message.info.error, signal);
  };

  const request = async (
    method: string,
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    handledStatuses: readonly number[] = [],
    saveRefusedKey = false,
  ): Promise<TransportResult> => {
    const headers = new Headers();
    if (!cloudEngine && auth.token) headers.set("Authorization", `Bearer ${auth.token}`);
    if (body) headers.set("Content-Type", "application/json");
    if (saveRefusedKey) headers.set("x-openwork-save-refused-key", "yes");
    const transportRequest = new Request(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    try {
      const response = await fetchImpl(transportRequest);
      return { payload: await readPayload(response), request: transportRequest, response };
    } catch (error) {
      if (cloudEngine && error instanceof DenApiError && handledStatuses.includes(error.status)
        && error.code !== "no_models_available" && "response" in error && error.response instanceof Response) {
        return { payload: error, request: transportRequest, response: error.response };
      }
      throw error;
    }
  };

  let agentCatalog: Agent[] = [];
  let agentsMissingFromCatalog = new Set<string>();
  const readAgentCatalog = async (signal?: AbortSignal): Promise<TransportResult> => {
    const result = await request("GET", "/api/agent", undefined, signal);
    if (result.response.ok) {
      agentCatalog = responseItems(result.payload).flatMap((item) => {
        const agent = mapV2Agent(item);
        return agent ? [agent] : [];
      });
      agentsMissingFromCatalog = new Set();
    }
    return result;
  };
  const wakePersistentRest = async ({ sessionID, turnID, variant, messageID }: {
    sessionID: string; turnID: string; variant: string; messageID: string;
  }) => {
    if (!workspaceMount || !auth.token || !isLoopbackOpenworkServerUrl(baseUrl) || externalOperations ||
        !/^ow_persist_[a-f0-9]{24}$/.test(variant) || !/^ses_[\w-]{1,128}$/.test(sessionID) ||
        !/^msg_[\w-]{1,128}$/.test(turnID) || !/^msg_[a-f0-9]{26}$/.test(messageID) || messageID === turnID) return false;
    try {
      const input = { sessionID, turnID, variant, messageID };
      const { response, payload } = await request("POST", "/api/rpc/openwork.persistent/wake", { input }, AbortSignal.timeout(2500));
      return response.ok && isRecord(payload) && isRecord(payload.output) && payload.output.woke === true;
    } catch {
      return false;
    }
  };
  const refreshPluginAgents = async (signal?: AbortSignal) =>
    request("POST", `/api/rpc/${PLUGIN_AGENT_RPC}/refresh`, { input: {} }, signal);
  let lastDiscovery = 0;
  const discoverPluginAgents = async () => {
    if (Date.now() - lastDiscovery < 10_000) return;
    const result = await refreshPluginAgents().catch(() => null);
    if (result?.response.ok) lastDiscovery = Date.now();
  };
  const sessionAgents = new Map<string, string | undefined>();
  const resolvePromptAgent = async (
    sessionID: string,
    picked: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ agent?: string; current?: string; known: boolean } | { failed: TransportResult }> => {
    const remembered = sessionAgents.has(sessionID);
    let current = sessionAgents.get(sessionID);
    if (!picked && !remembered) {
      const session = await request("GET", `/api/session/${encodeURIComponent(sessionID)}`, undefined, signal);
      if (!session.response.ok) return { failed: session };
      current = readString(responseData(session.payload), "agent");
    }
    const wanted = picked ?? current;
    if (!wanted) return { current, known: true };
    if (picked?.startsWith(PLUGIN_AGENT_PREFIX)) {
      const refreshed = await refreshPluginAgents(signal);
      if (!refreshed.response.ok) return { failed: refreshed };
      const catalog = await readAgentCatalog(signal);
      if (!catalog.response.ok) return { failed: catalog };
      if (!agentCatalog.some(agent => agent.name === picked && !agent.hidden && agent.mode !== "subagent")) {
        return { failed: {
          request: catalog.request, response: new Response(null, { status: 409 }),
          payload: { name: "AgentUnavailable", message: "This agent is no longer available. Choose another agent. Nothing was sent." },
        } };
      }
    }
    if (!agentCatalog.some((agent) => agent.name === wanted) && !agentsMissingFromCatalog.has(wanted)) {
      const agents = await readAgentCatalog(signal);
      if (!agents.response.ok) return { failed: agents };
      if (agentCatalog.length && !agentCatalog.some((agent) => agent.name === wanted)) agentsMissingFromCatalog.add(wanted);
    }
    if (!agentCatalog.length) return { agent: picked, known: false };
    const defaultAgent = agentCatalog.find((candidate) => candidate.mode !== "subagent" && !candidate.hidden)?.name ?? "build";
    const entry = agentCatalog.find((candidate) => candidate.name === wanted);
    const agent = !entry || (!picked && entry.mode !== "subagent") ? defaultAgent : wanted;
    return { agent: picked || agent !== current ? agent : undefined, current: agent, known: true };
  };

  const listSessionPermissions = async (
    parameters: SessionParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<{ data: PermissionV2Request[] }>> => {
    const result = await request(
      "GET",
      `/api/session/${encodeURIComponent(parameters.sessionID)}/permission`,
      undefined,
      options?.signal,
      [404],
    );
    if (!result.response.ok) return failedResult(result);
    const data = responseItems(result.payload).flatMap((item) => {
      const permission = mapV2Permission(item);
      if (!permission) return [];
      permissionSessionByRequestID.set(permission.id, permission.sessionID);
      return [permission];
    });
    return successfulResult(result, { data });
  };

  const replySessionPermission = async (
    parameters: V2PermissionReplyParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<void>> => {
    const result = await request(
      "POST",
      `/api/session/${encodeURIComponent(parameters.sessionID)}/permission/${encodeURIComponent(parameters.requestID)}/reply`,
      {
        decision: parameters.reply ?? "once",
        reply: parameters.reply ?? "once",
        ...(parameters.message ? { message: parameters.message } : {}),
      },
      options?.signal,
    );
    if (!result.response.ok) return failedResult(result);
    permissionSessionByRequestID.delete(parameters.requestID);
    return successfulResult(result, undefined);
  };

  const listPermissions = async (
    _parameters: DirectoryParameters = {},
    options?: RequestOptions,
  ): Promise<FieldsResult<PermissionRequest[]>> => {
    const sessionsResult = await request("GET", "/api/session", undefined, options?.signal);
    if (!sessionsResult.response.ok) return failedResult(sessionsResult);
    const sessionIDs = responseItems(sessionsResult.payload).flatMap((item) => {
      const sessionID = readString(item, "id") ?? readString(item, "sessionID");
      return sessionID ? [sessionID] : [];
    });
    const permissions: PermissionRequest[] = [];
    for (const sessionID of sessionIDs) {
      const result = await listSessionPermissions({ sessionID }, options);
      if (result.data === undefined && result.response.status === 404) continue;
      if (result.data === undefined) {
        return { error: result.error, request: result.request, response: result.response };
      }
      permissions.push(...result.data.data.map(mapV2PermissionToLegacy));
    }
    return successfulResult(sessionsResult, permissions);
  };

  const replyPermission = async (
    parameters: PermissionReplyParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<boolean>> => {
    const sessionID = permissionSessionByRequestID.get(parameters.requestID);
    if (!sessionID) {
      return {
        error: { name: "PermissionSessionUnknown", requestID: parameters.requestID },
        request: new Request(`${baseUrl}/api/session/permission/${encodeURIComponent(parameters.requestID)}/reply`),
        response: new Response(null, { status: 404 }),
      };
    }
    const result = await replySessionPermission({
      sessionID,
      requestID: parameters.requestID,
      reply: parameters.reply,
      message: parameters.message,
    }, options);
    if (result.error !== undefined) {
      return { error: result.error, request: result.request, response: result.response };
    }
    return { data: true, request: result.request, response: result.response };
  };

  const respondPermission = async (
    parameters: PermissionRespondParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<boolean>> => {
    const result = await replySessionPermission({
      sessionID: parameters.sessionID,
      requestID: parameters.permissionID,
      reply: parameters.response,
    }, options);
    if (result.error !== undefined) {
      return { error: result.error, request: result.request, response: result.response };
    }
    return { data: true, request: result.request, response: result.response };
  };

  const listQuestions = async (
    parameters: DirectoryParameters & { sessionID?: string } = {}, options?: RequestOptions,
  ): Promise<FieldsResult<QuestionRequest[]>> => {
    const path = parameters.sessionID
      ? `/api/session/${encodeURIComponent(parameters.sessionID)}/form` : "/api/form";
    const result = await request("GET", path, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    const questions = responseItems(result.payload).flatMap((item) => {
      const question = mapV2Question(item);
      if (!question || (parameters.sessionID && question.request.sessionID !== parameters.sessionID)) return [];
      questionFormsByID.set(question.request.id, question);
      return [question.request];
    });
    return successfulResult(result, questions);
  };

  const settleQuestion = async (
    parameters: DirectoryParameters & { requestID: string; sessionID?: string; answers?: string[][] },
    options?: RequestOptions,
  ): Promise<FieldsResult<boolean>> => {
    const cached = questionFormsByID.get(parameters.requestID);
    if (parameters.sessionID && (!cached || cached.request.sessionID !== parameters.sessionID)) {
      const result = await request("GET",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/form/${encodeURIComponent(parameters.requestID)}`,
        undefined, options?.signal);
      if (!result.response.ok) return failedResult(result);
      const question = mapV2Question(responseData(result.payload));
      if (!question || question.request.id !== parameters.requestID || question.request.sessionID !== parameters.sessionID) {
        return failedResult({ ...result, payload: { name: "InvalidV2QuestionResponse" } });
      }
      questionFormsByID.set(parameters.requestID, question);
    } else if (!cached) {
      const listed = await listQuestions(parameters, options);
      if (listed.data === undefined) return { error: listed.error, request: listed.request, response: listed.response };
    }
    const question = questionFormsByID.get(parameters.requestID);
    if (!question) return {
      error: { name: "QuestionNotFound", requestID: parameters.requestID },
      request: new Request(`${baseUrl}/api/form`),
      response: new Response(null, { status: 404 }),
    };
    const answer = parameters.answers ? Object.fromEntries(question.fields.map((field, index) => {
      const values = (parameters.answers?.[index] ?? []).map((label) =>
        field.options.find((option) => option.label === label)?.value ?? label);
      return [field.key, field.multiple ? values : values[0] ?? ""];
    })) : undefined;
    const result = await request(answer ? "POST" : "DELETE",
      `/api/session/${encodeURIComponent(question.request.sessionID)}/form/${encodeURIComponent(parameters.requestID)}${answer ? "/reply" : ""}`,
      answer ? { answer } : undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    questionFormsByID.delete(parameters.requestID);
    return successfulResult(result, true);
  };

  const archiveSupported = (): Promise<boolean> => {
    if (externalOperations?.archivedSessions === "separate") return Promise.resolve(true);
    const known = engineArchiveSupport.get(baseUrl);
    if (known) return known;
    const forget = () => { engineArchiveSupport.delete(baseUrl); return false; };
    const checked = request("GET", "/api/info", undefined).then(
      (result) => result.response.ok ? engineCanArchive(readString(responseData(result.payload), "version")) : forget(),
      forget,
    );
    engineArchiveSupport.set(baseUrl, checked);
    return checked;
  };

  const getSession = async (
    parameters: SessionParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<Session>> => {
    const [result, showArchived] = await Promise.all([
      request("GET", `/api/session/${encodeURIComponent(parameters.sessionID)}`, undefined, options?.signal),
      archiveSupported(),
    ]);
    if (!result.response.ok) return failedResult(result);
    const session = mapV2Session(result.payload, directory, undefined, showArchived, cloudEngine);
    if (session) return successfulResult(result, session);
    return failedResult({ ...result, payload: { name: "InvalidV2SessionResponse" } });
  };

  const setSessionSideChatOwnership = async (sessionId: string, parentId: string, owned: boolean): Promise<void> => {
    const path = `/api/session/${encodeURIComponent(sessionId)}`;
    const readMetadata = async () => {
      const response = await request("GET", path);
      if (!response.response.ok) throw new Error("Could not read side chat metadata.");
      const data = responseData(response.payload);
      return readRecord(readRecord(data, "info") ?? data, "metadata") ?? {};
    };
    const metadata = await readMetadata();
    const link = readSessionLink(metadata[SESSION_LINK_METADATA_KEY]);
    if (link?.kind !== "side" || link.parentID !== parentId) {
      if (owned) throw new Error("The side chat no longer has that parent.");
      return;
    }
    if (Boolean(link.owned) === owned) return;
    const oldLink = readRecord(metadata, SESSION_LINK_METADATA_KEY) ?? {};
    const { owned: _owned, ...standaloneLink } = oldLink;
    const nextLink = owned ? { ...standaloneLink, kind: "side", parentID: parentId, owned: true } : standaloneLink;
    const saved = externalOperations?.sideChats
      ? await request("PATCH", `${path}/side-chat`, { parentID: parentId, owned })
      : await request("PATCH", path, { metadata: { ...metadata, [SESSION_LINK_METADATA_KEY]: nextLink } });
    const verifiedLink = saved.response.ok ? readSessionLink((await readMetadata())[SESSION_LINK_METADATA_KEY]) : undefined;
    if (verifiedLink?.kind !== "side" || verifiedLink.parentID !== parentId || Boolean(verifiedLink.owned) !== owned) {
      throw new Error(owned ? "Could not restore side chat ownership." : "Could not sync side chat promotion.");
    }
  };
  const clearSessionSideChatOwnership = (sessionId: string, parentId: string): Promise<void> =>
    setSessionSideChatOwnership(sessionId, parentId, false);
  const restoreSessionSideChatOwnership = (sessionId: string, parentId: string): Promise<void> =>
    setSessionSideChatOwnership(sessionId, parentId, true);

  const createSession = async (
    parameters: SessionCreateParameters = {},
    options?: RequestOptions,
  ): Promise<FieldsResult<Session>> => {
    const modelID = parameters.model?.id ?? parameters.model?.modelID;
    if (externalOperations) {
      if (!externalOperations.create) return unsupportedResult(baseUrl, "session.create");
      const link = parameters.link;
      if (link && (!externalOperations.sideChats || link.kind !== "side" || !cloudChatSessionIdSchema.safeParse(link.parentID).success)) {
        return unsupportedResult(baseUrl, "session.create.link", "Linked chats aren’t available here. Start a new chat instead.");
      }
      try {
        if (link) {
          const result = await request("POST", `/api/session/${link.parentID}/side-chat`, {
            ...(parameters.title?.trim() ? { title: parameters.title.trim() } : {}),
            owned: link.owned === true,
          }, options?.signal);
          if (!result.response.ok) return failedResult(result);
          const created = mapV2Session(result.payload, directory, undefined, false, true);
          const saved = created && readSessionLink(Reflect.get(created, SESSION_LINK_METADATA_KEY));
          if (!created || !cloudChatSessionIdSchema.safeParse(created.id).success || created.id === link.parentID ||
            saved?.kind !== "side" || saved.parentID !== link.parentID || Boolean(saved.owned) !== Boolean(link.owned)) {
            throw new Error("Could not confirm the side chat. Refresh your chats and try again.");
          }
          return successfulResult(result, created);
        }
        const created = mapV2Session(await externalOperations.create({
          ...(parameters.title === undefined ? {} : { title: parameters.title }),
          ...(parameters.model && modelID ? { model: { providerID: parameters.model.providerID, modelID } } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        }), directory);
        return created
          ? localResult(baseUrl, "/api/session", created)
          : externalFailure(baseUrl, "/api/session", { name: "InvalidV2SessionResponse" });
      } catch (error) {
        return externalFailure(baseUrl, "/api/session", error);
      }
    }
    const model = parameters.model && modelID
      ? { providerID: parameters.model.providerID, id: modelID }
      : undefined;
    const location = parameters.directory ?? directory;
    const result = await request("POST", "/api/session", {
      ...(model ? { model } : {}),
      ...(parameters.title === undefined ? {} : { title: parameters.title }),
      ...(location ? { location: { directory: location } } : {}),
      ...(parameters.link ? { metadata: sessionLinkMetadata(parameters.link) } : {}),
    }, options?.signal);
    if (!result.response.ok) return failedResult(result);
    const session = mapV2Session(result.payload, directory, undefined, false, cloudEngine);
    if (session) return successfulResult(result, session);
    return failedResult({ ...result, payload: { name: "InvalidV2SessionResponse" } });
  };

  const sessionRunEnd = async (
    parameters: SessionParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<V2SessionRunEnd | null>> => {
    const result = await request("GET", `/api/session/${encodeURIComponent(parameters.sessionID)}`, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    const data = responseData(result.payload);
    const source = readRecord(data, "info") ?? data;
    const idleAt = readNumber(readRecord(source, "time"), "idle");
    const outcome = readString(source, "outcome");
    return successfulResult(result, idleAt !== undefined && (outcome === "succeeded" || outcome === "failed" || outcome === "interrupted")
      ? { idleAt, outcome }
      : null);
  };

  const sessionContextUsage = async (
    parameters: SessionParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<SessionContextUsage>> => {
    const path = `/api/experimental/session/${encodeURIComponent(parameters.sessionID)}/context/usage`;
    const result = await request("GET", path + (locationQuery ? locationQuery + "&" : "?") + "topItems=3", undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    const usage = contextUsageSchema.safeParse(responseData(result.payload));
    if (!usage.success || usage.data.sessionID !== parameters.sessionID) {
      return failedResult({ ...result, payload: { name: "InvalidV2ContextUsageResponse" } });
    }
    return successfulResult(result, usage.data);
  };

  const sessionLastTurn = async (
    parameters: SessionParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<V2SessionLastTurn>> => {
    const result = await request("GET", `/api/session/${encodeURIComponent(parameters.sessionID)}/message?limit=30`, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    const items = responseData(result.payload);
    if (!Array.isArray(items)) return failedResult({ ...result, payload: { name: "InvalidV2MessagePageResponse" } });
    const hasCursor = isRecord(result.payload) && "cursor" in result.payload;
    return successfulResult(result, readV2LastTurn(hasCursor ? items : items.toReversed()));
  };

  const addSessionNote = async (
    parameters: SessionNoteParameters,
    options?: RequestOptions,
  ): Promise<FieldsResult<boolean>> => {
    const result = await request("POST", `/api/session/${encodeURIComponent(parameters.sessionID)}/synthetic`, {
      id: parameters.id,
      text: parameters.text,
      description: parameters.description,
      metadata: parameters.metadata,
      ...(parameters.resume ? {} : { resume: false }),
    }, options?.signal, [409]);
    if (result.response.status === 409) return successfulResult(result, false);
    return result.response.ok ? successfulResult(result, true) : failedResult(result);
  };

  const interruptRequest = (sessionID: string, body: { withdrawInboxIds?: string[] }, options?: RequestOptions) =>
    request("POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`, body, options?.signal, body.withdrawInboxIds ? [400] : []);

  const interruptWithInbox = async (sessionID: string, ids: string[], options?: RequestOptions): Promise<FieldsResult<{ withdrawnInboxIds?: string[] }>> => {
    if (!durableInbox) return unsupportedResult(baseUrl, "session.interrupt.inbox");
    const result = await interruptRequest(sessionID, { withdrawInboxIds: ids }, options);
    if (!result.response.ok) return failedResult(result);
    const data = responseData(result.payload);
    const invalid = () => failedResult<{ withdrawnInboxIds?: string[] }>({ ...result, payload: { name: "InvalidV2InterruptResponse" } });
    if (!isRecord(data) || typeof data.interrupted !== "boolean") return invalid();
    const withdrawn = data.withdrawnInboxIds;
    if (withdrawn === undefined) return successfulResult(result, {});
    if (!Array.isArray(withdrawn) || new Set(withdrawn).size !== withdrawn.length) return invalid();
    const matched = ids.filter(id => withdrawn.includes(id));
    return matched.length === withdrawn.length ? successfulResult(result, { withdrawnInboxIds: matched }) : invalid();
  };

  async function nativePersistentAvailable(model: PromptParameters["model"], signal?: AbortSignal) {
    if (cloudEngine || externalOperations || !model) return false;
    const catalog = await request("GET", "/api/model", undefined, signal);
    if (!catalog.response.ok) return false;
    const matches = responseItems(catalog.payload).map(item => mapV2Model(item, true))
      .filter(item => item?.providerID === model.providerID && item.id === model.modelID);
    return matches.length === 1 && !!matches[0]?.variants?.persistent;
  }

  const session = {
    list: async (
      parameters: DirectoryParameters & { limit?: number; cursor?: string; archived?: boolean } = {},
      options?: RequestOptions,
    ): Promise<FieldsResult<Session[]> & { nextCursor?: string | null }> => {
      const query = new URLSearchParams();
      if (parameters.limit !== undefined) query.set("limit", String(parameters.limit));
      if (parameters.cursor !== undefined) query.set("cursor", parameters.cursor);
      if (externalOperations?.archivedSessions === "separate" && parameters.archived !== undefined && !parameters.cursor) {
        query.set("archived", String(parameters.archived));
      }
      const suffix = query.size ? `?${query.toString()}` : "";
      const [result, showArchived] = await Promise.all([
        request("GET", `/api/session${suffix}`, undefined, options?.signal),
        archiveSupported(),
      ]);
      if (!result.response.ok) return failedResult(result);
      const next = readRecord(result.payload, "cursor")?.next;
      if (!Array.isArray(responseData(result.payload)) || (next !== undefined && next !== null && typeof next !== "string")) {
        return failedResult({ ...result, payload: { name: "InvalidV2SessionListResponse" } });
      }
      const data = responseItems(result.payload).flatMap((item) => {
        const mapped = mapV2Session(item, directory, undefined, showArchived, cloudEngine);
        return mapped ? [mapped] : [];
      });
      return { ...successfulResult(result, data), nextCursor: next ?? null };
    },
    create: createSession,
    get: getSession,
    message: async (
      parameters: SessionParameters & { messageID: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<V2MappedMessage>> => {
      const result = await request(
        "GET",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/message/${encodeURIComponent(parameters.messageID)}`,
        undefined,
        options?.signal,
        [404],
      );
      if (!result.response.ok) return failedResult(result);
      const mapped = mapV2Message(responseData(result.payload), parameters.sessionID, taskSessions, cloudEngine);
      if (mapped) {
        await verifyMessageBudgetReceipt(mapped, options?.signal);
        return successfulResult(result, mapped);
      }
      return failedResult({ ...result, payload: { name: "InvalidV2MessageResponse" } });
    },
    messages: async (
      parameters: SessionParameters & { limit?: number; before?: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<V2MappedMessage[]> & Pick<OpenworkSessionHistory, "pagination">> => {
      const limit = parameters.limit === undefined ? undefined : Math.min(parameters.limit, 200);
      if ((parameters.limit !== undefined && (!Number.isInteger(parameters.limit) || parameters.limit <= 0))
        || (parameters.before !== undefined && limit === undefined)) {
        throw new Error("A session history page requires a positive integer limit.");
      }
      let before = parameters.before;
      const seen = new Set<string>();
      if (before !== undefined) seen.add(before);
      const data: V2MappedMessage[] = [];
      while (true) {
        options?.signal?.throwIfAborted();
        const query = new URLSearchParams();
        if (limit !== undefined) query.set("limit", String(limit));
        if (before !== undefined) query.set("cursor", before);
        const suffix = query.size ? `?${query.toString()}` : "";
        const result = await request(
          "GET",
          `/api/session/${encodeURIComponent(parameters.sessionID)}/message${suffix}`,
          undefined,
          options?.signal,
        );
        options?.signal?.throwIfAborted();
        if (!result.response.ok) return failedResult(result);
        const items = responseData(result.payload);
        const hasCursor = isRecord(result.payload) && "cursor" in result.payload;
        const cursor = readRecord(result.payload, "cursor");
        const next = cursor?.next ?? undefined;
        if (!Array.isArray(items)
          || (hasCursor && (!cursor || (next !== undefined && (typeof next !== "string" || !next))))
          || (hasCursor && Array.isArray(items) && (items.length > 0) !== (next !== undefined))
          || (!hasCursor && before !== undefined)) {
          return failedResult({ ...result, payload: { name: "InvalidV2MessagePageResponse" } });
        }
        if (typeof next === "string" && seen.has(next)) {
          return failedResult({ ...result, payload: { name: "InvalidV2MessagePageResponse", message: "Session history pagination cursor did not advance." } });
        }
        const page: V2MappedMessage[] = [];
        for (const item of hasCursor ? items.toReversed() : items) {
          const mapped = mapV2Message(item, parameters.sessionID, taskSessions, cloudEngine);
          const previous = page.at(-1);
          if (mapped) page.push(mapped);
          else if (previous && readString(item, "type") === "compaction" && readString(item, "status") === "completed") {
            page.splice(-1, 1, { ...previous, info: { ...previous.info, compacted: true } });
          }
        }
        await Promise.all(page.map(message => verifyMessageBudgetReceipt(message, options?.signal)));
        options?.signal?.throwIfAborted();
        data.push(...(hasCursor ? page.toReversed() : page));
        if (limit !== undefined) {
          return {
            ...successfulResult(result, hasCursor ? data.toReversed() : data),
            ...(hasCursor ? { pagination: { before: parameters.before, nextCursor: typeof next === "string" ? next : null, limit } } : {}),
          };
        }
        if (typeof next !== "string") return successfulResult(result, hasCursor ? data.toReversed() : data);
        seen.add(next);
        before = next;
      }
    },
    todo: async (parameters: SessionParameters): Promise<FieldsResult<never[]>> =>
      localResult(baseUrl, `/api/session/${encodeURIComponent(parameters.sessionID)}/todo`, []),
    status: async (
      _parameters: DirectoryParameters = {},
      options?: RequestOptions,
    ): Promise<FieldsResult<Record<string, SessionStatus>>> => {
      const result = await request("GET", "/api/session/active", undefined, options?.signal);
      if (!result.response.ok) return failedResult(result);
      const data = responseData(result.payload);
      if (!isRecord(data)) return failedResult({ ...result, payload: { name: "InvalidV2SessionActiveResponse" } });
      const statuses: Record<string, SessionStatus> = {};
      for (const [sessionID, active] of Object.entries(data)) {
        if (readString(active, "type") === "running") statuses[sessionID] = { type: "busy" };
      }
      return successfulResult(result, statuses);
    },
    setModel: async (
      parameters: SetSessionModelParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Record<string, never>>> => {
      if (parameters.variant === "persistent" && !await nativePersistentAvailable(parameters.model, options?.signal)) {
        return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
      }
      if (reservedEffort(parameters.variant)) return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
      const modelResult = await request(
        "POST",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/model`,
        { model: {
          providerID: parameters.model.providerID,
          id: parameters.model.modelID,
          ...(parameters.variant === undefined ? {} : { variant: parameters.variant ?? "default" }),
        } },
        options?.signal,
      );
      return modelResult.response.ok ? successfulResult(modelResult, {}) : failedResult(modelResult);
    },
    promptAsync: async (
      parameters: PromptParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Record<string, never>>> => {
      if (parameters.variant === "persistent" && !await nativePersistentAvailable(parameters.model, options?.signal)) {
        return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
      }
      const turn = parameters.persistent;
      if (turn || reservedEffort(parameters.variant)) {
        if (!turn || !currentPersistentTurn(turn, parameters.model) || turn.variant !== parameters.variant || parameters.delivery === "steer") {
          return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
        }
        const catalog = await request("GET", "/api/model", undefined, options?.signal);
        if (!catalog.response.ok) return failedResult(catalog);
        const routes = responseItems(catalog.payload).map(item => mapV2Model(item))
          .filter(model => model?.providerID === turn.providerID && model.id === turn.modelID);
        if (routes.length !== 1 || !routes[0] || !supportsTurn({
          persistent: persistentCapability(routes[0]), behaviors: behaviorCapabilities(routes[0]),
        }, turn) || !turn.current()) {
          return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
        }
      }
      if (externalOperations) {
        const path = `/api/session/${encodeURIComponent(parameters.sessionID)}/prompt`;
        const parts = parameters.parts ?? [];
        if (!externalOperations.prompt) return unsupportedResult(baseUrl, "session.prompt");
        const { words, context } = v2PromptSections(parts);
        const blocks = context.filter((block) => block.trim());
        const skillNames = new Set<string>();
        for (const part of parts) {
          const skill = selectedSkill(part);
          if (!skill) continue;
          const name = readString(skill, "name")?.trim();
          if (!externalOperations.librarySkillContext || !name || name.length > 160 || /[\\/\r\n]/.test(name)) {
            return unsupportedResult(baseUrl, "skill.attachment", "Choose a skill from the Library and send again. Nothing was sent.");
          }
          skillNames.add(name);
        }
        if (skillNames.size && externalOperations.librarySkillContext) blocks.push(externalOperations.librarySkillContext([...skillNames]));
        try {
          const admission = await externalOperations.prompt({
            sessionID: parameters.sessionID,
            ...(parameters.messageID ? { messageID: parameters.messageID } : {}),
            text: words,
            ...(blocks.length ? { context: blocks.join("\n\n") } : {}),
            files: externalPromptFiles(parts),
            ...(parameters.agent ? { agent: parameters.agent } : {}),
            ...(parameters.model ? { model: parameters.model } : {}),
            ...(parameters.variant === undefined ? {} : { variant: parameters.variant }),
            ...(parameters.expectedBindingRevision === undefined ? {} : { expectedBindingRevision: parameters.expectedBindingRevision }),
            ...(parameters.delivery ? { delivery: parameters.delivery } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
          });
          return localResult(baseUrl, path, {}, admission?.status);
        } catch (error) {
          return externalFailure(baseUrl, path, error);
        }
      }
      if (!parameters.model) {
        return {
          error: { name: "ModelRequiredInV2Preview" },
          request: new Request(`${baseUrl}/api/session/${encodeURIComponent(parameters.sessionID)}/model`),
          response: new Response(null, { status: 400 }),
        };
      }
      const selections = (parameters.parts ?? []).flatMap((part) => {
        const selection = selectedSkill(part);
        return selection ? [selection] : [];
      });
      const skills: { id: string }[] = [];
      if (selections.length) {
        let resolution: SkillResolution = { missing: "(unknown)" };
        for (const delay of [0, 250, 750, 1_500]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          const catalog = await request("GET", "/api/skill", undefined, options?.signal);
          if (!catalog.response.ok) return failedResult(catalog);
          resolution = resolveSelectedSkills(selections, responseItems(catalog.payload));
          if (!("missing" in resolution)) break;
        }
        if ("missing" in resolution) {
          return unsupportedResult(baseUrl, "skill.attachment", `Selected skill ${resolution.missing} is not available in OpenCode v2. Nothing was sent.`);
        }
        if ("ambiguous" in resolution) {
          return unsupportedResult(baseUrl, "skill.attachment", `Selected skill ${resolution.ambiguous} matches more than one skill in OpenCode v2 (${resolution.candidates.join(", ")}). Rename one, then send again. Nothing was sent.`);
        }
        skills.push(...resolution.ids.map((id) => ({ id })));
        const permission = await request("POST",
          `/api/session/${encodeURIComponent(parameters.sessionID)}/permission`,
          { action: "skill", resources: skills.map((skill) => skill.id), save: skills.map((skill) => skill.id) },
          options?.signal);
        if (!permission.response.ok) return failedResult(permission);
        const effect = readString(responseData(permission.payload), "effect");
        if (effect !== "allow") {
          const message = effect === "ask"
            ? "Selected skills require permission. Nothing was sent. Choose Always allow for these skills in the permission request, then send again."
            : "Selected skills are not permitted in OpenCode v2. Nothing was sent.";
          return unsupportedResult(baseUrl, "skill.attachment", message);
        }
      }
      const [modelResult, agentResolution] = await Promise.all([
        request(
          "POST",
          `/api/session/${encodeURIComponent(parameters.sessionID)}/model`,
          { model: {
            providerID: parameters.model.providerID,
            id: parameters.model.modelID,
            ...(parameters.variant === undefined ? {} : { variant: parameters.variant }),
          } },
          options?.signal,
        ),
        resolvePromptAgent(parameters.sessionID, parameters.agent, options?.signal),
      ]);
      if (!modelResult.response.ok) return failedResult(modelResult);
      if ("failed" in agentResolution) return failedResult(agentResolution.failed);
      if (agentResolution.agent) {
        const agentResult = await request(
          "POST",
          `/api/session/${encodeURIComponent(parameters.sessionID)}/agent`,
          { agent: agentResolution.agent },
          options?.signal,
        );
        if (!agentResult.response.ok) return failedResult(agentResult);
      }
      if (agentResolution.known) sessionAgents.set(parameters.sessionID, agentResolution.current);
      if (parameters.system !== undefined) {
        const instructions = await request("PUT",
          `/api/experimental/session/${encodeURIComponent(parameters.sessionID)}/instructions/entries/openwork-context`,
          { value: parameters.system }, options?.signal);
        if (!instructions.response.ok) return failedResult(instructions);
      }
      if (turn && !turn.current()) return unsupportedResult(baseUrl, "model.persistent", persistentUnavailable);
      const text = v2PromptText(parameters.parts ?? []);
      const promptResult = await request(
        "POST",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/prompt`,
        {
          text,
          ...(parameters.messageID ? { id: parameters.messageID } : {}),
          delivery: turn ? "queue" : "steer",
          ...(skills.length ? { skills } : {}),
          metadata: { openwork: { showReasoning: readShowThinkingPreference(), ...(readActivitySummaryPreference() ? { activitySummary: true } : {}),
            ...(turn ? { persistentVariant: turn.variant, persistentProviderID: turn.providerID, persistentModelID: turn.modelID } : {}),
          } },
        },
        options?.signal,
      ).catch((cause: unknown) => {
        throw new PromptAdmissionUnknownError({ cause, messageID: parameters.messageID });
      });
      const status = promptResult.response.status;
      if (status === 408 || status >= 500) {
        throw new PromptAdmissionUnknownError({
          cause: promptResult.payload, messageID: parameters.messageID, timedOut: status === 408 || status === 504,
        });
      }
      if (promptResult.response.ok) {
        for (const skill of skills) featureAnalytics.skillInvoked(nativeSkillAnalyticsIdentity(skill.id));
      }
      return promptResult.response.ok ? successfulResult(promptResult, {}) : failedResult(promptResult);
    },
    abort: async (
      parameters: SessionParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<boolean>> => {
      const result = await interruptRequest(parameters.sessionID, {}, options);
      if (!result.response.ok) return failedResult(result);
      const data = responseData(result.payload);
      if (!isRecord(data) || typeof data.interrupted !== "boolean") {
        return failedResult({ ...result, payload: { name: "InvalidV2InterruptResponse" } });
      }
      return successfulResult(result, data.interrupted);
    },
    update: async (
      parameters: SessionUpdateParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Session>> => {
      const archived = parameters.time?.archived;
      if (!parameters.title && archived === undefined) return getSession(parameters, options);
      const result = await request(
        "PATCH",
        `/api/session/${encodeURIComponent(parameters.sessionID)}`,
        {
          ...(parameters.title ? { title: parameters.title } : {}),
          ...(archived === undefined ? {} : { archived: archived > 0 }),
        },
        options?.signal,
      );
      if (!result.response.ok) return failedResult(result);
      const mapped = mapV2Session(result.payload, directory, undefined, await archiveSupported(), cloudEngine);
      const updated = mapped ? successfulResult(result, mapped) : await getSession(parameters, options);
      if (archived !== undefined && updated.data && ((updated.data.time.archived ?? 0) > 0) !== (archived > 0)) {
        if (options?.throwOnError) throw new Error(V2_SESSION_ARCHIVE_UNAVAILABLE);
        return unsupportedResult(baseUrl, "session.archive", V2_SESSION_ARCHIVE_UNAVAILABLE);
      }
      return updated;
    },
    children: async (
      parameters: SessionParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Session[]>> => {
      const children: Session[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      while (true) {
        const query = new URLSearchParams({ parentID: parameters.sessionID, limit: "100" });
        if (cursor) query.set("cursor", cursor);
        const result = await request("GET", `/api/session?${query.toString()}`, undefined, options?.signal);
        if (!result.response.ok) return failedResult(result);
        const next = readRecord(result.payload, "cursor")?.next;
        if (!Array.isArray(responseData(result.payload)) || (next !== undefined && next !== null && typeof next !== "string")) {
          return failedResult({ ...result, payload: { name: "InvalidV2SessionListResponse" } });
        }
        children.push(...responseItems(result.payload).flatMap((item) => {
          const session = mapV2Session(item, directory, undefined, false, cloudEngine);
          return session?.parentID === parameters.sessionID ? [session] : [];
        }));
        if (typeof next !== "string" || !next || children.length > 256) return successfulResult(result, children);
        if (seen.has(next)) return failedResult({ ...result, payload: { name: "InvalidV2SessionListResponse", message: "Session list pagination cursor did not advance." } });
        seen.add(next);
        cursor = next;
      }
    },
    delete: async (
      parameters: SessionParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<boolean>> => {
      if (externalOperations) {
        const path = `/api/session/${encodeURIComponent(parameters.sessionID)}`;
        if (!externalOperations.remove) return unsupportedResult(baseUrl, "session.delete", "Deleting isn’t available for this chat.");
        try {
          await externalOperations.remove(parameters.sessionID, options?.signal);
        } catch (error) {
          if (error instanceof DenApiError) throw error;
          return externalFailure(baseUrl, path, error);
        }
        return localResult(baseUrl, path, true);
      }
      const result = await request(
        "DELETE",
        `/api/session/${encodeURIComponent(parameters.sessionID)}`,
        undefined,
        options?.signal,
      );
      return result.response.ok ? successfulResult(result, true) : failedResult(result);
    },
    fork: async (
      parameters: SessionParameters & { messageID?: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<Session>> => {
      const result = await request(
        "POST",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/fork`,
        parameters.messageID ? { before: parameters.messageID } : {},
        options?.signal,
      );
      if (!result.response.ok) return failedResult(result);
      const mapped = mapV2Session(result.payload, directory, undefined, false, cloudEngine);
      return mapped ? successfulResult(result, mapped) : failedResult({ ...result, payload: { name: "InvalidV2SessionResponse" } });
    },
    revert: async (
      parameters: SessionParameters & { messageID: string; partID?: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<Session>> => {
      if (parameters.partID) return unsupportedResult(baseUrl, "session.revert.part");
      const result = await request("POST", `/api/session/${encodeURIComponent(parameters.sessionID)}/revert/stage`, {
        messageID: parameters.messageID, files: true,
      }, options?.signal);
      return result.response.ok ? getSession(parameters, options) : failedResult(result);
    },
    unrevert: async (
      parameters: SessionParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Session>> => {
      const result = await request("DELETE", `/api/session/${encodeURIComponent(parameters.sessionID)}/revert`, undefined, options?.signal);
      return result.response.ok ? getSession(parameters, options) : failedResult(result);
    },
    summarize: async (
      parameters: SessionParameters & { providerID?: string; modelID?: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<boolean>> => {
      const path = `/api/session/${encodeURIComponent(parameters.sessionID)}`;
      if (parameters.providerID && parameters.modelID) {
        const selected = await request("POST", `${path}/model`, {
          model: { providerID: parameters.providerID, id: parameters.modelID },
        }, options?.signal);
        if (!selected.response.ok) return failedResult(selected);
      }
      const result = await request("POST", `${path}/compact${locationQuery}`, {}, options?.signal);
      return result.response.ok ? successfulResult(result, true) : failedResult(result);
    },
    shell: async (
      parameters: SessionParameters & { command: string; messageID?: string },
      options?: RequestOptions,
    ): Promise<FieldsResult<Record<string, never>>> => {
      const result = await request("POST", `/api/session/${encodeURIComponent(parameters.sessionID)}/shell`, {
        command: parameters.command,
        ...(parameters.messageID ? { id: parameters.messageID } : {}),
      }, options?.signal);
      return result.response.ok ? successfulResult(result, {}) : failedResult(result);
    },
    command: async (
      parameters: SessionCommandParameters,
      options?: RequestOptions,
    ): Promise<FieldsResult<Record<string, never>>> => {
      const model = parseCommandModel(parameters.model);
      const [modelResult, agentResolution] = await Promise.all([
        model
          ? request("POST", `/api/session/${encodeURIComponent(parameters.sessionID)}/model`, { model: {
            providerID: model.providerID,
            id: model.modelID,
            ...(parameters.variant === undefined ? {} : { variant: parameters.variant }),
          } }, options?.signal)
          : null,
        parameters.agent ? resolvePromptAgent(parameters.sessionID, parameters.agent, options?.signal) : null,
      ]);
      if (modelResult && !modelResult.response.ok) return failedResult(modelResult);
      if (agentResolution && "failed" in agentResolution) return failedResult(agentResolution.failed);
      if (agentResolution?.agent) {
        const agentResult = await request("POST", `/api/session/${encodeURIComponent(parameters.sessionID)}/agent`,
          { agent: agentResolution.agent }, options?.signal);
        if (!agentResult.response.ok) return failedResult(agentResult);
      }
      sessionAgents.delete(parameters.sessionID);
      const result = await request(
        "POST",
        `/api/session/${encodeURIComponent(parameters.sessionID)}/command`,
        { name: parameters.command, text: parameters.arguments },
        options?.signal,
      );
      return result.response.ok ? successfulResult(result, {}) : failedResult(result);
    },
  };

  const listCommands = async (options?: RequestOptions): Promise<FieldsResult<V2CommandListItem[]>> => {
    if (externalOperations?.commands) return localResult(baseUrl, "/api/command", [...externalOperations.commands]);
    let commands = await request("GET", "/api/command", undefined, options?.signal);
    for (const delay of [250, 750, 1_500]) {
      if (!commands.response.ok || responseItems(commands.payload).length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      commands = await request("GET", "/api/command", undefined, options?.signal);
    }
    if (!commands.response.ok) return failedResult(commands);
    const skills = await request("GET", "/api/skill", undefined, options?.signal);
    return successfulResult(commands, mergeV2CommandCatalog(
      responseItems(commands.payload),
      skills.response.ok ? responseItems(skills.payload) : [],
    ));
  };

  const OPENWORK_PROVIDER_NAMES: Record<string, string> = { "claude-agent": "Claude Code" };

  const listProviders = async (
    _parameters: DirectoryParameters = {},
    options?: RequestOptions,
  ): Promise<FieldsResult<ProviderListResponse>> => {
    const modelsResult = await request("GET", "/api/model", undefined, options?.signal);
    if (!modelsResult.response.ok) return failedResult(modelsResult);
    const catalog = responseData(modelsResult.payload);
    if (cloudEngine && Array.isArray(catalog) && catalog.length === 0) {
      return successfulResult(modelsResult, { all: [], connected: [], default: {} });
    }
    const [defaultsResult, providersResult] = await Promise.all([
      request("GET", "/api/model/default", undefined, options?.signal, [404]),
      request("GET", "/api/provider", undefined, options?.signal, [404]),
    ]);
    const providerNames = new Map<string, string>();
    if (providersResult.response.ok) {
      for (const provider of responseItems(providersResult.payload)) {
        if (!isRecord(provider)) continue;
        const id = readString(provider, "id");
        const name = readString(provider, "name");
        if (id && name) providerNames.set(id, name);
      }
    }
    const models = responseItems(modelsResult.payload).flatMap((item) => {
      const mapped = mapV2Model(item, !cloudEngine && !externalOperations);
      return mapped ? [mapped] : [];
    });
    const providersByID = new Map<string, Provider>();
    for (const model of models) {
      const current = providersByID.get(model.providerID);
      if (current) {
        current.models[model.id] = model;
        continue;
      }
      providersByID.set(model.providerID, {
        id: model.providerID,
        name: OPENWORK_PROVIDER_NAMES[model.providerID] ?? providerNames.get(model.providerID) ?? model.providerID,
        source: "config",
        env: [],
        options: {},
        models: { [model.id]: model },
      });
    }
    const all = [...providersByID.values()];
    return successfulResult(modelsResult, {
      all,
      connected: all.map((provider) => provider.id),
      default: defaultsResult.response.ok ? mapDefaultModels(defaultsResult.payload) : {},
    });
  };

  const testSavedModel = async (
    input: Pick<PersonalProviderTestInput, "provider" | "model">,
    signal: AbortSignal,
  ): Promise<PersonalProviderTestResult> => {
    if (signal.aborted) return { outcome: "cancelled" };
    if (!workspaceMount || !auth.token || !isLoopbackOpenworkServerUrl(baseUrl) || cloudEngine || externalOperations) return { outcome: "need_key" };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    try {
      const result = await request("POST", "/api/experimental/generate", {
        prompt: "Reply with OK.",
        model: { providerID: input.provider, id: input.model },
      }, deadline);
      deadline.throwIfAborted();
      const data = responseData(result.payload);
      if (!result.response.ok) return { outcome: personalProviderFailure(result.response.status, data) };
      return { outcome: readString(data, "text")?.trim() ? "working" : "no_reply" };
    } catch {
      return { outcome: signal.aborted ? "cancelled" : "unreachable" };
    }
  };

  const generateWithSmallModel = async (
    parameters: { prompt: string; model: { providerID: string; modelID: string } },
    options?: RequestOptions,
  ): Promise<FieldsResult<{ text: string }>> => {
    const models = await request("GET", "/api/model", undefined, options?.signal);
    if (!models.response.ok) return failedResult(models);
    const result = await request(
      "POST",
      "/api/experimental/generate",
      { prompt: parameters.prompt, model: smallModelRef(responseItems(models.payload), parameters.model) },
      options?.signal,
    );
    const text = result.response.ok ? readString(responseData(result.payload), "text") : undefined;
    return text === undefined ? failedResult(result) : successfulResult(result, { text });
  };

  const generateFromSession = async (
    parameters: { sessionID: string; prompt: string },
    options?: RequestOptions,
  ): Promise<FieldsResult<{ text: string }>> => {
    const result = await request(
      "POST",
      `/api/session/${encodeURIComponent(parameters.sessionID)}/generate`,
      { prompt: parameters.prompt },
      options?.signal,
    );
    const text = result.response.ok ? readString(responseData(result.payload), "text") : undefined;
    return text === undefined ? failedResult(result) : successfulResult(result, { text });
  };

  const adapter = {
    global: {
      health: async (options?: RequestOptions): Promise<FieldsResult<{ healthy: boolean; version: string }>> => {
        const result = await request("GET", "/api/info", undefined, options?.signal);
        if (!result.response.ok) return failedResult(result);
        const data = responseData(result.payload);
        return successfulResult(result, {
          healthy: isRecord(data) && typeof data.version === "string" && typeof data.pid === "number",
          version: readString(data, "version") ?? "v2",
        });
      },
    },
    session,
    config: {
      get: async (): Promise<FieldsResult<Record<string, never>>> => localResult(baseUrl, "/api/config", {}),
      providers: async (
        parameters: DirectoryParameters = {},
        options?: RequestOptions,
      ): Promise<FieldsResult<ConfigProvidersResponse>> => {
        const result = await listProviders(parameters, options);
        if (!result.data) return { error: result.error, request: result.request, response: result.response };
        return { data: { providers: result.data.all, default: result.data.default }, request: result.request, response: result.response };
      },
    },
    provider: {
      list: (parameters?: DirectoryParameters, options?: RequestOptions) => listProviders(parameters, options),
    },
    app: {
      agents: async (
        _parameters: DirectoryParameters = {},
        options?: RequestOptions,
      ): Promise<FieldsResult<Agent[]>> => {
        const result = await readAgentCatalog(options?.signal);
        return result.response.ok ? successfulResult(result, agentCatalog) : failedResult(result);
      },
    },
    command: {
      list: (_parameters?: DirectoryParameters, options?: RequestOptions) => listCommands(options),
    },
    permission: {
      list: listPermissions,
      reply: replyPermission,
      respond: respondPermission,
    },
    question: {
      list: listQuestions,
      reply: settleQuestion,
      reject: (parameters: DirectoryParameters & { requestID: string }, options?: RequestOptions) => settleQuestion(parameters, options),
    },
    v2: {
      session: {
        permission: {
          list: listSessionPermissions,
          reply: replySessionPermission,
        },
      },
    },
    find: {
      files: async (): Promise<FieldsResult<never[]>> => localResult(baseUrl, "/api/fs/find", []),
    },
    mcp: {
      status: async (
        _parameters: DirectoryParameters = {},
        options?: RequestOptions,
      ): Promise<FieldsResult<McpStatusMap>> => {
        const result = await request("GET", "/api/mcp", undefined, options?.signal);
        if (!result.response.ok) return failedResult(result);
        const statuses = mapV2McpStatuses(result.payload);
        if (!statuses) return failedResult({ ...result, payload: { name: "InvalidV2McpCatalogResponse" } });
        return successfulResult(result, statuses);
      },
    },
    event: {
      subscribe: async (
        _parameters?: DirectoryParameters,
        options?: RequestOptions,
      ): Promise<{ stream: AsyncGenerator<OpencodeEvent> }> => {
        const headers = new Headers({ Accept: "text/event-stream" });
        if (!cloudEngine && auth.token) headers.set("Authorization", `Bearer ${auth.token}`);
        const eventRequest = new Request(`${baseUrl}/api/event`, {
          headers,
          ...(options?.signal ? { signal: options.signal } : {}),
        });
        const response = await fetchImpl(eventRequest);
        if (!response.ok) {
          const error = new Error(errorMessage(await readPayload(response)));
          Object.assign(error, { status: response.status, response });
          throw error;
        }
        dispatchProviderCatalogChanged({ baseUrl, directory, reason: "reconnect" });
        return {
          stream: translateV2Events(response, options?.signal, async (sessionID, signal) => {
            const result = await request("GET", `/api/session/${encodeURIComponent(sessionID)}`, undefined, signal);
            return result.response.ok ? mapV2Session(result.payload, undefined) : null;
          }, taskSessions, directory, (eventDirectory, reason) => dispatchProviderCatalogChanged({ baseUrl, directory: eventDirectory ?? directory, ...(reason ? { reason } : {}) }), verifyBudgetReceipt, durableInbox, cloudEngine),
        };
      },
    },
  };

  Object.assign(compatibilityClient.global, adapter.global);
  Object.assign(compatibilityClient.session, adapter.session);
  Object.assign(compatibilityClient.config, adapter.config);
  Object.assign(compatibilityClient.provider, adapter.provider);
  Object.assign(compatibilityClient.app, adapter.app);
  Object.assign(compatibilityClient.command, adapter.command);
  Object.assign(compatibilityClient.permission, adapter.permission);
  Object.assign(compatibilityClient.question, adapter.question);
  Object.assign(compatibilityClient.v2.session.permission, adapter.v2.session.permission);
  Object.assign(compatibilityClient.find, adapter.find);
  Object.assign(compatibilityClient.mcp, adapter.mcp);
  Object.assign(compatibilityClient.event, adapter.event);
  v2Clients.add(compatibilityClient);
  const fetchRunningJobs = async (sessionId?: string, options?: RequestOptions): Promise<FieldsResult<WorkspaceRunningJob[]>> => {
    const query = new URLSearchParams({ status: "running" });
    if (sessionId !== undefined) query.set("sessionID", sessionId);
    if (directory && !cloudEngine) query.set("location[directory]", directory);
    const result = await request("GET", `/api/experimental/job?${query}`, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    if (!Array.isArray(responseData(result.payload))) return failedResult({ ...result, payload: { name: "InvalidV2JobListResponse" } });
    return successfulResult(result, responseItems(result.payload).flatMap((item) => {
      const entry = readWorkspaceRunningJob(item);
      return entry && (sessionId === undefined || entry.sessionId === sessionId) ? [entry] : [];
    }));
  };

  const listRunningWorkspaceJobs = (options?: RequestOptions) => fetchRunningJobs(undefined, options);
  const listRunningJobs = async (sessionId: string, options?: RequestOptions): Promise<FieldsResult<RunningJob[]>> => {
    const result = await fetchRunningJobs(sessionId, options);
    return result.data === undefined ? result : { ...result, data: result.data.map(({ job }) => job) };
  };

  const cancelRunningJob = async (sessionId: string, jobId: string): Promise<FieldsResult<void>> => {
    const current = await listRunningJobs(sessionId);
    if (current.data === undefined) return current;
    const job = current.data.find(job => job.id === jobId);
    if (!job) throw new Error("This job is no longer running in this conversation.");
    if (cloudEngine) {
      if (job.kind !== "subagent") return unsupportedResult(baseUrl, "job.cancel");
      const children = await session.children({ sessionID: sessionId });
      if (children.data === undefined) return children;
      if (!children.data.some(child => child.id === job.childSessionId && child.id !== sessionId)) {
        throw new Error("This task is no longer part of this conversation.");
      }
      const result = await session.abort({ sessionID: job.childSessionId });
      if (result.data === undefined) return result;
      return { ...result, data: undefined };
    }
    return mutation(request("POST", `/api/experimental/job/${encodeURIComponent(jobId)}/cancel${locationQuery}`));
  };

  const listUndeliveredInput = async (sessionID: string, options?: RequestOptions): Promise<FieldsResult<UndeliveredInput[]>> => {
    const result = await request("GET", `/api/session/${encodeURIComponent(sessionID)}/inbox`, undefined, options?.signal, [404]);
    if (!result.response.ok) return failedResult(result);
    if (!Array.isArray(responseData(result.payload))) return failedResult({ ...result, payload: { name: "InvalidV2InboxResponse" } });
    return successfulResult(result, responseItems(result.payload).flatMap((item) => {
      const id = readString(item, "id");
      const payload = readRecord(item, "payload");
      const text = readString(payload, "text");
      if (!id || readString(item, "type") !== "user" || text === undefined) return [];
      if (!durableInbox) return [{ id, text: splitV2Prompt(text).segments.map((segment) => segment.kind === "attachment" ? "" : segment.text).join("").trim() }];
      const files = payload?.files;
      const attachmentNames = Array.isArray(files) ? files.flatMap((file: unknown) => {
        const name = readString(file, "path") ?? readString(file, "name");
        return name ? [name] : [];
      }) : [];
      const reason = readString(item, "status") === "held" ? readString(item, "reason") : undefined;
      return [{ id, text, attachmentNames, ...(reason ? { reason } : {}) }];
    }));
  };

  const cancelUndeliveredInput = (sessionID: string, inboxID: string, options?: RequestOptions): Promise<FieldsResult<void>> =>
    mutation(request("DELETE", `/api/session/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(inboxID)}`, undefined, options?.signal, [404, 409]));

  const listRunningShells = async (options?: RequestOptions): Promise<FieldsResult<EngineShell[]>> => {
    const query = directory ? `?${new URLSearchParams({ "location[directory]": directory }).toString()}` : "";
    const result = await request("GET", `/api/shell${query}`, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    if (!Array.isArray(responseData(result.payload))) return failedResult({ ...result, payload: { name: "InvalidV2ShellListResponse" } });
    return successfulResult(result, responseItems(result.payload).flatMap((item) => {
      const shell = readEngineShell(item);
      return shell && shell.status === "running" ? [shell] : [];
    }));
  };

  const removeBackgroundShell = async (
    parameters: { shellID: string; sessionID: string },
    options?: RequestOptions,
  ): Promise<FieldsResult<void>> => {
    const query = directory ? `?${new URLSearchParams({ "location[directory]": directory }).toString()}` : "";
    const path = `/api/shell/${encodeURIComponent(parameters.shellID)}${query}`;
    const current = await request("GET", path, undefined, options?.signal);
    if (!current.response.ok) return failedResult(current);
    const shell = readEngineShell(responseData(current.payload));
    if (!shell || shell.sessionID !== parameters.sessionID) {
      throw new Error("The background task does not belong to this conversation.");
    }
    const result = await request("DELETE", path, undefined, options?.signal);
    if (!result.response.ok) return failedResult(result);
    return successfulResult(result, undefined);
  };

  type IntegrationRef = { integrationID: string };
  type AccountRef = IntegrationRef & { credentialID: string };
  type IntegrationAttempt = IntegrationRef & { attemptID: string };
  type FormInput = { answer?: Record<string, unknown> };
  const integrationPath = ({ integrationID }: IntegrationRef) => "/api/integration/" + encodeURIComponent(integrationID);
  const accountPath = (ref: AccountRef) => integrationPath(ref) + "/connections/" + encodeURIComponent(ref.credentialID);
  const attemptPath = (ref: IntegrationAttempt) => integrationPath(ref) + "/connect/oauth/" + encodeURIComponent(ref.attemptID);
  const locationQuery = directory ? "?" + new URLSearchParams({ "location[directory]": directory }) : "";
  const integrationRequest = (method: string, path: string, body?: Record<string, unknown>, options?: RequestOptions) =>
    request(method, path + locationQuery, body, options?.signal, [], options?.saveRefusedKey);

  const mutation = async (pending: Promise<TransportResult>): Promise<FieldsResult<void>> => {
    const result = await pending;
    if (!result.response.ok) return failedResult(result);
    return result.response.status === 204
      ? successfulResult(result, undefined)
      : failedResult({ ...result, payload: { name: "InvalidIntegrationResponse" } });
  };

  const integration = {
    list: async (options?: RequestOptions): Promise<FieldsResult<unknown[]>> => {
      const read = () => integrationRequest("GET", "/api/integration", undefined, options);
      let result = await read();
      for (const delay of [250, 750, 1500]) {
        const items = responseData(result.payload);
        if (!result.response.ok || !Array.isArray(items) || items.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
        result = await read();
      }
      if (!result.response.ok) return failedResult(result);
      const items = responseData(result.payload);
      return Array.isArray(items)
        ? successfulResult(result, items)
        : failedResult({ ...result, payload: { name: "InvalidIntegrationCatalog" } });
    },
    connectKey: ({ key, answer, ...ref }: IntegrationRef & FormInput & { key: string }, options?: RequestOptions) =>
      mutation(integrationRequest("POST", integrationPath(ref) + "/connect/key", { key, answer }, options)),
    connectOAuth: async ({ methodID, answer, ...ref }: IntegrationRef & FormInput & { methodID: string }, options?: RequestOptions) => {
      const result = await integrationRequest("POST", integrationPath(ref) + "/connect/oauth", { methodID, answer }, options);
      if (!result.response.ok) return failedResult<unknown>(result);
      const attempt = responseData(result.payload);
      return isRecord(attempt) && readString(attempt, "attemptID") && readString(attempt, "url") && (attempt.mode === "auto" || attempt.mode === "code")
        ? successfulResult(result, attempt)
        : failedResult<unknown>({ ...result, payload: { name: "InvalidOAuthAttempt" } });
    },
    oauthStatus: async (ref: IntegrationAttempt, options?: RequestOptions) => {
      const result = await integrationRequest("GET", attemptPath(ref), undefined, options);
      if (!result.response.ok) return failedResult<unknown>(result);
      const entry = responseData(result.payload);
      return isRecord(entry) && ["pending", "complete", "failed", "expired"].includes(readString(entry, "status") ?? "")
        ? successfulResult(result, entry)
        : failedResult<unknown>({ ...result, payload: { name: "InvalidOAuthStatus" } });
    },
    completeOAuth: ({ code, ...ref }: IntegrationAttempt & { code: string }, options?: RequestOptions) =>
      mutation(integrationRequest("POST", attemptPath(ref) + "/complete", { code }, options)),
    cancelOAuth: (ref: IntegrationAttempt, options?: RequestOptions) =>
      mutation(integrationRequest("DELETE", attemptPath(ref), undefined, options)),
    replaceKey: ({ key, answer, ...ref }: AccountRef & FormInput & { key: string }, options?: RequestOptions) =>
      mutation(integrationRequest("POST", accountPath(ref) + "/replace", { key, answer }, options)),
    activateAccount: (ref: AccountRef, options?: RequestOptions) =>
      mutation(integrationRequest("POST", accountPath(ref) + "/activate", undefined, options)),
    renameAccount: ({ label, ...ref }: AccountRef & { label: string }, options?: RequestOptions) =>
      mutation(integrationRequest("PATCH", accountPath(ref), { label }, options)),
    removeAccount: (ref: AccountRef, options?: RequestOptions) =>
      mutation(integrationRequest("DELETE", accountPath(ref), undefined, options)),
    disconnect: (ref: IntegrationRef, options?: RequestOptions) =>
      mutation(request("DELETE", integrationPath(ref) + "/connections" + (locationQuery ? locationQuery + "&" : "?") + "single=true", undefined, options?.signal)),
  };

  const mcpOAuthMethod = async (name: string, signal?: AbortSignal) => {
    const catalog = await integrationRequest("GET", "/api/mcp", undefined, { signal });
    const server = responseItems(catalog.payload).find(item => readString(item, "name") === name);
    const integrationID = readString(server, "integrationID");
    if (!catalog.response.ok || !integrationID) throw new Error("MCP server not found: " + name);
    const detail = await integrationRequest("GET", integrationPath({ integrationID }), undefined, { signal });
    const item = responseData(detail.payload);
    const methods = isRecord(item) && Array.isArray(item.methods) ? item.methods : [];
    const methodID = readString(methods.find(method => readString(method, "type") === "oauth"), "id");
    if (!detail.response.ok || readString(item, "id") !== integrationID ||
        readString(readRecord(item, "metadata"), "source") !== "mcp" || !methodID) {
      throw new Error("This MCP server does not support OAuth.");
    }
    return { integrationID, methodID };
  };

  const providerTarget = { client: compatibilityClient, baseUrl, integration };
  const forProviderWorkspace = (workspaceID: string | null): typeof providerTarget | null => {
    if (cloudEngine || !isOpencodeV2BaseUrl(baseUrl)) return providerTarget;
    const mountedWorkspace = parseOpenworkWorkspaceIdFromUrl(baseUrl);
    if (mountedWorkspace) return !workspaceID || workspaceID === mountedWorkspace ? providerTarget : null;
    if (!workspaceID) return null;
    const mount = baseUrl.replace(/\/opencode2$/, "/workspace/" + encodeURIComponent(workspaceID) + "/opencode2");
    const scoped = createClientV2(mount, directory, auth);
    return { client: scoped, baseUrl: mount, integration: scoped.integration };
  };

  const client = Object.assign(compatibilityClient, {
    discoverPluginAgents,
    refreshPluginAgents,
    integration, forProviderWorkspace, mcpOAuthMethod,
    listRunningJobs,
    listRunningWorkspaceJobs,
    cancelRunningJob,
    listRunningShells,
    removeBackgroundShell,
    listUndeliveredInput,
    cancelUndeliveredInput,
    interruptWithInbox,
    wakePersistentRest,
    durableInbox,
    archivedSessions: externalOperations?.archivedSessions,
    testSavedModel,
    generateWithSmallModel,
    generateFromSession,
    sessionRunEnd,
    sessionLastTurn,
    sessionContextUsage,
    addSessionNote,
    clearSessionSideChatOwnership,
    restoreSessionSideChatOwnership,
    listSessionsPage: session.list, listMessagesPage: session.messages,
    listSessionQuestions: (parameters: SessionParameters, options?: RequestOptions) => listQuestions(parameters, options),
    replySessionQuestion: (parameters: SessionParameters & { requestID: string; answers: string[][] }, options?: RequestOptions) =>
      settleQuestion(parameters, options),
    rejectSessionQuestion: (parameters: SessionParameters & { requestID: string }, options?: RequestOptions) =>
      settleQuestion(parameters, options),
  });
  return client as typeof client & {
    session: typeof client.session & Pick<typeof adapter.session, "setModel" | "promptAsync" | "summarize">;
  };
}

export type OpencodeV2Client = ReturnType<typeof createClientV2>;

export type UndeliveredInput = { id: string; text: string; reason?: string; attachmentNames?: string[] };
