import { isToolUIPart, type UIMessage } from "ai";

import { isTaskToolPart, taskChildSessionId, type TaskToolPart } from "../../../../lib/build-in-tools";
import { isToolPartInFlight } from "../../../../lib/tool-activity";
import { t } from "@/i18n";

export const NO_NEW_ACTIVITY_AFTER_MS = 60_000;

export function activeDelegatedTasks(messages: UIMessage[]): TaskToolPart[] {
  const calls = new Map<string, TaskToolPart>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (isToolUIPart(part) && isTaskToolPart(part)) calls.set(part.toolCallId, part);
    }
  }
  return [...calls.values()].filter(isToolPartInFlight);
}

function safeToolActivity(part: UIMessage["parts"][number]): string {
  if (!isToolUIPart(part)) return t("session.tool_activity_received");
  const name = part.type === "dynamic-tool" ? part.toolName : part.type.slice(5);
  switch (name) {
    case "bash": case "shell": return t("common.running_a_command");
    case "read": return t("session.reading_files");
    case "write": case "edit": case "apply_patch": return t("session.updating_files");
    case "grep": case "glob": return t("common.searching_files");
    case "webfetch": case "websearch": return t("session.researching_the_web");
    case "task": case "subagent": return t("session.running_a_delegated_task");
    case "todowrite": return t("common.updating_the_plan");
    case "question": return t("session.asking_for_input");
    default: return t("session.using_a_tool");
  }
}

type Progress = {
  latestUserId: string | null;
  latestUserCreated: number | null;
  assistantOutput: boolean;
  revision: string;
  parts: Record<string, string>;
  label: string | null;
  timestamp: number;
  activeStartedAt: number;
};

function fingerprint(value: unknown): string {
  let hash = 2166136261;
  const text = JSON.stringify(value) ?? "";
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return String(hash >>> 0);
}

const partFingerprints = new WeakMap<UIMessage["parts"][number], string>();
function partFingerprint(part: UIMessage["parts"][number], value: () => unknown): string {
  const cached = partFingerprints.get(part);
  if (cached !== undefined) return cached;
  const next = fingerprint(value());
  partFingerprints.set(part, next);
  return next;
}

export function transcriptProgress(messages: UIMessage[], previousParts: Record<string, string> = {}): Progress {
  const parts: Record<string, string> = {};
  let label: string | null = null;
  let timestamp = 0;
  let activeStartedAt = 0;
  let assistantOutput = false;
  let latestUserIndex = -1;
  let latestUserCreated: number | null = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") {
      latestUserIndex = index;
      const metadata = messages[index].metadata;
      const time = metadata && typeof metadata === "object" ? Reflect.get(metadata, "opencode") : undefined;
      const created = time && typeof time === "object" ? Reflect.get(time, "created") : undefined;
      if (typeof created === "number" && Number.isFinite(created)) latestUserCreated = created;
      break;
    }
  }
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role !== "assistant") continue;
    let meaningful = false;
    let active = false;
    for (const [index, part] of message.parts.entries()) {
      const key = `${message.id}:${isToolUIPart(part) ? part.toolCallId : index}`;
      let activity: string;
      if ((part.type === "text" || part.type === "reasoning") && part.text.trim()) {
        parts[key] = partFingerprint(part, () => [part.type, part.text, part.state]);
        activity = part.type === "text" ? t("session.response_updated") : t("session.reasoning_activity_received");
      } else if (isToolUIPart(part)) {
        parts[key] = partFingerprint(part, () => [part.state, part.input,
          part.state === "output-available" ? part.output : null,
          part.state === "output-error" ? part.errorText : null]);
        if (isToolPartInFlight(part)) active = true;
        activity = part.state === "output-available" ? t("session.tool_result_received")
          : part.state === "output-error" ? t("session.tool_reported_an_error")
          : safeToolActivity(part);
      } else if (part.type === "file") {
        parts[key] = partFingerprint(part, () => [part.type, part.url]);
        activity = t("session.file_output_received");
      } else continue;
      if (messageIndex > latestUserIndex) assistantOutput = true;
      if (parts[key] !== previousParts[key]) label = activity;
      meaningful = true;
    }
    if (!meaningful) continue;
    const metadata = message.metadata;
    if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) continue;
    const time = metadata.opencode;
    if (!time || typeof time !== "object") continue;
    for (const key of ["created", "completed"]) {
      const value = Reflect.get(time, key);
      if (typeof value === "number" && Number.isFinite(value)) {
        timestamp = Math.max(timestamp, value);
      }
    }
    const created = Reflect.get(time, "created");
    if (active && messageIndex > latestUserIndex && typeof created === "number" && Number.isFinite(created)) {
      activeStartedAt = activeStartedAt === 0 ? created : Math.min(activeStartedAt, created);
    }
  }
  return {
    latestUserId: messages[latestUserIndex]?.id ?? null,
    latestUserCreated,
    assistantOutput,
    revision: fingerprint(parts), parts, label, timestamp, activeStartedAt,
  };
}

export function lastTaskProgressAt(
  own: number,
  tasks: TaskToolPart[],
  children: Record<string, { lastProgressAt: number }> | undefined,
): number {
  return tasks.reduce((latest, part) => {
    const id = taskChildSessionId(part);
    return Math.max(latest, id ? children?.[id]?.lastProgressAt ?? 0 : 0);
  }, own);
}

export function hasNoNewActivity(input: {
  active: boolean;
  waiting?: boolean;
  retrying?: boolean;
  disconnected?: boolean;
  lastProgressAt: number;
  now: number;
}): boolean {
  return input.active && !input.waiting && !input.retrying && !input.disconnected
    && input.now - input.lastProgressAt > NO_NEW_ACTIVITY_AFTER_MS;
}
