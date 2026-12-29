import { ApiError } from "./errors.js";
import { readSessionGroupState, withSessionGroupLock } from "./session-groups.js";
import type { ServerConfig } from "./types.js";
import { createWorkspaceKvStore, isRecord } from "./workspace-kv-store.js";

export const PROJECT_INSTRUCTIONS_MAX_LENGTH = 50_000;

export type ProjectInstructions = { content: string; updatedAt: number | null };
type StoredInstructions = { content: string; updatedAt: number };
type InstructionsByGroup = Record<string, StoredInstructions>;

const NO_INSTRUCTIONS: ProjectInstructions = { content: "", updatedAt: null };

function parseInstructions(json: string): InstructionsByGroup {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {};
  }
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([groupId, entry]) =>
    isRecord(entry) && typeof entry.content === "string" && typeof entry.updatedAt === "number"
      ? [[groupId, { content: entry.content, updatedAt: entry.updatedAt }]] : []));
}

const store = createWorkspaceKvStore<InstructionsByGroup>({
  tableName: "session_group_instructions",
  valueColumn: "instructions_json",
  parse: parseInstructions,
  serialize: (value) => JSON.stringify(value),
});

async function requireGroups(config: ServerConfig, workspaceId: string, groupId: string): Promise<Set<string>> {
  const { state } = await readSessionGroupState(config, workspaceId);
  const ids = new Set(state.groups.map((group) => group.id));
  if (!ids.has(groupId)) throw new ApiError(404, "session_group_not_found", "This project no longer exists");
  return ids;
}

export async function readProjectInstructions(config: ServerConfig, workspaceId: string, groupId: string): Promise<ProjectInstructions> {
  await requireGroups(config, workspaceId, groupId);
  return (await store.get(config, workspaceId))?.[groupId] ?? NO_INSTRUCTIONS;
}

export function writeProjectInstructions(
  config: ServerConfig,
  workspaceId: string,
  groupId: string,
  input: { content: string; baseUpdatedAt: number | null },
): Promise<ProjectInstructions> {
  return withSessionGroupLock(config, workspaceId, async () => {
    const groups = await requireGroups(config, workspaceId, groupId);
    const saved = await store.get(config, workspaceId) ?? {};
    const previous = saved[groupId]?.updatedAt ?? null;
    if (previous !== input.baseUpdatedAt) {
      throw new ApiError(409, "conflict", "The instructions changed since they were loaded");
    }
    const next = Object.fromEntries(Object.entries(saved).filter(([id]) => id !== groupId && groups.has(id)));
    const updatedAt = Math.max(Date.now(), (previous ?? 0) + 1);
    if (input.content.trim()) next[groupId] = { content: input.content, updatedAt };
    await store.set(config, workspaceId, next, updatedAt);
    return next[groupId] ?? NO_INSTRUCTIONS;
  });
}

export function deleteProjectInstructions(config: ServerConfig, workspaceId: string, groupId: string): Promise<void> {
  return withSessionGroupLock(config, workspaceId, async () => {
    const saved = await store.get(config, workspaceId);
    if (!saved?.[groupId]) return;
    await store.set(config, workspaceId, Object.fromEntries(Object.entries(saved).filter(([id]) => id !== groupId)));
  });
}

export async function projectInstructionsForChat(config: ServerConfig, sessionIds: readonly string[]): Promise<string | null> {
  for (const workspace of config.workspaces) {
    const saved = await store.get(config, workspace.id);
    if (!saved || Object.keys(saved).length === 0) continue;
    const { state } = await readSessionGroupState(config, workspace.id);
    const groupId = sessionIds.map((id) => state.assignments[id]).find(Boolean);
    if (groupId) return saved[groupId]?.content.trim() || null;
  }
  return null;
}
