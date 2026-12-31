import type { UIMessage } from "ai";

import type { OpenworkSessionHistory } from "../../../../app/lib/openwork-server";
import { mergeSnapshotAndLiveMessages } from "../sync/message-merge";
import { applyRevertCursor, dropDuplicateTurnErrors } from "../sync/transcript-reconcile";
import { snapshotToUIMessages } from "../sync/usechat-adapter";
import { parseConnectSkillToken } from "./composer/connect-skill-token";
import { parsePersonalAgentToken, personalAgentMentionText } from "./composer/personal-agent-token";
import { extensionItemText, parseExtensionItemToken } from "./composer/extension-item-token";
import { parseSessionReferenceToken, sessionReferenceText } from "./composer/session-reference-token";
import { parseSlashCommandInvocation } from "./composer/slash-command";

export function resolveRenderedSessionSnapshot(input: {
  sessionId: string;
  currentSnapshot: OpenworkSessionHistory | null | undefined;
  cachedRendered: { sessionId: string; snapshot: OpenworkSessionHistory } | null | undefined;
}) {
  if (input.currentSnapshot?.session.id === input.sessionId) {
    return input.currentSnapshot;
  }
  if (
    input.cachedRendered?.sessionId === input.sessionId &&
    input.cachedRendered.snapshot.session.id === input.sessionId
  ) {
    return input.cachedRendered.snapshot;
  }
  return null;
}

export type LatestSessionHistory = {
  messages: UIMessage[];
  source: UIMessage[];
};

const historyProjections = new WeakMap<OpenworkSessionHistory["messages"], UIMessage[]>();

export function projectHistoryRead(snapshot: OpenworkSessionHistory) {
  let projected = historyProjections.get(snapshot.messages);
  if (!projected) {
    const messages = snapshot.messages.every(({ info }) => Number.isFinite(info.time?.created))
      ? snapshot.messages.toSorted((left, right) => left.info.time.created - right.info.time.created)
      : snapshot.messages;
    projected = snapshotToUIMessages({ ...snapshot, messages });
    historyProjections.set(snapshot.messages, projected);
  }
  return projected;
}

const historyIndexes = new WeakMap<UIMessage[], Map<string, number>>();
const historyValues = new WeakMap<object, string>();

function historyIndex(messages: UIMessage[]) {
  let index = historyIndexes.get(messages);
  if (!index) {
    index = new Map(messages.map((message, position) => [message.id, position]));
    historyIndexes.set(messages, index);
  }
  return index;
}

function historyValue(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  let serialized = historyValues.get(value);
  if (serialized === undefined) {
    serialized = JSON.stringify(value);
    historyValues.set(value, serialized);
  }
  return serialized;
}

function sameHistoryValue(left: unknown, right: unknown) {
  return left === right || historyValue(left) === historyValue(right);
}

function historyPartKey(part: UIMessage["parts"][number], index: number) {
  return part.type === "dynamic-tool" ? `tool:${part.toolCallId}` : `${part.type}:${index}`;
}

export function mergeHistoryWindow(history: UIMessage[], updates: UIMessage[]): UIMessage[] {
  if (updates.length === 0) return history;
  const positions = historyIndex(history);
  const unique = [...new Map(updates.map((message) => [message.id, message])).values()];
  const nextPositions = new Map<string, number>();
  let next = history.length;
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const message = unique[index];
    const position = positions.get(message.id);
    if (position !== undefined) next = position;
    else nextPositions.set(message.id, next);
  }
  let result = history;
  const additions = new Map<number, UIMessage[]>();
  let previous = -1;
  for (const message of unique) {
    const position = positions.get(message.id);
    if (position !== undefined) {
      previous = position;
      if (history[position] === message) continue;
      if (result === history) result = history.slice();
      result[position] = message;
    } else {
      const following = nextPositions.get(message.id) ?? history.length;
      const slot = following < history.length ? following : previous >= 0 ? previous + 1 : history.length;
      const bucket = additions.get(slot) ?? [];
      bucket.push(message);
      additions.set(slot, bucket);
    }
  }
  if (additions.size === 0) {
    historyIndexes.set(result, positions);
    return result;
  }
  return result.flatMap((message, index) => [...(additions.get(index) ?? []), message])
    .concat(additions.get(history.length) ?? []);
}

function reconcileHistoryMessage(current: UIMessage, incoming: UIMessage, baseline?: UIMessage) {
  const merged = mergeSnapshotAndLiveMessages([incoming], [current])[0];
  const priorParts = new Map(baseline?.parts.map((part, index) => [historyPartKey(part, index), part]));
  const changes = new Map<string, UIMessage["parts"][number]>();
  current.parts.forEach((part, index) => {
    const key = historyPartKey(part, index);
    if (!sameHistoryValue(part, priorParts.get(key))) changes.set(key, part);
  });
  if (changes.size === 0 && sameHistoryValue(current.metadata, baseline?.metadata)) return merged;
  const next: UIMessage = {
    ...merged,
    metadata: sameHistoryValue(current.metadata, baseline?.metadata) ? merged.metadata : current.metadata,
    parts: merged.parts.map((part, index) => {
      const change = changes.get(historyPartKey(part, index));
      if (!change) return part;
      if ((part.type === "text" || part.type === "reasoning") && change.type === part.type
        && part.text.length > change.text.length) return part;
      return change;
    }),
  };
  return sameHistoryValue(next, current) ? current : next;
}

export function reconcileHistoryRead(current: UIMessage[], incoming: UIMessage[], baseline: UIMessage[] = []) {
  const currentIndex = historyIndex(current);
  const baselineIndex = historyIndex(baseline);
  return mergeHistoryWindow(current, incoming.map((message) => {
    const existing = current[currentIndex.get(message.id) ?? -1];
    return existing ? reconcileHistoryMessage(existing, message, baseline[baselineIndex.get(message.id) ?? -1]) : message;
  }));
}

export function applyHistorySourceChanges(history: LatestSessionHistory, source: UIMessage[]): LatestSessionHistory {
  if (source === history.source) return history;
  const before = historyIndex(history.source);
  const displayed = historyIndex(history.messages);
  const keepInsertionAnchors = source.some(({ id }) => !before.has(id) && !displayed.has(id));
  const changes = source.flatMap((message) => {
    const previous = history.source[before.get(message.id) ?? -1];
    const current = history.messages[displayed.get(message.id) ?? -1];
    if (sameHistoryValue(message, previous)) return keepInsertionAnchors && current ? [current] : [];
    return [current ? reconcileHistoryMessage(message, current, previous) : message];
  });
  if (source.length === history.source.length && source.every((message, index) => message.id === history.source[index].id)) {
    historyIndexes.set(source, before);
  }
  return { messages: mergeHistoryWindow(history.messages, changes), source };
}

export function keepStreamingText(history: UIMessage[], live: UIMessage[]) {
  const positions = historyIndex(history);
  const streaming = live.filter((message) => positions.has(message.id) && message.parts.some((part) =>
    (part.type === "text" || part.type === "reasoning") && part.state === "streaming"));
  return streaming.length ? mergeSnapshotAndLiveMessages(history, streaming) : history;
}

export function deriveRenderedSessionMessages(input: {
  transcriptState: UIMessage[] | null | undefined;
  snapshot: OpenworkSessionHistory | null | undefined;
  historyComplete?: boolean;
  latestHistory?: LatestSessionHistory | null;
}) {
  const revertMessageId = input.snapshot?.session.revert?.messageID ?? null;
  if (input.historyComplete === false && revertMessageId) return [];
  const liveMessages = input.transcriptState ?? [];

  if (input.latestHistory && input.historyComplete) {
    return applyRevertCursor(input.latestHistory.messages, revertMessageId);
  }

  const snapshotMessages = input.snapshot && input.snapshot.messages.length > 0
    ? snapshotToUIMessages(input.snapshot)
    : [];

  const messages = snapshotMessages.length > 0
    ? dropDuplicateTurnErrors(mergeSnapshotAndLiveMessages(snapshotMessages, liveMessages, { appendLiveOnlyMessages: true }), snapshotMessages)
    : liveMessages;

  return applyRevertCursor(messages, revertMessageId);
}

const promptHistory = new WeakMap<UIMessage, string>();

function historyPrompt(message: UIMessage) {
  const cached = promptHistory.get(message);
  if (cached !== undefined) return cached;
  let unsafe = false;
  const text = message.parts.flatMap((part) => {
    if (part.type !== "text") return [];
    const metadata = part.providerMetadata?.opencode;
    const token = metadata && typeof metadata === "object" && "composerToken" in metadata
      ? metadata.composerToken : undefined;
    if (typeof token === "string") {
      const skill = parseConnectSkillToken(token);
      if (skill && part.text === `/${skill.slug}`) return [token];
      const session = parseSessionReferenceToken(token);
      if (session && part.text === sessionReferenceText(session)) return [token];
      const personalAgent = parsePersonalAgentToken(token);
      if (personalAgent && part.text === personalAgentMentionText(personalAgent)) return [token];
      const extensionItem = parseExtensionItemToken(token);
      if (extensionItem && part.text === extensionItemText(extensionItem)) return [token];
      unsafe = true;
    }
    if (parseSlashCommandInvocation(part.text.replace(/\s+/g, " "))) unsafe = true;
    return [part.text];
  }).join("\n").trim();
  const prompt = unsafe ? "" : text;
  promptHistory.set(message, prompt);
  return prompt;
}

export function deriveComposerHistory(messages: readonly UIMessage[]): string[] {
  const history: string[] = [];
  for (let i = messages.length - 1; i >= 0 && history.length < 50; i--) {
    const message = messages[i];
    if (message.role !== "user") continue;
    const text = historyPrompt(message);
    if (text && history.at(-1) !== text) history.push(text);
  }
  return history.reverse();
}
