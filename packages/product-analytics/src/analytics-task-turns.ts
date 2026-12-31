import type { ToolCallOutcome } from "./analytics-feature-tools.js";
import type { createRunQualityTracker } from "./analytics-run-quality.js";

const OPEN_TURNS_KEY = "openwork.analytics.openTaskTurns.v1";
export const taskTurnOrigins = ["composer", "queue", "edit_resend", "steer"] as const;
export type TaskTurnOrigin = typeof taskTurnOrigins[number];
export type TaskTurnModel = { providerId: string; modelId: string };
export type TaskTurnProperties = Record<string, string | number | boolean | null>;
export type TaskSendFailureStage = "preparation" | "explicit_rejection" | "confirmed_non_admission" | "timeout" | "unknown";
type Outcome = "send_failed" | "completed" | "errored" | "stopped" | "superseded" | "abandoned";
type Intent = "stopped" | "superseded";
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type Marker = {
  turn_id: string;
  origin: TaskTurnOrigin;
  startedAt: number;
  provider_id: string | null;
  model_id: string | null;
  is_first_run_on_install: boolean;
};
type Turn = {
  scope: string;
  messageId: string;
  marker: Marker;
  routeModel: TaskTurnModel | undefined;
  dispatchedMs?: number;
  acceptedMs?: number;
  firstAssistantMs?: number;
  firstVisiblePartMs?: number;
  firstToolMs?: number;
  firstToolResultMs?: number;
  firstTextMs?: number;
  ownTextMs?: number;
  waitTimer?: ReturnType<typeof setTimeout>;
  accepted: boolean;
  hasText: boolean;
  ownOutput: { visible: boolean; text: boolean };
  assistantIds: Set<string>;
  executionOwner?: string;
  intent?: { outcome: Intent };
  earlyFailure?: TaskTurnProperties;
  admissionTimedOut?: boolean;
  observedRetry?: boolean;
};

function workState(turn: Turn) {
  if (turn.firstToolResultMs !== undefined) return "tool_result";
  if (turn.firstToolMs !== undefined) return "tool_started";
  if (turn.firstTextMs !== undefined) return "text";
  if (turn.firstVisiblePartMs !== undefined) return "visible_part";
  if (turn.firstAssistantMs !== undefined) return "assistant";
  return "none";
}

function runFailure(turn: Turn, details?: TaskTurnProperties) {
  const work = workState(turn);
  const transport = details?.transport_failure;
  const status = details?.http_status;
  const source = details?.http_status_source;
  const response = typeof status === "number" && status >= 100 && status <= 599
    && (source === "error" || source === "cause" || source === "response");
  const stage = transport === "headers_timeout" ? "response_headers"
    : transport === "body_timeout" ? "response_body"
    : transport === "dns" || transport === "refused" || transport === "tls" || transport === "connect_timeout" ? "connection"
    : response ? "response"
    : work === "tool_result" ? "after_tool_result" : work === "tool_started" ? "after_tool_start"
    : work === "text" ? "after_text" : work === "visible_part" ? "after_visible_part"
    : work === "assistant" ? "after_assistant" : "accepted";
  return {
    work_state: work,
    failure_stage: stage,
    response_state: transport === "body_timeout" ? "awaiting_body" : response ? "status_observed" : "unknown",
    failure_layer: details?.responsible === "provider" ? "provider"
      : details?.responsible === "openwork" && details.gateway_request_id ? "gateway" : "unknown",
  };
}

function cancelWait(turn: Turn) {
  if (turn.waitTimer !== undefined) clearTimeout(turn.waitTimer);
  delete turn.waitTimer;
}

function sendFailure(stage: TaskSendFailureStage, details: TaskTurnProperties = {}): TaskTurnProperties {
  return {
    error_kind: "generic", responsible: "unknown", http_status: null, error_code: null,
    provider_error_type: null, gateway_request_id: null,
    ...details,
    failure_stage: stage,
    reason: details.reason && details.reason !== "unknown" ? details.reason : {
      preparation: "preparation_failed", explicit_rejection: "request_rejected",
      confirmed_non_admission: "not_admitted", timeout: "send_timeout", unknown: "unknown",
    }[stage],
    reason_source: details.reason_source && details.reason_source !== "none" ? details.reason_source : {
      preparation: "preparation", explicit_rejection: "submission_response",
      confirmed_non_admission: "admission_check", timeout: "deadline", unknown: "none",
    }[stage],
  };
}

function analyticsModelId(value: unknown) {
  return typeof value === "string" && /^@?[a-z0-9_.-][a-z0-9_.:/+-]{0,239}$/i.test(value)
    && !value.includes("://") && !value.startsWith("../") ? value : null;
}

function readMarkers(raw: string | null | undefined): Marker[] {
  const value: unknown = JSON.parse(raw ?? "[]");
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): Marker[] => {
    if (!item || typeof item !== "object" || !("turn_id" in item) || typeof item.turn_id !== "string"
      || !/^[0-9a-f-]{36}$/i.test(item.turn_id) || !("startedAt" in item) || typeof item.startedAt !== "number"
      || !Number.isFinite(item.startedAt) || !("origin" in item)) return [];
    const origin = taskTurnOrigins.find((candidate) => candidate === item.origin);
    if (!origin) return [];
    return [{ turn_id: item.turn_id, origin, startedAt: item.startedAt,
      provider_id: "provider_id" in item ? analyticsModelId(item.provider_id) : null,
      model_id: "model_id" in item ? analyticsModelId(item.model_id) : null,
      is_first_run_on_install: "is_first_run_on_install" in item && item.is_first_run_on_install === true,
    }];
  });
}

export function createTaskTurnTracker(input: {
  quality: ReturnType<typeof createRunQualityTracker>;
  storage: () => StorageAccess | undefined;
  persistEnabled: () => boolean;
  capture: (event: string, properties: TaskTurnProperties) => void;
  onOutput?: (turnId: string, firstOutput: boolean, firstText: boolean) => void;
  onCompleted?: (scope: string, assistantIds: readonly string[], turnId: string) => void;
  now?: () => number;
  uuid?: () => string;
}) {
  const now = input.now ?? (() => Date.now());
  const uuid = input.uuid ?? (() => crypto.randomUUID());
  const turns = new Map<string, Turn>();
  const byScope = new Map<string, Map<string, Turn>>();
  const persisted = new Map<string, Marker>();
  const active = new Map<string, string>();
  let recovered = false;
  const all = (scope: string) => [...(byScope.get(scope)?.values() ?? [])];
  const current = (scope: string) => turns.get(active.get(scope) ?? "");
  const execution = (turn: Turn) => [turn, ...all(turn.scope).filter((other) => other.executionOwner === turn.marker.turn_id)];
  const assistantTurn = (scope: string, assistantId: string) => all(scope).find((turn) => turn.assistantIds.has(assistantId));
  const signal = (scope: string, messageId?: string) => messageId
    ? byScope.get(scope)?.get(messageId) ?? assistantTurn(scope, messageId)
    : current(scope);
  const persist = () => {
    try {
      if (!input.persistEnabled()) persisted.clear();
      const storage = input.storage();
      if (persisted.size) storage?.setItem(OPEN_TURNS_KEY, JSON.stringify([...persisted.values()]));
      else storage?.removeItem(OPEN_TURNS_KEY);
    } catch {}
  };
  const properties = ({ startedAt: _, ...marker }: Marker) => marker;
  const recover = () => {
    if (recovered) return;
    recovered = true;
    try {
      const storage = input.storage();
      const raw = storage?.getItem(OPEN_TURNS_KEY);
      if (!raw) return;
      storage?.removeItem(OPEN_TURNS_KEY);
      if (!input.persistEnabled()) return;
      for (const marker of new Map(readMarkers(raw).map((item) => [item.turn_id, item])).values()) {
        input.capture("task_run_abandoned", {
          ...properties(marker), duration_ms: Math.max(0, now() - marker.startedAt), reason: "app_closed", responsible: "unknown",
        });
      }
    } catch {}
  };
  const updateModel = (turn: Turn, model?: TaskTurnModel) => {
    if (model) {
      turn.marker.provider_id = analyticsModelId(model.providerId) ?? turn.marker.provider_id;
      turn.marker.model_id = analyticsModelId(model.modelId) ?? turn.marker.model_id;
    }
  };
  const elapsed = (turn: Turn) => Math.max(0, now() - turn.marker.startedAt);
  const accept = (turn: Turn, observed = true) => {
    if (turn.accepted) return;
    turn.accepted = true;
    if (observed) turn.acceptedMs = elapsed(turn);
    input.capture("task_message_accepted", properties(turn.marker));
    if (turn.earlyFailure) finish(turn, "errored", turn.earlyFailure);
    else if (observed && turn.firstTextMs === undefined && input.persistEnabled()) {
      const acceptedAt = now();
      turn.waitTimer = setTimeout(() => {
        delete turn.waitTimer;
        if (!input.persistEnabled() || turn.intent || turn.firstTextMs !== undefined || !turns.has(turn.marker.turn_id)) return;
        input.capture("task_turn_waiting_for_text", {
          ...properties(turn.marker), wait_ms: Math.max(0, now() - acceptedAt), work_state: workState(turn),
        });
      }, 10_000);
      if (typeof turn.waitTimer === "object") turn.waitTimer.unref?.();
    }
  };
  const remove = (turn: Turn) => {
    cancelWait(turn);
    turns.delete(turn.marker.turn_id);
    const session = byScope.get(turn.scope);
    session?.delete(turn.messageId);
    if (!session?.size) {
      byScope.delete(turn.scope);
      active.delete(turn.scope);
    }
    if (persisted.delete(turn.marker.turn_id)) persist();
  };
  const finish = (turn: Turn, outcome: Exclude<Outcome, "abandoned">, details?: TaskTurnProperties) => {
    if (!turns.has(turn.marker.turn_id)) return null;
    delete turn.earlyFailure;
    delete turn.intent;
    if (outcome === "completed") accept(turn, false);
    remove(turn);
    const failures = input.quality.toolFailures(turn.marker.turn_id);
    const quality = input.quality.finish(turn.marker.turn_id, outcome === "completed");
    const duration = elapsed(turn);
    for (const failure of failures) {
      input.capture("tool_call_failed", { ...failure, turn_id: turn.marker.turn_id, origin: turn.marker.origin,
        provider_id: turn.marker.provider_id, model_id: turn.marker.model_id, turn_outcome: outcome });
    }
    input.capture(outcome === "send_failed" ? "task_send_failed" : `task_run_${outcome}`, {
      ...quality, ...properties(turn.marker), duration_ms: duration,
      time_to_dispatch_ms: turn.dispatchedMs ?? null,
      time_to_acceptance_ms: turn.acceptedMs ?? null,
      time_to_first_assistant_ms: turn.firstAssistantMs ?? null,
      time_to_first_visible_part_ms: turn.firstVisiblePartMs ?? null,
      time_to_first_tool_ms: turn.firstToolMs ?? null,
      time_to_first_tool_result_ms: turn.firstToolResultMs ?? null,
      time_to_first_text_ms: turn.firstTextMs ?? null,
      time_to_own_text_ms: turn.ownTextMs ?? null,
      ...(outcome === "completed" ? { has_text_output: turn.hasText } : {}),
      ...(outcome === "stopped" || outcome === "superseded" ? { reason: outcome, responsible: "user_action" } : {}),
      ...details,
      ...(outcome === "errored" ? runFailure(turn, details) : {}),
      ...(outcome === "errored" && !details?.reason ? { reason: "unknown", reason_source: "none" } : {}),
    });
    if (outcome === "completed" && turn.ownOutput.text) {
      input.onCompleted?.(turn.scope, [...turn.assistantIds], turn.marker.turn_id);
    }
    return { outcome, duration, turnId: turn.marker.turn_id };
  };
  return {
    recover,
    hasOpen(scope: string) { return byScope.has(scope); },
    hasMessage(scope: string, messageId: string) { return byScope.get(scope)?.has(messageId) ?? false; },
    start(scope: string, messageId: string, origin: TaskTurnOrigin, model: TaskTurnModel | undefined, submission: TaskTurnProperties, startedAt = now()) {
      recover();
      const turnId = uuid();
      const marker = { turn_id: turnId, origin, startedAt, provider_id: analyticsModelId(model?.providerId),
        model_id: analyticsModelId(model?.modelId), is_first_run_on_install: input.quality.isFirstRun() };
      let session = byScope.get(scope);
      if (!session) byScope.set(scope, session = new Map());
      const prior = session.get(messageId);
      if (prior) return prior.marker.turn_id;
      const turn: Turn = { scope, messageId, marker, routeModel: model, accepted: false, hasText: false,
        ownOutput: { visible: false, text: false }, assistantIds: new Set() };
      turns.set(turnId, turn);
      session.set(messageId, turn);
      input.quality.start(turnId, undefined, startedAt);
      input.capture("task_message_sent", { ...submission, ...properties(marker) });
      if (input.persistEnabled()) persisted.set(turnId, marker);
      persist();
      return turnId;
    },
    dispatch(turnId: string) {
      const turn = turns.get(turnId);
      if (turn) turn.dispatchedMs ??= elapsed(turn);
    },
    accept(turnId: string) { const turn = turns.get(turnId); if (turn) accept(turn); },
    reject(turnId: string, stage: TaskSendFailureStage, details: TaskTurnProperties) {
      const turn = turns.get(turnId);
      if (!turn || turn.accepted) return;
      const early = turn.earlyFailure;
      finish(turn, "send_failed", sendFailure(stage,
        (!details.reason || details.reason === "unknown") && early?.reason && early.reason !== "unknown" ? early : details));
    },
    admissionUnknown(turnId: string, timedOut: boolean) {
      const turn = turns.get(turnId);
      if (turn && timedOut) turn.admissionTimedOut = true;
    },
    cancelPending(turnId: string) {
      const turn = turns.get(turnId);
      if (turn && !turn.accepted) finish(turn, turn.intent?.outcome ?? "stopped");
    },
    user(scope: string, messageId: string) { const turn = signal(scope, messageId); if (turn) accept(turn); },
    delivered(scope: string, messageId: string) {
      const turn = byScope.get(scope)?.get(messageId);
      if (!turn) return;
      const owner = current(scope);
      if (owner && turn !== owner) turn.executionOwner = owner.marker.turn_id;
      accept(turn);
    },
    notAdmitted(scope: string, messageId: string) {
      const turn = signal(scope, messageId);
      if (!turn || turn.accepted) return;
      finish(turn, "send_failed", sendFailure(
        turn.admissionTimedOut ? "timeout" : "confirmed_non_admission",
        { ...turn.earlyFailure, admission_verified_absent: true },
      ));
    },
    automaticRetry(scope: string) {
      const turn = current(scope);
      if (!turn || turn.observedRetry || !input.persistEnabled()) return;
      turn.observedRetry = true;
      input.capture("task_turn_retry", { turn_id: turn.marker.turn_id, retry_kind: "automatic" });
    },
    running(scope: string, model?: TaskTurnModel, messageId?: string) {
      const turn = signal(scope, messageId) ?? (!messageId ? all(scope)[0] : undefined);
      if (!turn) return;
      active.set(scope, turn.marker.turn_id);
      updateModel(turn, model);
    },
    assistant(scope: string, assistantId: string, parentId?: string, model?: TaskTurnModel) {
      const turn = parentId ? byScope.get(scope)?.get(parentId) : assistantTurn(scope, assistantId) ?? current(scope);
      if (!turn) return;
      turn.assistantIds.add(assistantId);
      active.set(scope, turn.executionOwner ?? turn.marker.turn_id);
      if (parentId) accept(turn);
      for (const participant of execution(turn)) {
        participant.firstAssistantMs ??= elapsed(participant);
        updateModel(participant, model);
      }
    },
    output(scope: string, assistantId: string, text: boolean, visibilityConfirmed = true) {
      const turn = assistantTurn(scope, assistantId);
      if (!turn) return false;
      const firstOutput = visibilityConfirmed && !turn.ownOutput.visible;
      const firstText = visibilityConfirmed && text && !turn.ownOutput.text;
      if (firstOutput) turn.ownOutput.visible = true;
      if (firstText) {
        turn.ownOutput.text = true;
        turn.ownTextMs = elapsed(turn);
      }
      let first = false;
      for (const participant of execution(turn)) {
        if (visibilityConfirmed) {
          participant.firstVisiblePartMs ??= elapsed(participant);
          if (text && participant.firstTextMs === undefined) {
            participant.firstTextMs = elapsed(participant);
            cancelWait(participant);
          }
        }
        if (text) participant.hasText = true;
        first = input.quality.output(participant.marker.turn_id) || first;
      }
      if (turn.marker.is_first_run_on_install && (firstOutput || firstText)) input.onOutput?.(turn.marker.turn_id, firstOutput, firstText);
      return first;
    },
    tool(scope: string, assistantId: string, toolId: string) {
      const turn = all(scope).find((candidate) => candidate.assistantIds.has(assistantId));
      if (turn) for (const participant of execution(turn)) {
        participant.firstToolMs ??= elapsed(participant);
        input.quality.tool(participant.marker.turn_id, toolId);
      }
    },
    toolResult(scope: string, assistantId: string, outcome: ToolCallOutcome) {
      const turn = all(scope).find((candidate) => candidate.assistantIds.has(assistantId));
      if (!turn) return;
      for (const participant of execution(turn)) participant.firstToolResultMs ??= elapsed(participant);
      input.quality.toolResult(turn.marker.turn_id, outcome);
    },
    permission(scope: string, permissionId: string) {
      const turn = current(scope);
      if (turn) for (const participant of execution(turn)) input.quality.permission(participant.marker.turn_id, permissionId);
    },
    intent(scope: string, outcome: Intent) {
      const affected = all(scope);
      const marker = { outcome };
      for (const turn of affected) turn.intent = marker;
      return {
        confirm() {
          for (const turn of affected) if (turn.intent === marker) finish(turn, outcome);
        },
        clear() {
          for (const turn of affected) if (turn.intent === marker) delete turn.intent;
        },
      };
    },
    model(scope: string) {
      return current(scope)?.routeModel;
    },
    interrupted(scope: string, messageId?: string) {
      const turn = signal(scope, messageId);
      if (!turn) return null;
      return execution(turn).map((participant) => finish(participant, participant.intent?.outcome ?? "stopped"))[0] ?? null;
    },
    complete(scope: string, messageId?: string) {
      const turn = signal(scope, messageId);
      if (!turn || turn.intent) return null;
      return execution(turn).map((participant) => participant.intent ? null : finish(participant, "completed"))[0] ?? null;
    },
    completeTurn(turnId: string) {
      const turn = turns.get(turnId);
      if (turn && !turn.intent) finish(turn, "completed");
    },
    fail(scope: string, classify: (model: TaskTurnModel | undefined, routeModel: TaskTurnModel | undefined) => TaskTurnProperties, options: { messageId?: string; aborted: boolean }) {
      const observed = signal(scope, options.messageId);
      const turn = observed ?? (!options.messageId && !active.has(scope) && all(scope).length === 1 ? all(scope)[0] : undefined);
      if (!turn) return null;
      return execution(turn).map((participant) => {
        if (options.aborted && participant.intent) return finish(participant, participant.intent.outcome);
        const { provider_id: providerId, model_id: modelId } = participant.marker;
        const details = classify(providerId && modelId ? { providerId, modelId } : undefined, participant.routeModel);
        if (details.reason === "interrupted" && participant.intent) return finish(participant, participant.intent.outcome);
        if (!participant.accepted) {
          participant.earlyFailure = details;
          return null;
        }
        return finish(participant, "errored", details);
      })[0] ?? null;
    },
  };
}
