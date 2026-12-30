import type { ToolCallOutcome } from "./analytics-feature-tools.js";

export * from "./analytics-task-turns.js";

type CompletionStorage = Pick<Storage, "getItem" | "setItem">;
const COMPLETED_RUN_KEY = "openwork.analytics.hasCompletedRun";

type Run = {
  model: { providerId: string; modelId: string } | undefined;
  startedAt: number;
  firstOutputAt: number | null;
  toolIds: Set<string>;
  toolResults: Map<string, ToolCallOutcome>;
  permissionIds: Set<string>;
};

export type ToolCallFailure = { tool: string; error_code: string | null; recovered: boolean };
const MAX_REPORTED_TOOLS = 40;
const MAX_REPORTED_FAILURES = 20;

function toolFailures(run: Run | undefined): ToolCallFailure[] {
  const results = [...run?.toolResults.values() ?? []];
  return results.flatMap((call, index) => call.failed ? [{
    tool: call.tool, error_code: call.errorCode,
    recovered: results.slice(index + 1).some((later) => later.tool === call.tool && !later.failed),
  }] : []);
}

function toolCallCounts(run: Run | undefined) {
  const counts = new Map<string, number>();
  for (const call of run?.toolResults.values() ?? []) counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_REPORTED_TOOLS).map(([tool, count]) => `${tool}=${count}`).join(";");
}

export function createRunQualityTracker(storage: () => CompletionStorage | undefined, now = () => Date.now()) {
  const runs = new Map<string, Run>();
  const stopping = new Set<string>();
  let completedInMemory = false;
  const isFirstRun = () => {
    try {
      return !completedInMemory && storage()?.getItem(COMPLETED_RUN_KEY) !== "1";
    } catch {
      return !completedInMemory;
    }
  };
  const properties = (sessionId: string) => {
    const run = runs.get(sessionId);
    const failures = toolFailures(run);
    return {
      is_first_run_on_install: isFirstRun(),
      duration_ms: run ? Math.max(0, now() - run.startedAt) : null,
      time_to_first_output_ms: run?.firstOutputAt == null ? null : Math.max(0, run.firstOutputAt - run.startedAt),
      tool_call_count: run?.toolIds.size ?? 0,
      permission_prompt_count: run?.permissionIds.size ?? 0,
      tool_calls: toolCallCounts(run),
      tool_error_count: failures.length,
      tool_recovered_count: failures.filter((failure) => failure.recovered).length,
    };
  };
  return {
    isFirstRun,
    isStopping: (sessionId: string) => stopping.has(sessionId),
    stopping(sessionId: string, active: boolean) {
      if (active) stopping.add(sessionId);
      else stopping.delete(sessionId);
    },
    model: (sessionId: string) => runs.get(sessionId)?.model,
    start(sessionId: string, model?: { providerID: string; modelID: string } | null, startedAt = now()) {
      if (sessionId.trim()) runs.set(sessionId, {
        model: model ? { providerId: model.providerID, modelId: model.modelID } : undefined,
        startedAt, firstOutputAt: null, toolIds: new Set(), toolResults: new Map(), permissionIds: new Set(),
      });
    },
    output(sessionId: string) {
      const run = runs.get(sessionId);
      if (!run || run.firstOutputAt !== null) return false;
      run.firstOutputAt = now();
      return true;
    },
    tool(sessionId: string, id: string) { runs.get(sessionId)?.toolIds.add(id); },
    toolResult(sessionId: string, outcome: ToolCallOutcome) {
      const run = runs.get(sessionId);
      if (run && !run.toolResults.has(outcome.id)) run.toolResults.set(outcome.id, outcome);
    },
    toolFailures: (sessionId: string) => toolFailures(runs.get(sessionId)).slice(0, MAX_REPORTED_FAILURES),
    permission(sessionId: string, id: string) { runs.get(sessionId)?.permissionIds.add(id); },
    properties,
    finish(sessionId: string, completed = false) {
      const result = properties(sessionId);
      runs.delete(sessionId);
      stopping.delete(sessionId);
      if (completed) {
        completedInMemory = true;
        try { storage()?.setItem(COMPLETED_RUN_KEY, "1"); } catch {  }
      }
      return result;
    },
  };
}
