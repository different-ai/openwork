import { groupAutomationRunsByDay } from "@openwork/types/automation-run-groups";
import { automationRunStatusSchema, type RemoteSessionTranscriptMessage } from "@openwork/types/automations";
import type { PersonalAgentArtifact, PersonalAgentChatTurn, PersonalAgentDesktopActivity, PersonalAgentImage, SendPersonalAgentChatMessage } from "@openwork/types/den/personal-agents";
import type { UIMessage } from "ai";

import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types";
import { t } from "@/i18n";
import { parseRemoteTranscriptMessage } from "@/lib/remote-session-thread";
import { remoteTranscriptToUIMessages } from "@/lib/remote-transcript-messages";

import { isActiveRun } from "./use-agents";

type PendingMessage = SendPersonalAgentChatMessage & { createdAt: number };
type ThreadRun = { id: string; createdAt: number };
type AgentThreadRunItem<Run> = { kind: "run"; key: string; run: Run; earlier: Run[] };

export const APPROVAL_CONTINUE_PREFIX = "approval_continue_";
export const AGENT_CHAT_RUN_GROUP_LIMIT = 5;

function userMessage(clientMessageId: string, text: string, created: number): UIMessage {
  return {
    id: `agent-user:${clientMessageId}`,
    role: "user",
    metadata: { opencode: { created } },
    parts: [{ type: "text", text }],
  };
}

export function agentThreadMessages(turns: readonly PersonalAgentChatTurn[], pending: PendingMessage | null): UIMessage[] {
  const messages: UIMessage[] = [];
  for (const turn of turns) {
    const created = Date.parse(turn.createdAt);
    if (!turn.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)) {
      messages.push(userMessage(turn.clientMessageId, turn.message, created));
    }
    const runnerParts = turn.parts ?? [];
    const text = turn.reply ?? "";
    const parts: RemoteSessionTranscriptMessage["parts"] = text.trim()
      ? [...runnerParts.filter((part) => part.type !== "text"), { type: "text", text }]
      : runnerParts;
    const reply: RemoteSessionTranscriptMessage = {
      id: `agent-reply:${turn.id}`,
      role: "assistant",
      createdAt: created,
      completedAt: turn.finishedAt ? Date.parse(turn.finishedAt) : null,
      text,
      truncated: false,
      toolCalls: [],
      error: null,
      parts,
    };
    const normalized = parseRemoteTranscriptMessage(reply);
    if (normalized?.parts.length) {
      messages.push(...remoteTranscriptToUIMessages([normalized], { running: turn.status === "running" }));
    }
    if (turn.status === "failed") {
      messages.push({
        id: `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}agent:${turn.id}`,
        role: "assistant",
        parts: [{ type: "text", text: t("agents.chat_reply_failed") }],
      });
    }
  }
  if (pending && !pending.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX) && !turns.some((turn) => turn.clientMessageId === pending.clientMessageId)) {
    messages.push(userMessage(pending.clientMessageId, pending.message, pending.createdAt));
  }
  return messages;
}

export type AgentThreadItem<Run, Request = never> =
  | {
    kind: "chat";
    key: string;
    messages: UIMessage[];
    inputs?: readonly PersonalAgentImage[];
    outputs?: readonly PersonalAgentArtifact[];
    desktop?: { turnId: string; title: string; activity: PersonalAgentDesktopActivity };
  }
  | AgentThreadRunItem<Run>
  | { kind: "request"; key: string; request: Request };

export function agentRunGroups<Run extends ThreadRun>(runs: readonly Run[], limit = Infinity): AgentThreadRunItem<Run>[] {
  const groups = groupAutomationRunsByDay(runs.map((run) => {
    const automationId = "automationId" in run && typeof run.automationId === "string" ? run.automationId : "";
    const status = automationRunStatusSchema.safeParse("status" in run ? run.status : undefined);
    return { run, runId: run.id, automationId, at: run.createdAt, settled: Boolean(automationId) && status.success && !isActiveRun({ status: status.data }) };
  }));
  return groups.slice(Math.max(0, groups.length - limit)).map(({ key, latest, earlier }) => ({
    kind: "run", key, run: latest.run, earlier: earlier.map((item) => item.run),
  }));
}

export function agentThreadTimeline<Run extends ThreadRun, Request extends { id: string; createdAt: string; decidedAt: string | null } = never>(
  turns: readonly PersonalAgentChatTurn[],
  runs: readonly Run[],
  pending: PendingMessage | null,
  requests: readonly Request[] = [],
  runGroupLimit?: number,
): AgentThreadItem<Run, Request>[] {
  const entries = [
    ...turns.map((turn) => ({ at: Date.parse(turn.createdAt), turn, runGroup: null, request: null })),
    ...agentRunGroups(runs, runGroupLimit).map((runGroup) => ({ at: runGroup.run.createdAt, turn: null, runGroup, request: null })),
    ...requests.map((request) => ({ at: Date.parse(request.decidedAt ?? request.createdAt), turn: null, runGroup: null, request })),
  ].sort((a, b) => a.at - b.at);
  const items: AgentThreadItem<Run, Request>[] = [];
  let group: PersonalAgentChatTurn[] = [];
  const flush = (
    withPending: boolean,
    extras?: { outputs?: readonly PersonalAgentArtifact[]; desktop?: { turnId: string; title: string; activity: PersonalAgentDesktopActivity } },
  ) => {
    if (!group.length && !(withPending && pending)) return;
    const key = `chat:${group[0]?.id ?? `pending:${pending?.clientMessageId}`}`;
    items.push({
      kind: "chat",
      key,
      messages: agentThreadMessages(group, withPending ? pending : null),
      inputs: [...group.flatMap(turn => turn.attachments ?? []), ...(withPending ? pending?.attachments ?? [] : [])],
      ...(extras?.outputs && extras.outputs.length > 0 ? { outputs: extras.outputs } : {}),
      ...(extras?.desktop ? { desktop: extras.desktop } : {}),
    });
    group = [];
  };
  for (const entry of entries) {
    if (entry.turn) {
      group.push(entry.turn);
      const hasOutputs = Boolean(entry.turn.outputs && entry.turn.outputs.length > 0) || Boolean(entry.turn.attachments?.length);
      const hasDesktop = Boolean(entry.turn.desktop);
      if (hasOutputs || hasDesktop) {
        flush(false, {
          outputs: entry.turn.outputs,
          ...(entry.turn.desktop ? { desktop: { turnId: entry.turn.id, title: entry.turn.message, activity: entry.turn.desktop } } : {}),
        });
      }
      continue;
    }
    flush(false);
    if (entry.runGroup) items.push(entry.runGroup);
    if (entry.request) items.push({ kind: "request", key: `request:${entry.request.id}`, request: entry.request });
  }
  flush(true);
  return items;
}
