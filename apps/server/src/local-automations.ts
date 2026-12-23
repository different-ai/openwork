import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AUTOMATION_DEFAULT_MAXIMUM_RUNTIME_MS,
  automationModelSchema,
  automationRevisionSchema,
  automationRunSchema,
  automationScheduleSchema,
  automationSchema,
  automationWorkspaceIdSchema,
  type AutomationDetail,
  type AutomationError,
  type AutomationList,
  type AutomationModel,
  type AutomationRevision,
  type AutomationRun,
  type AutomationRunReceipt,
  type AutomationRunTrigger,
  type AutomationState,
} from "@openwork/types/automations";
import { nextAutomationOccurrence, recoverableAutomationOccurrence } from "@openwork/types/automation-schedule";
import { ApiError } from "./errors.js";
import type { ServerConfig } from "./types.js";
import { createWorkspaceKvStore } from "./workspace-kv-store.js";

export const LOCAL_AUTOMATION_LATE_WINDOW_MS = 60 * 60_000;
const TICK_MS = 5_000;
const MAX_AUTOMATIONS = 100;
const RUNS_KEPT = 50;
const OWNER = "local";
const STORE_KEY = "desktop";
const ACTIVE_STATUSES: readonly AutomationRun["status"][] = ["queued", "claimed", "running"];

const savedAutomationSchema = z.object({
  automation: automationSchema,
  revision: automationRevisionSchema,
  runs: z.array(automationRunSchema),
});
type SavedAutomation = z.infer<typeof savedAutomationSchema>;

export const createLocalAutomationSchema = z.object({
  name: automationSchema.shape.name,
  instructions: automationRevisionSchema.shape.instructions,
  schedule: automationScheduleSchema.refine(
    (schedule) => schedule.kind !== "calendar" && schedule.kind !== "event",
    "Automations around meetings need an OpenWork account.",
  ),
  model: automationModelSchema,
  workspaceId: automationWorkspaceIdSchema,
});
export const updateLocalAutomationSchema = createLocalAutomationSchema.partial().refine(
  (changes) => Object.keys(changes).length > 0,
  "Change at least one field.",
);
type CreateLocalAutomation = z.infer<typeof createLocalAutomationSchema>;
type AutomationDefinition = Pick<AutomationRevision, "instructions" | "schedule" | "model"> & { workspaceId: string };
type UpdateLocalAutomation = z.infer<typeof updateLocalAutomationSchema>;

const store = createWorkspaceKvStore<SavedAutomation[]>({
  tableName: "local_automations",
  valueColumn: "automations_json",
  parse: (json) => z.array(savedAutomationSchema).parse(JSON.parse(json)),
  serialize: JSON.stringify,
});

export type LocalAutomationTask = {
  workspaceId: string;
  title: string;
  instructions: string;
  model: AutomationModel;
  signal: AbortSignal;
  started: (sessionId: string) => Promise<void>;
};

const interrupted: AutomationError = {
  code: "lease_lost",
  message: "OpenWork closed before this run finished.",
  retryable: false,
};

const missed = (message: string): AutomationError => ({ code: "runner_unavailable", message, retryable: false });

export type LocalAutomations = Awaited<ReturnType<typeof createLocalAutomations>>;

export async function createLocalAutomations(input: {
  config: ServerConfig;
  runTask: (task: LocalAutomationTask) => Promise<string | null>;
  signedIn: () => boolean;
  now?: () => number;
}) {
  const now = input.now ?? Date.now;
  const saved = new Map<string, SavedAutomation>();
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let writes = Promise.resolve();
  let stopped = false;

  for (const entry of await store.get(input.config, STORE_KEY) ?? []) {
    saved.set(entry.automation.id, {
      ...entry,
      runs: entry.runs.map((run) => ACTIVE_STATUSES.includes(run.status)
        ? { ...run, status: "failed", error: interrupted, finishedAt: now(), updatedAt: now() }
        : run),
    });
  }

  const persist = () => {
    const json = store.serialize([...saved.values()]);
    writes = writes.catch(() => undefined).then(() => store.setSerialized(input.config, STORE_KEY, json, Date.now()));
    return writes;
  };

  const find = (id: string) => {
    const entry = saved.get(id);
    if (!entry) throw new ApiError(404, "automation_not_found", "This automation is no longer on this computer.");
    return entry;
  };
  const detail = ({ automation, revision, runs }: SavedAutomation): AutomationDetail =>
    ({ automation, revision, latestRun: runs[0] ?? null });
  const isRunning = (entry: SavedAutomation) => entry.runs.some((run) => ACTIVE_STATUSES.includes(run.status));

  const nextDueAt = (schedule: AutomationRevision["schedule"]) => {
    const next = nextAutomationOccurrence(schedule, now());
    if (next === null) throw new ApiError(409, "automation_time_in_past", "Choose a time that has not passed yet.");
    return next;
  };

  const newRevision = (automationId: string, version: number, definition: AutomationDefinition): AutomationRevision => {
    const { instructions, schedule, model, workspaceId } = definition;
    return {
      id: `automation_revision_${randomUUID()}`,
      automationId,
      version,
      instructions,
      schedule,
      model,
      executionTarget: "desktop",
      workspaceId,
      maximumRuntimeMs: AUTOMATION_DEFAULT_MAXIMUM_RUNTIME_MS,
      digest: createHash("sha256").update(JSON.stringify([instructions, schedule, model, workspaceId])).digest("hex"),
      createdAt: now(),
    };
  };

  const addRun = (id: string, change: Pick<AutomationRun, "trigger" | "scheduledFor" | "status" | "error">) => {
    const entry = find(id);
    const at = now();
    const started = change.status === "running";
    const run: AutomationRun = {
      ...change,
      id: `automation_run_${randomUUID()}`,
      automationId: id,
      revisionId: entry.revision.id,
      idempotencyKey: `${id}:${change.scheduledFor ?? randomUUID()}`,
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      attemptCount: started ? 1 : 0,
      executionTarget: "desktop",
      executionThread: null,
      providerId: entry.revision.model.providerId,
      modelId: entry.revision.model.modelId,
      modelVariant: entry.revision.model.variant ?? null,
      startedAt: started ? at : null,
      finishedAt: started ? null : at,
      resultSummary: null,
      usage: { inputTokens: null, outputTokens: null, costMicros: null },
      createdAt: at,
      updatedAt: at,
    };
    saved.set(id, {
      ...entry,
      automation: { ...entry.automation, latestRunAt: at, updatedAt: at },
      runs: [run, ...entry.runs].slice(0, RUNS_KEPT),
    });
    return run;
  };

  const changeRun = async (run: AutomationRun, change: Partial<AutomationRun>) => {
    const entry = saved.get(run.automationId);
    if (!entry) return;
    saved.set(run.automationId, {
      ...entry,
      automation: change.status === "succeeded" ? { ...entry.automation, latestSuccessfulRunId: run.id } : entry.automation,
      runs: entry.runs.map((current) => current.id === run.id ? { ...current, ...change, updatedAt: now() } : current),
    });
    await persist();
  };

  const failure = (error: unknown, controller: AbortController, deadline: AbortSignal): Pick<AutomationRun, "status" | "error"> => {
    if (stopped) return { status: "failed", error: interrupted };
    if (controller.signal.aborted) {
      return { status: "cancelled", error: { code: "cancelled", message: "You stopped this run.", retryable: false } };
    }
    if (deadline.aborted) {
      return { status: "failed", error: { code: "execution_timed_out", message: "This run went over its time limit.", retryable: true } };
    }
    const message = error instanceof Error && error.message.trim() ? error.message.trim().slice(0, 2_000) : "The run did not finish.";
    return { status: "failed", error: { code: "execution_failed", message, retryable: true } };
  };

  const begin = (entry: SavedAutomation, trigger: AutomationRunTrigger, scheduledFor: number | null) => {
    const { automation, revision } = entry;
    const run = addRun(automation.id, { trigger, scheduledFor, status: "running", error: null });
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(revision.maximumRuntimeMs);
    const workspaceId = revision.workspaceId ?? "";
    const execute = async () => {
      try {
        const result = await input.runTask({
          workspaceId,
          title: `Automation: ${automation.name}`.slice(0, 120),
          instructions: revision.instructions,
          model: revision.model,
          signal: AbortSignal.any([controller.signal, deadline]),
          started: (sessionId) => changeRun(run, { executionThread: {
            id: sessionId,
            threadKind: "automation",
            executionLocation: "desktop",
            automationId: automation.id,
            automationRunId: run.id,
            engineKind: "opencode",
            nativeThreadId: sessionId,
            workspaceId,
          } }),
        });
        await changeRun(run, { status: "succeeded", resultSummary: result?.slice(0, 20_000) ?? null, finishedAt: now() });
      } catch (error) {
        await changeRun(run, { ...failure(error, controller, deadline), finishedAt: now() });
      } finally {
        running.delete(run.id);
      }
    };
    running.set(run.id, { controller, done: execute().catch(() => undefined) });
    return run;
  };

  const tick = async () => {
    if (stopped || input.signedIn()) return;
    const at = now();
    let changed = false;
    for (const entry of [...saved.values()]) {
      const { automation, revision } = entry;
      const due = automation.nextDueAt;
      if (automation.state !== "active" || due === null || due > at) continue;
      changed = true;
      const updated = { ...entry, automation: { ...automation, nextDueAt: nextAutomationOccurrence(revision.schedule, at) } };
      saved.set(automation.id, updated);
      const occurrence = recoverableAutomationOccurrence(revision.schedule, {
        after: Math.max(due, at - LOCAL_AUTOMATION_LATE_WINDOW_MS) - 1,
        now: at,
      });
      if (occurrence === null) {
        addRun(automation.id, { trigger: "scheduled", scheduledFor: due, status: "skipped", error: missed("Missed — OpenWork was closed or you were signed in.") });
      } else if (isRunning(entry)) {
        addRun(automation.id, { trigger: "scheduled", scheduledFor: occurrence, status: "skipped", error: missed("Missed — the previous run was still going.") });
      } else {
        begin(updated, at - occurrence > 2 * TICK_MS ? "recovery" : "scheduled", occurrence);
      }
    }
    if (changed) await persist();
  };

  const receipt = (runId: string): AutomationRunReceipt => {
    for (const { automation, revision, runs } of saved.values()) {
      const run = runs.find((candidate) => candidate.id === runId);
      if (run) return { run, automation, revision, events: [] };
    }
    throw new ApiError(404, "automation_run_not_found", "This run is no longer on this computer.");
  };

  const timer = setInterval(() => void tick().catch(() => undefined), TICK_MS);
  timer.unref();

  return {
    tick,
    list(): AutomationList {
      const items = [...saved.values()].sort((left, right) => right.automation.createdAt - left.automation.createdAt).map(detail);
      return { items, nextCursor: null };
    },
    get: (id: string) => detail(find(id)),
    async create(definition: CreateLocalAutomation): Promise<AutomationDetail> {
      if (saved.size >= MAX_AUTOMATIONS) {
        throw new ApiError(409, "automation_limit_reached", `This computer can keep up to ${MAX_AUTOMATIONS} automations.`);
      }
      const at = now();
      const id = `automation_${randomUUID()}`;
      const revision = newRevision(id, 1, definition);
      const entry: SavedAutomation = {
        automation: {
          id,
          organizationId: OWNER,
          ownerMemberId: OWNER,
          name: definition.name,
          state: "active",
          currentRevisionId: revision.id,
          nextDueAt: nextDueAt(definition.schedule),
          latestRunAt: null,
          needsAttentionReason: null,
          createdAt: at,
          updatedAt: at,
          archivedAt: null,
        },
        revision,
        runs: [],
      };
      saved.set(id, entry);
      await persist();
      return detail(entry);
    },
    async update(id: string, changes: UpdateLocalAutomation): Promise<AutomationDetail> {
      const { automation, revision, runs } = find(id);
      if (automation.state === "archived") throw new ApiError(409, "automation_archived", "Restore this automation before editing it.");
      const definition = {
        name: changes.name ?? automation.name,
        instructions: changes.instructions ?? revision.instructions,
        schedule: changes.schedule ?? revision.schedule,
        model: changes.model ?? revision.model,
        workspaceId: changes.workspaceId ?? revision.workspaceId ?? "",
      };
      const next = newRevision(id, revision.version + 1, definition);
      const entry = {
        automation: {
          ...automation,
          name: definition.name,
          currentRevisionId: next.id,
          nextDueAt: automation.state === "active" && changes.schedule ? nextDueAt(definition.schedule) : automation.nextDueAt,
          updatedAt: now(),
        },
        revision: next,
        runs,
      };
      saved.set(id, entry);
      await persist();
      return detail(entry);
    },
    async setState(id: string, state: Extract<AutomationState, "active" | "inactive" | "archived">): Promise<AutomationDetail> {
      const current = find(id);
      const entry = {
        ...current,
        automation: {
          ...current.automation,
          state,
          nextDueAt: state === "active" ? nextDueAt(current.revision.schedule) : null,
          archivedAt: state === "archived" ? now() : null,
          updatedAt: now(),
        },
      };
      saved.set(id, entry);
      await persist();
      return detail(entry);
    },
    async runNow(id: string): Promise<AutomationRun> {
      const entry = find(id);
      if (input.signedIn()) throw new ApiError(409, "automation_signed_in", "Sign out to run the automations saved on this computer.");
      if (entry.automation.state === "archived") throw new ApiError(409, "automation_archived", "Restore this automation before running it.");
      if (isRunning(entry)) throw new ApiError(409, "automation_running", "This automation is already running.");
      const run = begin(entry, "manual", null);
      await persist();
      return run;
    },
    runs: (id: string) => ({ items: find(id).runs, nextCursor: null }),
    receipt,
    async cancel(runId: string): Promise<AutomationRun> {
      const active = running.get(runId);
      active?.controller.abort();
      await active?.done;
      return receipt(runId).run;
    },
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      const active = [...running.values()];
      for (const { controller } of active) controller.abort();
      await Promise.all(active.map(({ done }) => done));
      await writes;
    },
  };
}

const byConfig = new WeakMap<ServerConfig, LocalAutomations>();

export function setLocalAutomations(config: ServerConfig, automations: LocalAutomations): void {
  byConfig.set(config, automations);
}

export function localAutomations(config: ServerConfig): LocalAutomations {
  const automations = byConfig.get(config);
  if (!automations) throw new ApiError(503, "automations_unavailable", "Automations on this computer are not ready yet.");
  return automations;
}
