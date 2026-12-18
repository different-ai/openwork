import {
  AUTO_ROUTER_MAX_PRIORITY,
  AUTO_ROUTER_MAX_TASKS,
  AUTO_ROUTER_MAX_TASKS_PER_MODEL,
  AUTO_ROUTER_NAME_MAX_LENGTH,
  AUTO_ROUTER_TASK_MAX_LENGTH,
  autoRouterTaskKey,
  normalizeAutoRouterTaskName,
  type AutoRouter,
  type AutoRouterAssignment,
  type AutoRouterModelAccess,
  type AutoRouterWrite,
} from "@openwork/types/den/auto-router";
import type { DenOrgMember, DenOrgTeam } from "../../_lib/den-org";
import { accessNames, joinNames, type AccessDraft } from "./access-summary";

export type RouterDirectory = {
  members: readonly Pick<DenOrgMember, "id" | "userId" | "user">[];
  teams: readonly Pick<DenOrgTeam, "id" | "name" | "memberIds">[];
};

export type ModelRef = { providerId: string; modelId: string };

export type RouterModelDraft = {
  key: string;
  model: ModelRef | null;
  tasks: string[];
  pending: string;
  priority: string;
};

export type RouterDraft = {
  name: string;
  models: RouterModelDraft[];
};

const PRIORITY_STEP = 10;

export function nextPriority(models: RouterModelDraft[]): string {
  const highest = Math.max(0, ...models.map((row) => Number(row.priority) || 0));
  return highest >= AUTO_ROUTER_MAX_PRIORITY ? "" : String(Math.min(highest + PRIORITY_STEP, AUTO_ROUTER_MAX_PRIORITY));
}

export function priorityProblem(models: RouterModelDraft[], row: RouterModelDraft): string | null {
  const value = Number(row.priority);
  if (!/^\d+$/.test(row.priority) || value < 1 || value > AUTO_ROUTER_MAX_PRIORITY) {
    return "Enter a whole number from 1 to 99,999.";
  }
  if (models.some((other) => other.key !== row.key && Number(other.priority) === value)) {
    return "Each model needs a different priority.";
  }
  return null;
}

export function sortPriorities(draft: RouterDraft): RouterDraft {
  if (draft.models.some((row) => priorityProblem(draft.models, row))) return draft;
  return { ...draft, models: [...draft.models].sort((a, b) => Number(a.priority) - Number(b.priority)) };
}

export function renumberPriorities(draft: RouterDraft): RouterDraft {
  const models = sortPriorities(draft).models.map((row, index) => ({ ...row, priority: String((index + 1) * PRIORITY_STEP) }));
  return { ...draft, models };
}

export function modelValue(ref: ModelRef): string {
  return `${ref.providerId}::${ref.modelId}`;
}

export function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.providerId === right.providerId && left.modelId === right.modelId;
}

export function assignmentToAccess(assignment: AutoRouterAssignment): AccessDraft {
  return { orgWide: assignment.everyone, memberIds: [...assignment.memberIds], teamIds: [...assignment.teamIds] };
}

export function accessToAssignment(access: AccessDraft): AutoRouterAssignment {
  return { everyone: access.orgWide, memberIds: [...access.memberIds], teamIds: [...access.teamIds] };
}

function joinedMemberIds(directory: RouterDirectory): Set<string> {
  return new Set(directory.members.filter((member) => member.userId).map((member) => member.id));
}

function teamMemberIds(teamIds: readonly string[], directory: RouterDirectory): string[] {
  return teamIds.flatMap((teamId) => directory.teams.find((team) => team.id === teamId)?.memberIds ?? []);
}

export function reachedMemberIds(assignment: AutoRouterAssignment, directory: RouterDirectory): string[] {
  const joined = joinedMemberIds(directory);
  const reached = assignment.everyone
    ? joined
    : new Set([...assignment.memberIds, ...teamMemberIds(assignment.teamIds, directory)].filter((id) => joined.has(id)));
  return directory.members.filter((member) => reached.has(member.id)).map((member) => member.id);
}

export function membersWithoutAccess(access: AutoRouterModelAccess, reached: readonly string[], directory: RouterDirectory): string[] {
  if (access.everyone) return [];
  const allowed = new Set([...access.memberIds, ...teamMemberIds(access.teamIds, directory)]);
  return reached.filter((id) => !allowed.has(id));
}

function memberName(id: string, directory: RouterDirectory): string {
  const member = directory.members.find((entry) => entry.id === id);
  return member ? member.user.name || member.user.email : "Someone";
}

export function accessGapSentence(memberIds: readonly string[], directory: RouterDirectory, max = 3): string {
  const names = memberIds.map((id) => memberName(id, directory));
  if (names.length === 0) return "";
  const list = joinNames(names, max);
  return `${list} ${names.length === 1 ? "doesn't" : "don't"} have access to this model.`;
}

export function assignmentIsEmpty(assignment: AutoRouterAssignment): boolean {
  return !assignment.everyone && assignment.teamIds.length === 0 && assignment.memberIds.length === 0;
}

export function assignmentSummary(assignment: AutoRouterAssignment, directory: RouterDirectory): string {
  if (assignment.everyone) return "Everyone";
  const draft = assignmentToAccess(assignment);
  const people = accessNames({ ...draft, teamIds: [] }, directory, null);
  const teams = accessNames({ ...draft, memberIds: [] }, directory, null);
  const names = [...teams, ...people];
  return names.length === 0 ? "Nobody yet" : joinNames(names);
}

export function mergeTasks(...lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const name = normalizeAutoRouterTaskName(raw);
      const key = autoRouterTaskKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(name);
    }
  }
  return merged;
}

export function addTask(tasks: readonly string[], raw: string, known: readonly string[] = []): string[] {
  const name = normalizeAutoRouterTaskName(raw).slice(0, AUTO_ROUTER_TASK_MAX_LENGTH).trim();
  const key = autoRouterTaskKey(name);
  if (!key || tasks.some((task) => autoRouterTaskKey(task) === key)) return [...tasks];
  if (tasks.length >= AUTO_ROUTER_MAX_TASKS_PER_MODEL) return [...tasks];
  const existing = known.find((task) => autoRouterTaskKey(task) === key);
  return [...tasks, existing ?? name];
}

export function rowTasks(row: Pick<RouterModelDraft, "tasks" | "pending">, known: readonly string[] = []): string[] {
  return row.pending.trim() ? addTask(row.tasks, row.pending, known) : [...row.tasks];
}

export function routerToDraft(router: AutoRouter | null, newKey: () => string): RouterDraft {
  if (!router) return { name: "", models: [{ key: newKey(), model: null, tasks: [], pending: "", priority: String(PRIORITY_STEP) }] };
  return {
    name: router.name,
    models: router.models.map((model, index) => ({
      priority: String(model.priority ?? (index + 1) * PRIORITY_STEP),
      key: newKey(),
      model: { providerId: model.providerId, modelId: model.modelId },
      tasks: [...model.tasks],
      pending: "",
    })),
  };
}

export function draftProblem(draft: RouterDraft, known: readonly string[] = []): string | null {
  const name = draft.name.trim();
  if (!name) return "Name this Smart Router.";
  if (name.length > AUTO_ROUTER_NAME_MAX_LENGTH) return `Use a name up to ${AUTO_ROUTER_NAME_MAX_LENGTH} characters.`;
  if (draft.models.length === 0) return "Add at least one model.";
  for (const row of draft.models) {
    const problem = priorityProblem(draft.models, row);
    if (problem) return problem;
  }
  if (draft.models.some((row) => !row.model)) return "Choose a model for every row.";
  if (draft.models.some((row) => rowTasks(row, known).length === 0)) return "Add at least one task for every model.";
  const tasks = mergeTasks(...draft.models.map((row) => rowTasks(row, known)));
  if (tasks.length > AUTO_ROUTER_MAX_TASKS) return `A Smart Router can have at most ${AUTO_ROUTER_MAX_TASKS} different tasks.`;
  return null;
}

export function draftToWrite(draft: RouterDraft, known: readonly string[] = [], includePriorities = true): AutoRouterWrite | null {
  if (draftProblem(draft, known)) return null;
  const models = sortPriorities(draft).models.flatMap((row) => row.model
    ? [{
        providerId: row.model.providerId,
        modelId: row.model.modelId,
        ...(includePriorities ? { priority: Number(row.priority) } : {}),
        tasks: rowTasks(row, known),
      }]
    : []);
  return { name: draft.name.trim(), models };
}
