import fuzzysort from "fuzzysort";
import type { SessionReferenceCandidate } from "@/components/chat/session-reference";
import { filterComputerPickerRows, type ComputerPickerRow } from "./computer-picker-model";
import type { ExtensionItem } from "@/react-app/kernel/modules/extension-items";
import type { ComposerMentionKind } from "./mention-encoding";
import { filterSessionReferenceCandidates } from "./session-reference-search";

export type MentionItem = {
  id: string;
  kind: Exclude<ComposerMentionKind, "computer">;
  value: string;
  label: string;
  description?: string;
};

export type PersonalAgentMentionCandidate = {
  id: string;
  name: string;
  routineCount?: number;
  paused?: boolean;
};

export type ComputerMentionSuggestion = { id: string; kind: "computer-target"; row: ComputerPickerRow };

export type MentionSuggestion =
  | MentionItem
  | { id: string; kind: "task"; candidate: SessionReferenceCandidate }
  | { id: string; kind: "personal-agent"; agent: PersonalAgentMentionCandidate }
  | { id: string; kind: "extension-item"; item: ExtensionItem }
  | ComputerMentionSuggestion;
export type MentionTrigger = { query: string; offset: number };

export function isSingleWordMentionQuery(query: string) {
  return !/\s/.test(query);
}

export function inlineMentionAtCaret(text: string, caret: number) {
  const offset = text.lastIndexOf("@", caret - 1);
  if (caret <= 0 || offset < 0 || (offset > 0 && !/\s/.test(text[offset - 1]))) return null;
  const query = text.slice(offset + 1, caret);
  if (/^[\s]|[\r\n]/.test(query)) return null;
  const suffix = text.slice(caret).match(/^[^\s@]*/)?.[0] ?? "";
  return { query, offset, end: caret + suffix.length };
}

export function filterMentionItems(items: MentionItem[], query: string, limit = 8) {
  return query
    ? fuzzysort.go(query, items, { keys: ["label"], limit }).map((entry) => entry.obj)
    : items.slice(0, limit);
}

export function filterPersonalAgentCandidates(
  agents: readonly PersonalAgentMentionCandidate[],
  query: string,
  limit = 4,
): PersonalAgentMentionCandidate[] {
  const trimmed = query.trim();
  if (!trimmed) return agents.slice(0, limit);
  return fuzzysort.go(trimmed, agents, { keys: ["name"], limit }).map((entry) => entry.obj);
}

export function extensionItemSuggestions(items: readonly ExtensionItem[], query: string, limit = 4): MentionSuggestion[] {
  const trimmed = query.trim();
  const found = trimmed
    ? fuzzysort.go(trimmed, items, { keys: ["name", "source"], limit }).map((entry) => entry.obj)
    : items.slice(0, limit);
  return found.map((item) => ({ id: `extension-item:${item.extensionId}:${item.workspaceId}`, kind: "extension-item", item }));
}

export function computerMentionSuggestions(
  computers: readonly ComputerPickerRow[],
  query: string,
): ComputerMentionSuggestion[] {
  const candidates = computers.filter((row) => !row.native && !row.disabled && !row.selected);
  return filterComputerPickerRows(candidates, query, 4)
    .map((row) => ({ id: `computer:${row.id}`, kind: "computer-target", row }));
}

export function inlineMentionSuggestions(
  items: MentionItem[],
  candidates: readonly SessionReferenceCandidate[],
  query: string,
  currentSessionId?: string,
  personalAgents: readonly PersonalAgentMentionCandidate[] = [],
  sessionAgents?: ReadonlyMap<string, { agentId: string | null }>,
  computers: readonly ComputerPickerRow[] = [],
  extensionItems: readonly ExtensionItem[] = [],
): MentionSuggestion[] {
  const nonTasks = isSingleWordMentionQuery(query) ? filterMentionItems(items, query, 4) : [];
  const agents = filterPersonalAgentCandidates(personalAgents, query, 4);
  const shownAgentIds = new Set(agents.map((agent) => agent.id));
  const tasks = candidates.filter((candidate) => {
    const agentId = sessionAgents?.get(candidate.sessionId)?.agentId;
    return !agentId || !shownAgentIds.has(agentId);
  });
  return [
    ...agents.map((agent): MentionSuggestion => ({ id: `personal-agent:${agent.id}`, kind: "personal-agent", agent })),
    ...computerMentionSuggestions(computers, query),
    ...extensionItemSuggestions(extensionItems, query),
    ...nonTasks,
    ...filterSessionReferenceCandidates(tasks, query, { excludeSessionId: currentSessionId, limit: 4, titleOnly: true })
      .map((candidate): MentionSuggestion => ({ id: `task:${candidate.workspaceId}:${candidate.sessionId}`, kind: "task", candidate })),
  ];
}
