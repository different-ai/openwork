import type { OpenworkSessionActivityInventory } from "@openwork/types/openwork-affordance";
import type { WorkspaceRunningJob } from "../../../../app/lib/background-shell-tasks";
import { getDisplaySessionTitle } from "../../../../app/lib/session-title";
import { currentLocale, t } from "../../../../i18n";
import type { BackgroundShellBook } from "./background-shell-store";
import type { SessionActivityStatus, SessionChildIds, SessionWaitingKind } from "./session-activity-store";

type AttentionSession = {
  id: string;
  parentID?: string | null;
  title?: string | null;
  time?: { archived?: number | null };
};

export type SessionAttentionSource = {
  sessionId: string;
  title: string;
  kind: SessionWaitingKind;
  relationship: "child" | "descendant";
};

export type SessionAttention = OpenworkSessionActivityInventory & {
  status: SessionActivityStatus;
  blockedBy: SessionAttentionSource | null;
};

export function selectSessionAttention(
  sessions: readonly AttentionSession[],
  ownStatus: (sessionId: string) => SessionActivityStatus | undefined,
  waitingKind: (sessionId: string) => SessionWaitingKind | undefined,
  childIds: (sessionId: string) => readonly string[] = () => [],
  backgroundWork?: ReadonlySet<string>,
): Map<string, SessionAttention> {
  const inventory = new Map(sessions.map((session) => [session.id.trim(), session]));
  const children = new Map<string, Set<string>>();
  const link = (parent: string, child: string) => {
    if (!parent || !child || parent === child) return;
    const ids = children.get(parent) ?? new Set<string>();
    ids.add(child);
    children.set(parent, ids);
  };
  for (const [id, session] of inventory) {
    link(session.parentID?.trim() ?? "", id);
    for (const child of childIds(id)) link(id, child.trim());
  }

  const attention = new Map<string, SessionAttention>();
  for (const [id, session] of inventory) {
    if (!id) continue;
    const descendantActivity = { busy: 0, waiting: 0, unknown: 0 };
    let blockedBy: SessionAttentionSource | null = null;
    const visited = new Set([id]);
    const queue = session.time?.archived ? [] : [...children.get(id) ?? []];
    for (let index = 0; index < queue.length; index += 1) {
      const childId = queue[index];
      if (visited.has(childId)) continue;
      visited.add(childId);
      const child = inventory.get(childId);
      if (child?.time?.archived) continue;
      const status = ownStatus(childId);
      const kind = waitingKind(childId);
      if (status !== "error" && (kind || status === "waiting")) {
        descendantActivity.waiting += 1;
        if (!blockedBy && kind) blockedBy = {
          sessionId: childId,
          title: getDisplaySessionTitle(child?.title ?? ""),
          kind,
          relationship: children.get(id)?.has(childId) ? "child" : "descendant",
        };
      } else if (backgroundWork?.has(childId) || (status && status !== "idle" && status !== "error")) {
        descendantActivity.busy += 1;
      } else if (status === undefined) descendantActivity.unknown += 1;
      queue.push(...children.get(childId) ?? []);
      if (!child) {
        for (const descendant of childIds(childId)) {
          const descendantId = descendant.trim();
          if (descendantId) queue.push(descendantId);
        }
      }
    }
    const runStatus = ownStatus(id) ?? "idle";
    const own = runStatus !== "error" && waitingKind(id) ? "waiting" : runStatus;
    const ownWins = own === "error" || own === "waiting";
    attention.set(id, {
      status: !ownWins && descendantActivity.waiting > 0 ? "waiting" : own,
      blockedBy: ownWins ? null : blockedBy,
      working: own !== "idle" && own !== "error"
        || (!session.time?.archived && backgroundWork?.has(id) === true)
        || descendantActivity.busy > 0 || descendantActivity.waiting > 0,
      descendantActivity,
      inventoryComplete: descendantActivity.unknown === 0,
    });
  }
  return attention;
}

type WorkspaceBackgroundSources = {
  shells?: BackgroundShellBook;
  jobs?: readonly WorkspaceRunningJob[];
  runtimeShells?: BackgroundShellBook;
  runtimeJobs?: readonly WorkspaceRunningJob[];
  remoteWorking?: ReadonlySet<string>;
};

export function workspaceBackgroundSources(
  workspaceId: string,
  runtimeId: string | undefined,
  shellsByWorkspaceId: Readonly<Record<string, BackgroundShellBook>>,
  jobsByWorkspaceId: Readonly<Record<string, readonly WorkspaceRunningJob[]>>,
): WorkspaceBackgroundSources {
  const alias = runtimeId && runtimeId !== workspaceId ? runtimeId : undefined;
  return {
    shells: shellsByWorkspaceId[workspaceId],
    jobs: jobsByWorkspaceId[workspaceId],
    runtimeShells: alias ? shellsByWorkspaceId[alias] : undefined,
    runtimeJobs: alias ? jobsByWorkspaceId[alias] : undefined,
  };
}

export function backgroundWorkingSessionIds({ shells, jobs, runtimeShells, runtimeJobs, remoteWorking }: WorkspaceBackgroundSources) {
  const working = new Set(remoteWorking);
  const settled = new Set([...shells?.settled ?? [], ...runtimeShells?.settled ?? []]);
  for (const book of [shells, runtimeShells]) {
    for (const shell of Object.values(book?.running ?? {})) {
      if (!settled.has(shell.id)) working.add(shell.sessionId);
    }
  }
  for (const list of [jobs, runtimeJobs]) {
    for (const { sessionId, job } of list ?? []) {
      if (job.kind !== "shell" || !settled.has(job.shellId)) working.add(sessionId);
    }
  }
  return working;
}

type WorkspaceAttentionInputs = WorkspaceBackgroundSources & {
  statuses?: Readonly<Record<string, SessionActivityStatus>>;
  waiting?: Readonly<Record<string, SessionWaitingKind>>;
  childIds?: SessionChildIds;
  computerRequests?: Readonly<Record<string, unknown>>;
};

export function createWorkspaceSessionAttentionSelector() {
  const cache = new WeakMap<readonly AttentionSession[], {
    inputs: WorkspaceAttentionInputs;
    locale: ReturnType<typeof currentLocale>;
    attention: Map<string, SessionAttention>;
  }>();
  return (sessions: readonly AttentionSession[], inputs: WorkspaceAttentionInputs) => {
    const locale = currentLocale();
    const previous = cache.get(sessions);
    if (previous
      && previous.locale === locale
      && previous.inputs.statuses === inputs.statuses
      && previous.inputs.waiting === inputs.waiting
      && previous.inputs.shells === inputs.shells
      && previous.inputs.jobs === inputs.jobs
      && previous.inputs.runtimeShells === inputs.runtimeShells
      && previous.inputs.runtimeJobs === inputs.runtimeJobs
      && previous.inputs.remoteWorking === inputs.remoteWorking
      && previous.inputs.childIds === inputs.childIds
      && previous.inputs.computerRequests === inputs.computerRequests) return previous.attention;
    const attention = selectSessionAttention(
      sessions,
      (id) => inputs.statuses?.[id],
      (id) => inputs.computerRequests?.[id] ? "permission" : inputs.waiting?.[id],
      (id) => inputs.childIds?.[id] ?? [],
      backgroundWorkingSessionIds(inputs),
    );
    cache.set(sessions, { inputs, locale, attention });
    return attention;
  };
}

export function sessionAttentionSidebarStatus(attention: SessionAttention): SessionActivityStatus {
  return attention.status === "idle" && attention.working ? "thinking" : attention.status;
}

export function sessionAttentionLabel(source: Omit<SessionAttentionSource, "relationship">): string {
  const prefix = source.kind === "permission"
    ? t("session.subagent_permission_needed")
    : t("session.subagent_question_pending");
  return `${prefix}: ${source.title}`;
}
