import { captureAnalyticsEvent, captureOnboardingEvent, isAnalyticsEnabled, taskRunQuality } from "@/app/lib/analytics";
import { isPromptAdmissionUnknown } from "@/app/lib/opencode";
import type { ComposerDraft, ModelRef } from "@/app/types";
import { createTaskTurnTracker, type TaskTurnOrigin } from "@openwork/product-analytics";
import type { OpenworkSessionHistory } from "@/app/lib/openwork-server";
import { presentOpencodeSessionError, taskRunErrorAnalytics } from "./session-error";

export const taskTurns = createTaskTurnTracker({
  quality: taskRunQuality,
  storage: () => typeof window === "undefined" ? undefined : window.localStorage,
  persistEnabled: isAnalyticsEnabled,
  capture: captureAnalyticsEvent,
});

export function taskTurnScope(baseUrl: string, sessionId: string) {
  return JSON.stringify([baseUrl.replace(/\/+$/, ""), sessionId]);
}

export function sessionTurnMessageId(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  for (const key of ["userMessageID", "promptMessageID", "messageID"]) {
    const id: unknown = Reflect.get(value, key);
    if (typeof id === "string") return id;
  }
}

export function observeTaskTurnSnapshot(baseUrl: string, snapshot: OpenworkSessionHistory) {
  const scope = taskTurnScope(baseUrl, snapshot.session.id);
  if (!taskTurns.hasOpen(scope)) return;
  const lastReply = new Map<string, OpenworkSessionHistory["messages"][number]>();
  for (const message of snapshot.messages) {
    const { info, parts } = message;
    if (info.role === "user") taskTurns.user(scope, info.id);
    if (info.role !== "assistant" || !taskTurns.hasMessage(scope, info.parentID)) continue;
    const { providerID: providerId, modelID: modelId } = info;
    taskTurns.assistant(scope, info.id, info.parentID, providerId && modelId ? { providerId, modelId } : undefined);
    for (const part of parts) {
      if (part.type === "tool") taskTurns.tool(scope, info.id, part.callID);
      const text = part.type === "text" && !part.synthetic && !part.ignored && Boolean(part.text.trim());
      const visible = text || part.type === "tool" || part.type === "file" || part.type === "agent"
        || (part.type === "reasoning" && Boolean(part.text.trim()));
      if (visible && taskTurns.output(scope, info.id, text)) captureOnboardingEvent("onboarding_reply_received");
    }
    lastReply.set(info.parentID, message);
  }
  if (snapshot.status?.type !== "idle") return;
  for (const [messageId, { info, parts }] of lastReply) {
    if (info.role !== "assistant" || !info.time.completed) continue;
    if (info.error) {
      const error = info.error;
      const presentation = presentOpencodeSessionError(error);
      taskTurns.fail(scope, (model, routeModel) => taskRunErrorAnalytics(error, presentation, model, routeModel),
        { messageId, aborted: presentation.kind === "aborted" });
    } else if (info.finish && !["tool-calls", "error", "aborted", "unknown"].includes(info.finish)
      && !parts.some((part) => part.type === "tool" && ["running", "pending"].includes(part.state.status))) {
      taskTurns.complete(scope, messageId);
    }
  }
}

export function trackTaskTurn(input: {
  baseUrl: string;
  sessionId: string;
  draft: ComposerDraft;
  origin: TaskTurnOrigin;
  model?: ModelRef | null;
  workspaceType?: string;
  textLength: number;
}) {
  return <T extends { error?: unknown } | void>(send: () => Promise<T>) => sendTrackedTaskTurn(input, send);
}

async function sendTrackedTaskTurn<T extends { error?: unknown } | void>(input: Parameters<typeof trackTaskTurn>[0], send: () => Promise<T>) {
  const { draft } = input;
  if (!draft.messageId) return send();
  let turnId: string;
  try {
    turnId = taskTurns.start(taskTurnScope(input.baseUrl, input.sessionId), draft.messageId, input.origin,
      input.model ? { providerId: input.model.providerID, modelId: input.model.modelID } : undefined, {
        mode: draft.mode ?? "prompt",
        is_command: Boolean(draft.command),
        attachment_count: draft.attachments.length,
        text_length: input.textLength,
        workspace_type: input.workspaceType ?? "unknown",
      });
  } catch {
    return send();
  }
  try {
    const result = await send();
    const error = result?.error;
    if (!error) {
      taskTurns.accept(turnId);
      if (draft.mode === "shell") taskTurns.completeTurn(turnId);
    } else if (!isPromptAdmissionUnknown(error)) {
      taskTurns.discard(turnId);
    }
    return result;
  } catch (error) {
    if (!isPromptAdmissionUnknown(error)) taskTurns.discard(turnId);
    throw error;
  }
}

export async function withTaskTurnInterruption<T>(baseUrl: string, sessionId: string, intent: "stopped" | "superseded", interrupt: () => Promise<T>) {
  const marker = taskTurns.intent(taskTurnScope(baseUrl, sessionId), intent);
  try {
    const result = await interrupt();
    if (result !== false) marker.confirm();
    return result;
  } finally {
    marker.clear();
  }
}
