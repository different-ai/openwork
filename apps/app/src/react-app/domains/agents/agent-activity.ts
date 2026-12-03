import type { PersonalAgentChatTurn, PersonalAgentDetail } from "@openwork/types/den/personal-agents";

import { isOpenWorkActivity } from "@/components/chat/capability-call-line";
import { t } from "@/i18n";
import { getCapabilityCallSentence } from "@/lib/capability-call";
import { openWorkNativeSentence } from "@/lib/openwork-native-activity";
import { isToolPartInFlight } from "@/lib/tool-activity";
import { resolveConnectorToolIdentity, type ConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity";

import { agentThreadMessages, APPROVAL_CONTINUE_PREFIX } from "./agent-thread-messages";
import { whenInWords } from "./agent-words";
import { isActiveRun } from "./use-agents";

export type AgentActivityStep = {
  key: string;
  label: string;
  done: boolean;
  connectionId: string | null;
  connectionName: string | null;
};

export type AgentActivity = {
  state: "working" | "waiting" | "paused" | "on" | "off" | "ready";
  label: string;
  icon: "thinking" | "browser" | "computer" | "app" | "routine" | "none";
  connectionId: string | null;
  connectionName: string | null;
  since: number | null;
  request: string | null;
  steps: readonly AgentActivityStep[];
  watch: "browser" | "computer" | null;
};

export type AgentHistoryEntry = {
  key: string;
  kind: "chat" | "routine";
  title: string;
  status: "working" | "done" | "failed" | "stopped";
  at: number;
  steps: readonly AgentActivityStep[];
};

const HISTORY_SHOWN = 30;

function stepsOf(turn: PersonalAgentChatTurn, identities: ConnectorToolIdentity[]): AgentActivityStep[] {
  const steps: AgentActivityStep[] = [];
  for (const message of agentThreadMessages([turn], null)) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "dynamic-tool") continue;
      const connector = resolveConnectorToolIdentity(part, identities);
      const sentence = openWorkNativeSentence(part) ?? getCapabilityCallSentence(part, { connectionName: connector?.name });
      const done = !isToolPartInFlight(part);
      const connectionId = connector?.connectionId
        ?? (part.toolName === "bash" || part.toolName === "look" ? "computer" : isOpenWorkActivity(part) ? "openwork" : null);
      const label = (done ? sentence.past : sentence.present).replace(/…$/, "");
      const previous = steps.at(-1);
      if (previous && previous.label === label) {
        previous.done = done;
        continue;
      }
      steps.push({ key: part.toolCallId, label, done, connectionId, connectionName: connector?.name ?? sentence.service });
    }
  }
  return steps;
}

export function agentActivity(input: {
  agent: Pick<PersonalAgentDetail, "agent" | "routines" | "openRequestCount">;
  turns: readonly PersonalAgentChatTurn[];
  identities: ConnectorToolIdentity[];
  now: number;
}): AgentActivity {
  const { agent, turns, identities, now } = input;
  const idle = { icon: "none", connectionId: null, connectionName: null, since: null, request: null, steps: [], watch: null } as const;
  if (agent.agent.pausedAt !== null) return { ...idle, state: "paused", label: t("agents.panel_admin_paused") };

  const turn = turns.findLast((entry) => entry.status === "running");
  if (turn) {
    const steps = stepsOf(turn, identities);
    const since = Date.parse(turn.createdAt);
    const request = turn.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX) ? null : turn.message.trim() || null;
    const view = turn.desktop?.status === "working" ? turn.desktop.views[0] ?? null : null;
    if (view) {
      const label = turn.desktop?.summary?.trim() || t(view === "browser" ? "agents.status_browser" : "agents.status_computer");
      const live: AgentActivityStep = { key: `desktop:${turn.id}`, label, done: false, connectionId: "computer", connectionName: null };
      return {
        state: "working", label, icon: view, connectionId: "computer", connectionName: null, since, request,
        steps: [...steps.map((step) => ({ ...step, done: true })), live], watch: view,
      };
    }
    const open = steps.findLast((step) => !step.done);
    if (open) {
      return {
        state: "working", label: open.label, icon: open.connectionId ? "app" : "thinking",
        connectionId: open.connectionId, connectionName: open.connectionName, since, request, steps, watch: null,
      };
    }
    const writing = (turn.parts ?? []).at(-1)?.type === "text";
    return {
      state: "working", label: t(writing ? "agents.status_writing" : "agents.status_thinking"), icon: "thinking",
      connectionId: null, connectionName: null, since, request, steps, watch: null,
    };
  }

  const running = agent.routines.find((routine) => routine.state !== "archived" && isActiveRun(routine.latestRun));
  if (running?.latestRun) {
    return {
      ...idle, state: "working", label: t("agents.status_running_routine", { name: running.name }), icon: "routine",
      since: Date.parse(running.latestRun.createdAt),
    };
  }

  if (agent.openRequestCount > 0) return { ...idle, state: "waiting", label: t("agents.status_waiting") };

  const routines = agent.routines.filter((routine) => routine.state !== "archived");
  if (routines.length === 0) return { ...idle, state: "ready", label: t("agents.status_ready") };
  const next = routines
    .flatMap((routine) => routine.state === "active" && routine.nextDueAt !== null ? [Date.parse(routine.nextDueAt)] : [])
    .sort((a, b) => a - b)[0];
  if (!routines.some((routine) => routine.state === "active")) return { ...idle, state: "off", label: t("agents.status_off") };
  return {
    ...idle, state: "on",
    label: next === undefined ? t("agents.status_on") : t("agents.status_on_next", { when: whenInWords(next, now) }),
  };
}

export function agentHistory(input: {
  agent: Pick<PersonalAgentDetail, "routines">;
  turns: readonly PersonalAgentChatTurn[];
  identities: ConnectorToolIdentity[];
}): AgentHistoryEntry[] {
  const chats = input.turns.flatMap((turn): AgentHistoryEntry[] => {
    const title = turn.message.trim();
    if (!title || turn.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)) return [];
    const running = turn.status === "running";
    return [{
      key: `chat:${turn.id}`,
      kind: "chat",
      title,
      status: running ? "working" : turn.status === "failed" ? "failed" : "done",
      at: Date.parse(running ? turn.createdAt : turn.finishedAt ?? turn.createdAt),
      steps: stepsOf(turn, input.identities),
    }];
  });
  const runs = input.agent.routines.flatMap((routine): AgentHistoryEntry[] => {
    const run = routine.state === "archived" ? null : routine.latestRun;
    if (!run) return [];
    const active = isActiveRun(run);
    return [{
      key: `run:${run.id}`,
      kind: "routine",
      title: routine.name,
      status: active ? "working" : run.status === "succeeded" ? "done" : run.status === "failed" ? "failed" : "stopped",
      at: Date.parse(active ? run.createdAt : run.finishedAt ?? run.createdAt),
      steps: [],
    }];
  });
  return [...chats, ...runs].sort((a, b) => b.at - a.at).slice(0, HISTORY_SHOWN);
}

export function hasWorkDetail(activity: AgentActivity): boolean {
  return activity.state === "working" && (activity.request !== null || activity.steps.length > 0);
}

export function elapsedInWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
