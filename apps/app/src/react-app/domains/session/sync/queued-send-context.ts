import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { ModelRef } from "@/app/types";
import type { RejectedTurnOwner } from "./draft-store";
import type { MediaAnalysisModel } from "./media-understanding";

export type QueuedSendContext = {
  owner?: string;
  workspaceId: string;
  workspaceRoot: string;
  workspaceType?: string;
  opencodeBaseUrl: string;
  openworkToken: string;
  client: OpenworkServerClient;
  agent: string | null;
  variant: string | null;
  model: ModelRef | null;
  mediaAnalysisModelFor?: (model: ModelRef | null) => MediaAnalysisModel | undefined;
  environmentRuntimeKey: string | null;
  rejectedOwner?: RejectedTurnOwner;
  localRuntime?: boolean;
  isCurrent?: () => boolean;
  afterMessageId?: () => string | null;
};

const queuedSendContexts = new Map<string, QueuedSendContext>();
const listeners = new Set<() => void>();

export function setQueuedSendContext(sessionId: string, context: QueuedSendContext) {
  queuedSendContexts.set(sessionId, context);
  for (const listener of listeners) listener();
}

export function getQueuedSendContext(sessionId: string) {
  return queuedSendContexts.get(sessionId);
}

export function clearQueuedSendContext(sessionId: string) {
  if (!queuedSendContexts.delete(sessionId)) return;
  for (const listener of listeners) listener();
}

export function subscribeQueuedSendContext(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
