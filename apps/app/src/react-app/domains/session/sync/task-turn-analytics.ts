import { AttachmentUploadError } from "./attachment-upload-error";
import { captureTaskTurnEvent, captureOnboardingOutput, isAnalyticsEnabled, taskRunQuality } from "@/app/lib/analytics";
import { rememberCompletedTurn } from "./task-outcome-feedback";
import { createPromptMessageID, isPromptAdmissionUnknown } from "@/app/lib/opencode";
import type { ComposerDraft, ModelRef } from "@/app/types";
import { createTaskTurnTracker, toolCallOutcomes, type TaskTurnOrigin } from "@openwork/product-analytics";
import type { OpenworkSessionHistory } from "@/app/lib/openwork-server";
import { presentOpencodeSessionError, taskRunErrorAnalytics, type OpencodeSessionErrorKind } from "./session-error";

export const taskTurns = createTaskTurnTracker({
  quality: taskRunQuality,
  storage: () => typeof window === "undefined" ? undefined : window.localStorage,
  persistEnabled: isAnalyticsEnabled,
  capture: captureTaskTurnEvent,
  onOutput: captureOnboardingOutput,
  onCompleted: rememberCompletedTurn,
});

export function taskTurnScope(baseUrl: string, sessionId: string) {
  return JSON.stringify([baseUrl.replace(/\/+$/, ""), sessionId]);
}

export function observeTaskTurnTool(scope: string, part: Parameters<typeof toolCallOutcomes>[0] & { callID: string }) {
  taskTurns.tool(scope, part.messageID, part.callID);
  for (const outcome of toolCallOutcomes(part)) taskTurns.toolResult(scope, part.messageID, outcome);
}

export function sessionTurnMessageId(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  for (const key of ["userMessageID", "promptMessageID", "messageID"]) {
    const id: unknown = Reflect.get(value, key);
    if (typeof id === "string") return id;
  }
}

export function observeTaskTurnSnapshot(baseUrl: string, snapshot: Pick<OpenworkSessionHistory, "messages" | "status"> & { session: { id: string } }) {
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
      if (part.type === "tool") observeTaskTurnTool(scope, part);
      const text = part.type === "text" && !part.synthetic && !part.ignored && Boolean(part.text.trim());
      const visible = text || part.type === "tool" || part.type === "file" || part.type === "agent"
        || (part.type === "reasoning" && Boolean(part.text.trim()));
      if (visible) taskTurns.output(scope, info.id, text);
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

export type SendPreparation = {
  readonly startedAt: number;
  step: "session" | "model" | "command" | "access" | "history" | "interruption" | "workspace"
    | "engine" | "group" | "edit_abort" | "edit_revert" | "draft" | "system_context" | "binding";
};

export function startSendPreparation(): SendPreparation {
  return { startedAt: Date.now(), step: "session" };
}

export function trackTaskTurn(input: {
  baseUrl: string;
  sessionId: string;
  draft: ComposerDraft;
  origin: TaskTurnOrigin;
  model?: ModelRef | null;
  workspaceType?: string;
  preparation?: SendPreparation;
  textLength: number;
}) {
  const { draft, preparation } = input;
  const workspaceType = input.workspaceType === "local" || input.workspaceType === "remote" || input.workspaceType === "cloud"
    ? input.workspaceType : "unknown";
  const model = input.model ? { providerId: input.model.providerID, modelId: input.model.modelID } : undefined;
  const turnId = taskTurns.start(taskTurnScope(input.baseUrl, input.sessionId), draft.messageId ?? createPromptMessageID(), input.origin, model, {
    mode: draft.mode ?? "prompt",
    is_command: Boolean(draft.command),
    attachment_count: draft.attachments.length,
    text_length: input.textLength,
    workspace_type: workspaceType,
  }, preparation?.startedAt);
  let requested = false;
  let rejection: { error: unknown; status: number } | undefined;
  return {
    turnId,
    async send<T extends { error?: unknown; response?: Response } | void>(send: () => Promise<T>) {
      requested = true;
      taskTurns.dispatch(turnId);
      const result = await send();
      if (result?.response && !result.response.ok && !isPromptAdmissionUnknown(result.error)) {
        rejection = { error: result.error, status: result.response.status };
      }
      if (!result?.error) {
        taskTurns.accept(turnId);
        if (draft.mode === "shell") taskTurns.completeTurn(turnId);
      }
      return result;
    },
    reject(error: unknown, kind?: OpencodeSessionErrorKind, selected?: ModelRef) {
      if (isPromptAdmissionUnknown(error)) {
        taskTurns.admissionUnknown(turnId, error.timedOut);
        return;
      }
      if (!requested && error instanceof AttachmentUploadError) {
        const status = error.status;
        taskTurns.reject(turnId, "preparation", {
          reason: "attachment_upload_failed", preparation_step: "attachment_upload", workspace_type: workspaceType,
          http_status: status && Number.isInteger(status) && status >= 400 && status <= 599 ? status : null,
        });
        return;
      }
      let structured = rejection?.error ?? error;
      if (error instanceof Error) {
        try { structured = rejection?.error ?? JSON.parse(error.message); } catch {}
      }
      const status = rejection?.status ?? (error instanceof Error && "status" in error ? error.status : undefined);
      if (typeof status === "number") structured = { ...(typeof structured === "object" && structured !== null ? structured : { message: String(structured) }),
        status };
      const presentation = presentOpencodeSessionError(structured);
      const details = taskRunErrorAnalytics(structured, kind ? { ...presentation, kind } : presentation,
        selected ? { providerId: selected.providerID, modelId: selected.modelID } : model, model);
      if (!requested) {
        taskTurns.reject(turnId, "preparation", { ...details, preparation_step: preparation?.step ?? "unknown", workspace_type: workspaceType });
        return;
      }
      const classifiedStage = details.reason === "provider_timeout" || (error instanceof Error && error.name === "TimeoutError") ? "timeout"
        : details.http_status !== null && (details.http_status < 500 || details.http_status === 501)
          ? "explicit_rejection" : "unknown";
      taskTurns.reject(turnId, classifiedStage, details);
    },
    cancel() { taskTurns.cancelPending(turnId); },
  };
}

export type TrackedTaskTurn = ReturnType<typeof trackTaskTurn>;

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
