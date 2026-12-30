import { captureAnalyticsEvent, isAnalyticsEnabled } from "@/app/lib/analytics";

type Outcome = "yes" | "no";
type CompletedTurn = {
  id: string;
  key: string;
  outcome: Outcome | null;
  offered: boolean;
  aliases: number;
};

const MAX_ASSISTANT_IDS = 1024;
const byAssistant = new Map<string, CompletedTurn>();
const byTurn = new Map<string, CompletedTurn>();
const listeners = new Set<() => void>();

function scopedKey(scope: string, id: string): string {
  return JSON.stringify([scope, id]);
}

function notify() {
  for (const listener of listeners) listener();
}

function forgetAssistant(key: string, turn: CompletedTurn) {
  byAssistant.delete(key);
  if (--turn.aliases === 0) byTurn.delete(turn.key);
}

export function rememberCompletedTurn(scope: string, assistantIds: readonly string[], turnId: string): void {
  if (!isAnalyticsEnabled() || assistantIds.length === 0) return;

  const key = scopedKey(scope, turnId);
  const turn = byTurn.get(key) ?? { id: turnId, key, outcome: null, offered: false, aliases: 0 };
  let changed = false;
  for (const assistantId of assistantIds) {
    const assistantKey = scopedKey(scope, assistantId);
    const previous = byAssistant.get(assistantKey);
    if (previous === turn) continue;
    if (previous) forgetAssistant(assistantKey, previous);

    byTurn.set(key, turn);
    byAssistant.set(assistantKey, turn);
    turn.aliases++;
    changed = true;

    if (byAssistant.size > MAX_ASSISTANT_IDS) {
      const oldest = byAssistant.entries().next();
      if (!oldest.done) forgetAssistant(...oldest.value);
    }
  }
  if (changed) notify();
}

export function readTaskOutcome(scope: string, assistantId: string): Outcome | null | undefined {
  const turn = byAssistant.get(scopedKey(scope, assistantId));
  return turn && isAnalyticsEnabled() ? turn.outcome : undefined;
}

export function noteTaskOutcomeOffered(scope: string, assistantId: string) {
  const turn = byAssistant.get(scopedKey(scope, assistantId));
  if (!turn || turn.offered || !isAnalyticsEnabled()) return;
  turn.offered = true;
  captureAnalyticsEvent("task_outcome_offered", { turn_id: turn.id });
}

export function reportTaskOutcome(scope: string, assistantId: string, outcome: Outcome): boolean {
  if (!isAnalyticsEnabled()) return false;
  const turn = byAssistant.get(scopedKey(scope, assistantId));
  if (!turn || turn.outcome === outcome) return false;

  turn.outcome = outcome;
  captureAnalyticsEvent("task_outcome_feedback", { turn_id: turn.id, outcome });
  notify();
  return true;
}

export function subscribeTaskOutcomes(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
