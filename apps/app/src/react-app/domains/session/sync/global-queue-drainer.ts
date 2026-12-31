import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { observeTaskTurnSnapshot, startSendPreparation, trackTaskTurn, taskTurns, taskTurnScope, type SendPreparation, type TrackedTaskTurn } from "./task-turn-analytics";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { ensureProviderListQuery } from "@/react-app/infra/provider-list-query";
import { sendWithModelUnavailableRetry } from "./model-unavailable-retry";
import { createClient, createPromptMessageID, isPromptAdmissionUnknown } from "@/app/lib/opencode";
import { verifyPromptAdmission } from "./durable-inbox";
import { listCommands, shellInSession } from "@/app/lib/opencode-session";
import { composeNativeSessionSnapshot, getNativeSession, getNativeSessionMessages } from "@/app/lib/opencode-session-native";
import { hasTerminalSessionReply, sendSessionCommand, sessionHasPendingSubmission, sessionWorkHeld, submitAfterInterruption, submitImmediateSessionTurn } from "@/app/lib/opencode-interruption";
import { createClientV2, isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import type { ComposerDraft, ModelRef } from "@/app/types";
import { isAutoModel } from "@/react-app/domains/models/model-catalog";
import { AutoAccessRejected, autoAccessWallFromError, preflightAutoSubmission } from "@/app/lib/inference-access";
import { rejectedTurnOwnerKey } from "./draft-store";
import { retainRejectedTurn } from "./rejected-turn";
import { queuedDraftTexts } from "./queued-draft-persistence";
import { readStoredDefaultModel } from "@/react-app/kernel/model-config";
import { useSessionActivityStore } from "../status/session-activity-store";
import { useSessionManagementStore } from "../sidebar/session-management-store";
import {
  getComposerQueuedDrafts,
  getNextComposerQueuedDraft,
  useComposerStateStore,
} from "../surface/composer-state-store";
import {
  canAdmitNextQueuedItem,
  assertQueuedSendCurrent,
  claimQueuedSend,
  dispatchQueuedDrain,
  getQueuedDrainState,
  hasPendingQueuedAdmission,
  getQueuedSendGeneration,
  nextObservationProbeAt,
  subscribeQueuedDrain,
} from "../surface/queued-drain-machine";
import { hasComposerAutoSend } from "../surface/composer-auto-send";
import { getSessionModelSelection, useSessionModelStore } from "../surface/session-model-store";
import { restoreSessionModel } from "../surface/use-restore-session-model";
import { draftToParts } from "./draft-parts";
import { resolveChatCommand } from "./unknown-command";
import { buildOpenworkSessionSystemContext } from "./env-context";
import {
  clearQueuedSendContext,
  getQueuedSendContext,
  subscribeQueuedSendContext,
  type QueuedSendContext,
} from "./queued-send-context";
import { submitAfterDismissingSessionQuestions } from "./session-question-dismissal";
import { ensureWorkspaceSessionSync, trackWorkspaceSessionSync } from "./session-sync";

type WatchedSession = {
  sessionId: string;
  context: QueuedSendContext;
  releaseWorkspaceSync: () => void;
  releaseSessionSync: () => void;
  unsubscribeDrain: () => void;
  initialStatusController: AbortController;
  probeController: AbortController | null;
  probeTimer: ReturnType<typeof setTimeout> | null;
  lastObservedStatus: SessionStatus | null;
  lastProbeAt: number | null;
  probeInFlight: boolean;
  sendInFlight: boolean;
};

const watchedSessions = new Map<string, WatchedSession>();
let startRefs = 0;
let unsubscribeComposerStore: (() => void) | null = null;
let unsubscribeContexts: (() => void) | null = null;

function sameContext(left: QueuedSendContext, right: QueuedSendContext) {
  return left.owner === right.owner && left.workspaceId === right.workspaceId
    && left.workspaceRoot === right.workspaceRoot
    && left.workspaceType === right.workspaceType
    && left.opencodeBaseUrl === right.opencodeBaseUrl
    && left.openworkToken === right.openworkToken
    && left.client === right.client
    && left.agent === right.agent
    && left.variant === right.variant
    && left.model?.providerID === right.model?.providerID
    && left.model?.modelID === right.model?.modelID
    && left.environmentRuntimeKey === right.environmentRuntimeKey
    && (left.rejectedOwner ? rejectedTurnOwnerKey(left.rejectedOwner) : "") === (right.rejectedOwner ? rejectedTurnOwnerKey(right.rejectedOwner) : "");
}

function serializeSDKError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    try {
      const serialized = JSON.stringify(error);
      if (serialized) return serialized;
    } catch {
      const message = Reflect.get(error, "message");
      return typeof message === "string" ? message : String(error);
    }
  }
  return String(error);
}

function readStoredDefaultModelSafely(): ModelRef | null {
  try {
    return readStoredDefaultModel();
  } catch {
    return null;
  }
}

async function performQueuedDraftSend(
  context: QueuedSendContext,
  sessionId: string,
  draft: ComposerDraft,
  generation: number,
  preparation: SendPreparation,
  startTurn: (model: ModelRef | null) => TrackedTaskTurn,
  transport?: { desktopTransport: "main" },
): Promise<"sent" | "cancelled"> {
  assertQueuedSendCurrent(sessionId, generation);
  const text = draft.text.trim();
  if (!text && draft.attachments.length === 0 && !draft.command) return "cancelled";
  preparation.step = "session";
  const session = await getNativeSession({ opencodeBaseUrl: context.opencodeBaseUrl, token: context.openworkToken, ...transport }, sessionId);
  assertQueuedSendCurrent(sessionId, generation);
  if (session.time.archived || sessionWorkHeld(context.opencodeBaseUrl, sessionId) || context.isCurrent?.() === false) return "cancelled";
  preparation.step = "model";
  restoreSessionModel(sessionId, session);

  const sessionModelSelection = getSessionModelSelection(sessionId);
  const sendModel = sessionModelSelection?.model ?? context.model ?? readStoredDefaultModelSafely();
  const sendVariant = sessionModelSelection ? sessionModelSelection.variant : context.variant;
  const createEngineClient = isOpencodeV2BaseUrl(context.opencodeBaseUrl) ? createClientV2 : createClient;
  const opencodeClient = createEngineClient(
    context.opencodeBaseUrl,
    context.workspaceRoot || undefined,
    { token: context.openworkToken, mode: "openwork" },
    transport,
  );

  if (context.isCurrent?.() === false) return "cancelled";
  const turn = startTurn(sendModel);
  try {
    if (draft.mode === "shell") {
      await turn.send(() => shellInSession(opencodeClient, sessionId, text, { messageID: draft.messageId }));
      return "sent";
    }

    if (sendModel && isAutoModel(sendModel)) {
      if (!context.rejectedOwner) { turn.cancel(); return "cancelled"; }
      preparation.step = "access";
      const result = await preflightAutoSubmission({ model: sendModel, client: context.client,
        isCurrent: () => getQueuedSendGeneration(sessionId) === generation && getQueuedSendContext(sessionId) === context && context.isCurrent?.() !== false,
      });
      if (result?.outcome === "cancelled") { turn.cancel(); return "cancelled"; }
      if (result?.outcome === "blocked") throw new AutoAccessRejected(result.wall);
    }
    const command = draft.command;
    if (command) {
      const result = await turn.send(() => sendSessionCommand(context.opencodeBaseUrl, opencodeClient, {
        sessionID: sessionId,
        messageID: draft.messageId,
        command: command.name,
        arguments: command.arguments,
        ...(sendModel && isAutoModel(sendModel) ? { model: `${sendModel.providerID}/${sendModel.modelID}` } : {}),
      }));
      if (result.error) throw new Error(serializeSDKError(result.error));
      return "sent";
    }

    preparation.step = "draft";
    const mediaModel = context.mediaAnalysisModelFor?.(sendModel);
    const parts = await draftToParts(draft, context.workspaceRoot, sessionId, {
      client: context.client,
      workspaceId: context.workspaceId,
    }, mediaModel ? { model: mediaModel, assertCurrent: () => {
      assertQueuedSendCurrent(sessionId, generation);
      const current = getQueuedSendContext(sessionId);
      if (!current || context.isCurrent?.() === false || current.isCurrent?.() === false
        || current.workspaceId !== context.workspaceId || current.client !== context.client
        || !current.mediaAnalysisModelFor?.(sendModel)) {
        throw new Error("Send context changed.");
      }
    } } : undefined);
    assertQueuedSendCurrent(sessionId, generation);
    preparation.step = "system_context";
    const system = await buildOpenworkSessionSystemContext(context.client, {
      workspaceId: context.workspaceId,
      cacheKey: sessionId,
      runtimeKey: context.environmentRuntimeKey,
      ...transport,
    });
    assertQueuedSendCurrent(sessionId, generation);
    if (sessionWorkHeld(context.opencodeBaseUrl, sessionId) || context.isCurrent?.() === false) { turn.cancel(); return "cancelled"; }
    const result = await turn.send(() => sendWithModelUnavailableRetry({
      request: {
        sessionID: sessionId,
        messageID: draft.messageId,
        parts,
        model: sendModel ?? undefined,
        agent: context.agent ?? undefined,
        ...(sendVariant ? { variant: sendVariant } : {}),
        system,
      },
      send: (request) => opencodeClient.session.promptAsync(request),
      refreshModels: () => ensureProviderListQuery(getReactQueryClient(), {
        client: opencodeClient,
        baseUrl: context.opencodeBaseUrl,
        directory: context.workspaceRoot,
        force: true,
      }),
      assertCurrent: () => {
        assertQueuedSendCurrent(sessionId, generation);
        if (sessionWorkHeld(context.opencodeBaseUrl, sessionId) || context.isCurrent?.() === false) {
          throw new Error("Send context changed.");
        }
      },
    }));
    if (result.error) {
      if (isPromptAdmissionUnknown(result.error)) throw result.error;
      throw new Error(serializeSDKError(result.error));
    }
    assertQueuedSendCurrent(sessionId, generation);
    if (sendModel) {
      useSessionModelStore.getState().setModel(sessionId, sendModel, sendVariant ?? null);
    }
    return "sent";
  } catch (error) {
    if (getQueuedSendGeneration(sessionId) !== generation && !isPromptAdmissionUnknown(error)) turn.cancel();
    else turn.reject(error);
    const wall = isAutoModel(sendModel) ? autoAccessWallFromError(error, sendModel) : null;
    if (wall && !isPromptAdmissionUnknown(error)) throw new AutoAccessRejected(wall);
    throw error;
  }
}

function withoutRevertTarget(draft: ComposerDraft): ComposerDraft {
  if (!draft.revertMessageId) return draft;
  return { ...draft, revertMessageId: undefined };
}

function revokeAttachmentPreview(attachment: { previewUrl?: string }) {
  if (!attachment.previewUrl || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  URL.revokeObjectURL(attachment.previewUrl);
}

function armObservationProbe(watched: WatchedSession) {
  if (watchedSessions.get(watched.sessionId) !== watched) return;
  if (watched.probeTimer !== null) {
    clearTimeout(watched.probeTimer);
    watched.probeTimer = null;
  }
  if (watched.probeInFlight) return;

  const probeAt = nextObservationProbeAt(
    getQueuedDrainState(watched.sessionId),
    watched.lastProbeAt,
  );
  if (probeAt === null) return;

  watched.probeTimer = setTimeout(() => {
    watched.probeTimer = null;
    const startedAt = Date.now();
    watched.lastProbeAt = startedAt;
    watched.probeInFlight = true;
    const controller = new AbortController();
    watched.probeController = controller;
    void (async () => {
      const phase = getQueuedDrainState(watched.sessionId).phase;
      if (phase.kind === "admission_unknown") {
        const createEngineClient = isOpencodeV2BaseUrl(watched.context.opencodeBaseUrl) ? createClientV2 : createClient;
        const client = createEngineClient(watched.context.opencodeBaseUrl, watched.context.workspaceRoot || undefined, {
          token: watched.context.openworkToken, mode: "openwork",
        });
        const admission = await verifyPromptAdmission(client, watched.sessionId, phase.messageID);
        if (watchedSessions.get(watched.sessionId) !== watched) return;
        if (admission === "accepted") {
          taskTurns.user(taskTurnScope(watched.context.opencodeBaseUrl, watched.sessionId), phase.messageID);
          getComposerQueuedDrafts(useComposerStateStore.getState(), watched.sessionId)
            .find((item) => item.id === phase.itemId)?.draft.attachments.forEach(revokeAttachmentPreview);
          useComposerStateStore.getState().removeQueuedDraft(watched.sessionId, phase.itemId);
          dispatchQueuedDrain(watched.sessionId, {
            type: "admission_observed", itemId: phase.itemId, messageID: phase.messageID, at: Date.now(),
          });
        } else if (admission === "absent") {
          taskTurns.notAdmitted(taskTurnScope(watched.context.opencodeBaseUrl, watched.sessionId), phase.messageID);
          dispatchQueuedDrain(watched.sessionId, { type: "admission_rejected", itemId: phase.itemId, messageID: phase.messageID });
        }
        return;
      }
      const snapshot = await composeNativeSessionSnapshot(
        {
          opencodeBaseUrl: watched.context.opencodeBaseUrl,
          token: watched.context.openworkToken,
        },
        watched.sessionId,
        { limit: 140, signal: controller.signal },
      );
      if (watchedSessions.get(watched.sessionId) !== watched) return;
      observeTaskTurnSnapshot(watched.context.opencodeBaseUrl, snapshot);
      watched.lastObservedStatus = snapshot.status;
      if (snapshot.status.type === "idle") {
        const phase = getQueuedDrainState(watched.sessionId).phase;
        sessionHasPendingSubmission(watched.context.opencodeBaseUrl, watched.sessionId, snapshot.messages);
        dispatchQueuedDrain(watched.sessionId, {
          type: "idle_reconciled",
          observedAt: startedAt,
          terminalObserved: phase.kind === "awaiting_observation" && Boolean(phase.messageID && hasTerminalSessionReply(snapshot.messages, watched.sessionId, phase.messageID)),
        });
      } else {
        dispatchQueuedDrain(watched.sessionId, { type: "busy_observed" });
      }
    })().catch(() => {
    }).finally(() => {
      if (watchedSessions.get(watched.sessionId) !== watched) return;
      watched.probeInFlight = false;
      watched.probeController = null;
      armObservationProbe(watched);
    });
  }, Math.max(0, probeAt - Date.now()));
}

function handleObservedStatus(watched: WatchedSession, status: SessionStatus) {
  if (watchedSessions.get(watched.sessionId) !== watched) return;
  watched.lastObservedStatus = status;
  if (status.type !== "idle") {
    dispatchQueuedDrain(watched.sessionId, { type: "busy_observed" });
    return;
  }
  if (getQueuedDrainState(watched.sessionId).phase.kind === "running") {
    dispatchQueuedDrain(watched.sessionId, {
      type: "idle_reconciled",
      observedAt: Date.now(),
    });
  }
  void attemptDrain(watched.sessionId);
}

function releaseWatchedSession(watched: WatchedSession, clearContext: boolean) {
  if (watchedSessions.get(watched.sessionId) === watched) {
    watchedSessions.delete(watched.sessionId);
  }
  if (watched.probeTimer !== null) clearTimeout(watched.probeTimer);
  watched.initialStatusController.abort();
  watched.probeController?.abort();
  watched.unsubscribeDrain();
  watched.releaseSessionSync();
  watched.releaseWorkspaceSync();
  if (clearContext) clearQueuedSendContext(watched.sessionId);
}

function watchSession(sessionId: string, context: QueuedSendContext) {
  const initialStatusController = new AbortController();
  const watched: WatchedSession = {
    sessionId,
    context,
    releaseWorkspaceSync: () => {},
    releaseSessionSync: () => {},
    unsubscribeDrain: () => {},
    initialStatusController,
    probeController: null,
    probeTimer: null,
    lastObservedStatus: null,
    lastProbeAt: null,
    probeInFlight: false,
    sendInFlight: false,
  };
  const input = {
    workspaceId: context.workspaceId,
    baseUrl: context.opencodeBaseUrl,
    openworkToken: context.openworkToken,
    onSessionStatus: (update: { sessionId: string; status: SessionStatus }) => {
      if (update.sessionId === sessionId) handleObservedStatus(watched, update.status);
    },
  };
  watched.releaseWorkspaceSync = ensureWorkspaceSessionSync(input);
  watched.releaseSessionSync = trackWorkspaceSessionSync(input, sessionId);
  watchedSessions.set(sessionId, watched);
  watched.unsubscribeDrain = subscribeQueuedDrain(sessionId, () => {
    armObservationProbe(watched);
    void attemptDrain(sessionId);
    if (!hasPendingQueuedAdmission(getQueuedDrainState(sessionId))
      && !watched.sendInFlight && getComposerQueuedDrafts(useComposerStateStore.getState(), sessionId).length === 0) {
      releaseWatchedSession(watched, true);
    }
  });
  armObservationProbe(watched);

  void composeNativeSessionSnapshot(
    { opencodeBaseUrl: context.opencodeBaseUrl, token: context.openworkToken },
    sessionId,
    { limit: 140, signal: initialStatusController.signal },
  ).then((snapshot) => {
    if (watched.lastObservedStatus === null) handleObservedStatus(watched, snapshot.status);
  }).catch(() => {
  });
}

function reconcileWatchedSessions() {
  if (startRefs === 0) return;
  const queuedDrafts = useComposerStateStore.getState().queuedDrafts;

  for (const [sessionId, watched] of [...watchedSessions]) {
    const queuedItems = queuedDrafts[sessionId] ?? [];
    const context = getQueuedSendContext(sessionId);
    if (watched.sendInFlight) continue;
    if ((queuedItems.length === 0 && !hasPendingQueuedAdmission(getQueuedDrainState(sessionId))) || !context) {
      releaseWatchedSession(watched, queuedItems.length === 0);
      continue;
    }
    if (!sameContext(watched.context, context)) {
      releaseWatchedSession(watched, false);
      watchSession(sessionId, context);
    }
  }

  for (const [sessionId, queuedItems] of Object.entries(queuedDrafts)) {
    if (queuedItems.length === 0 || watchedSessions.has(sessionId)) continue;
    const context = getQueuedSendContext(sessionId);
    if (context) watchSession(sessionId, context);
  }

  for (const [sessionId] of [...watchedSessions]) void attemptDrain(sessionId);
}

async function attemptDrain(sessionId: string) {
  const watched = watchedSessions.get(sessionId);
  if (!watched || watched.sendInFlight) return;
  const context = getQueuedSendContext(sessionId);
  if (!context) return;
  const nextItem = getNextComposerQueuedDraft(useComposerStateStore.getState(), sessionId, context.owner, getQueuedSendGeneration(sessionId));
  if (!nextItem || hasComposerAutoSend(sessionId)
    || (context.owner && hasComposerAutoSend(sessionId, context.owner))) return;
  if (!nextItem.steer && watched.lastObservedStatus?.type !== "idle") return;
  if (sessionWorkHeld(context.opencodeBaseUrl, sessionId)) return;
  if (!canAdmitNextQueuedItem(getQueuedDrainState(sessionId), Boolean(nextItem.steer))) return;

  let draft: ComposerDraft & { messageId: string } = { ...withoutRevertTarget(nextItem.draft), messageId: nextItem.draft.messageId ?? createPromptMessageID() };
  if (!claimQueuedSend(sessionId, nextItem.id, Boolean(nextItem.steer))) return;
  const generation = getQueuedSendGeneration(sessionId);
  watched.sendInFlight = true;
  const preparation = startSendPreparation();
  let turn: TrackedTaskTurn | undefined;
  const startTurn = (model: ModelRef | null) => turn ??= trackTaskTurn({
    baseUrl: context.opencodeBaseUrl, sessionId, draft, model, preparation, workspaceType: context.workspaceType,
    origin: nextItem.steer ? "steer" : "queue", textLength: draft.text.trim().length,
  });
  const replacement = nextItem.steer ? taskTurns.intent(taskTurnScope(context.opencodeBaseUrl, sessionId), "superseded") : undefined;

  try {
    const sendContext = nextItem.steer ? { ...context, agent: nextItem.steer.agent } : context;
    const transport: { desktopTransport: "main" } | undefined = nextItem.steer ? { desktopTransport: "main" } : undefined;
    if (draft.command) {
      preparation.step = "command";
      const createEngineClient = isOpencodeV2BaseUrl(context.opencodeBaseUrl) ? createClientV2 : createClient;
      const directory = context.workspaceRoot || undefined;
      const client = createEngineClient(context.opencodeBaseUrl, directory, { token: context.openworkToken, mode: "openwork" }, transport);
      draft = { ...await resolveChatCommand(context.opencodeBaseUrl, draft, () => listCommands(client, directory)), messageId: draft.messageId };
    }
    preparation.step = "interruption";
    const send = () => performQueuedDraftSend(sendContext, sessionId, draft, generation, preparation, startTurn, transport);
    const outcome = await (async () => {
      if (!nextItem.steer) return submitAfterInterruption(context.opencodeBaseUrl, sessionId, send, draft.messageId);
      const createEngineClient = isOpencodeV2BaseUrl(context.opencodeBaseUrl) ? createClientV2 : createClient;
      const client = createEngineClient(context.opencodeBaseUrl, context.workspaceRoot || undefined, { token: context.openworkToken, mode: "openwork" }, transport);
      const directory = context.workspaceRoot || undefined;
      return submitAfterDismissingSessionQuestions({ client, workspaceId: context.workspaceId, sessionId, directory }, () => {
        assertQueuedSendCurrent(sessionId, generation);
        if (sessionWorkHeld(context.opencodeBaseUrl, sessionId)) throw new Error("This conversation is being archived.");
      }, () => submitAfterInterruption(context.opencodeBaseUrl, sessionId, send, draft.messageId), async () => {
        preparation.step = "history";
        const messages = await getNativeSessionMessages({ opencodeBaseUrl: context.opencodeBaseUrl, token: context.openworkToken, ...transport }, sessionId, { limit: 140 });
        assertQueuedSendCurrent(sessionId, generation);
        preparation.step = "interruption";
        return submitImmediateSessionTurn(context.opencodeBaseUrl, client, sessionId, messages, send, { directory, messageID: draft.messageId });
      });
    })();
    if (outcome === "cancelled" && context.rejectedOwner) {
      dispatchQueuedDrain(sessionId, { type: "send_error", itemId: nextItem.id });
      return;
    }
    if (outcome === "sent") {
      replacement?.confirm();
      useComposerStateStore.getState().removeQueuedDraft(sessionId, nextItem.id);
      useSessionManagementStore.getState().noteActivity(sessionId);
    }
    dispatchQueuedDrain(sessionId, {
      type: "send_result",
      itemId: nextItem.id,
      outcome,
      at: Date.now(),
      terminalObserved: draft.mode === "shell",
      deferredMessageID: draft.command ? draft.messageId : undefined,
    });
    if (outcome === "cancelled" && nextItem.steer) return;
    draft.attachments.forEach(revokeAttachmentPreview);
    if (outcome === "cancelled") {
      useComposerStateStore.getState().clearQueuedDrafts(sessionId);
      return;
    }
    if (getQueuedSendGeneration(sessionId) !== generation) return;
    useSessionActivityStore.getState().setRunStatus(
      context.workspaceId,
      sessionId,
      { type: "busy" },
    );
  } catch (error) {
    if (error instanceof AutoAccessRejected && context.rejectedOwner && getQueuedSendGeneration(sessionId) === generation) {
      await retainRejectedTurn({ owner: context.rejectedOwner, opencodeBaseUrl: context.opencodeBaseUrl, draft, wall: error.wall,
        afterMessageId: context.afterMessageId?.() ?? null, queuedItemId: nextItem.id,
        remainingQueued: queuedDraftTexts(getComposerQueuedDrafts(useComposerStateStore.getState(), sessionId).filter((item) => item.id !== nextItem.id)),
        client: context.client, workspaceRoot: context.workspaceRoot, localRuntime: context.localRuntime === true,
      });
      dispatchQueuedDrain(sessionId, { type: "send_result", itemId: nextItem.id, outcome: "blocked", at: Date.now() });
    } else if (isPromptAdmissionUnknown(error)) {
      dispatchQueuedDrain(sessionId, {
        type: "send_unknown", itemId: nextItem.id, messageID: draft.messageId, at: Date.now(), deferred: Boolean(draft.command),
      });
    } else if (getQueuedSendGeneration(sessionId) !== generation) {
      dispatchQueuedDrain(sessionId, { type: "send_result", itemId: nextItem.id, outcome: "cancelled", at: Date.now() });
      draft.attachments.forEach(revokeAttachmentPreview);
    } else {
      if (!turn) startTurn(context.model).reject(error);
      dispatchQueuedDrain(sessionId, { type: "send_error", itemId: nextItem.id });
    }
  } finally {
    replacement?.clear();
    watched.sendInFlight = false;
    if (startRefs > 0) {
      reconcileWatchedSessions();
    }
    if (getComposerQueuedDrafts(useComposerStateStore.getState(), sessionId).length === 0
      && !hasPendingQueuedAdmission(getQueuedDrainState(sessionId))) {
      clearQueuedSendContext(sessionId);
    }
  }
}

function stopGlobalQueueDrainer() {
  unsubscribeComposerStore?.();
  unsubscribeContexts?.();
  unsubscribeComposerStore = null;
  unsubscribeContexts = null;
  for (const watched of [...watchedSessions.values()]) {
    releaseWatchedSession(watched, false);
  }
}

export function startGlobalQueueDrainer(): () => void {
  taskTurns.recover();
  startRefs += 1;
  if (startRefs === 1) {
    unsubscribeComposerStore = useComposerStateStore.subscribe(reconcileWatchedSessions);
    unsubscribeContexts = subscribeQueuedSendContext(reconcileWatchedSessions);
    reconcileWatchedSessions();
  }

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    startRefs = Math.max(0, startRefs - 1);
    if (startRefs === 0) stopGlobalQueueDrainer();
  };
}
