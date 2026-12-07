import { create } from "zustand";

import type { WorkspaceRunningJob } from "../../../../app/lib/background-shell-tasks";

const noJobs: readonly WorkspaceRunningJob[] = [];

function sameRunningJobs(left: readonly WorkspaceRunningJob[], right: readonly WorkspaceRunningJob[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  const byId = new Map(left.map((entry) => [entry.job.id, entry]));
  return right.every(({ sessionId, job }) => {
    const previous = byId.get(job.id);
    return previous?.sessionId === sessionId && previous.job.kind === job.kind
      && (job.kind !== "shell" || (previous.job.kind === "shell" && previous.job.shellId === job.shellId));
  });
}

export function replaceBackgroundJob(jobs: readonly WorkspaceRunningJob[], id: string, replacement: WorkspaceRunningJob | null) {
  const remaining = jobs.filter(({ job }) => job.id !== id);
  return replacement ? [...remaining, replacement] : remaining;
}

type BackgroundJobStore = {
  jobsByWorkspaceId: Readonly<Record<string, readonly WorkspaceRunningJob[]>>;
  update: (workspaceId: string, change: (jobs: readonly WorkspaceRunningJob[]) => readonly WorkspaceRunningJob[]) => void;
};

export const useBackgroundJobStore = create<BackgroundJobStore>((set) => ({
  jobsByWorkspaceId: {},
  update: (workspaceId, change) => set((state) => {
    const current = state.jobsByWorkspaceId[workspaceId] ?? noJobs;
    const next = change(current);
    if (sameRunningJobs(current, next)) return state;
    const jobsByWorkspaceId = { ...state.jobsByWorkspaceId };
    if (next.length) jobsByWorkspaceId[workspaceId] = next;
    else delete jobsByWorkspaceId[workspaceId];
    return { jobsByWorkspaceId };
  }),
}));
